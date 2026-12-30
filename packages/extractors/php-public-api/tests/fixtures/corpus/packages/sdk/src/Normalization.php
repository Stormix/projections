<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

use GitHubNext\Projections\Extractor\Schema\Extraction;

/**
 * An extraction checked and normalized as the protocol writes it: its `protocolVersion` and `schema`, its entities and
 * relationships listed (an object of them keyed by ID, too) in the Engine's order, each checked for its basic shape,
 * no ID shared, and its null optional fields left out. The runner checks the rest.
 *
 * @internal
 */
final class Normalization
{
    /** An extraction's optional fields, besides its entities and relationships. */
    public const array OPTIONAL = ['metadata', 'missingInputs', 'presence', 'presentation', 'vocabularies', 'volatile'];

    /** Each collection's required string fields, and what one of its items is called. */
    private const array REQUIRED = [
        'entities' => [['kind', 'label'], 'entity'],
        'relationships' => [['kind', 'from', 'to'], 'relationship'],
    ];

    private function __construct() {}

    /**
     * `extraction` (an `Extraction`, or its fields as an array or a decoded JSON object) as the protocol's JSON.
     *
     * @param Extraction|array<string, mixed>|\stdClass $extraction
     *
     * @throws \InvalidArgumentException it isn't a well-formed extraction
     */
    public static function normalize(Extraction|array|\stdClass $extraction): \stdClass
    {
        $fields = $extraction instanceof Extraction ? get_object_vars($extraction->jsonSerialize()) : Json::fields($extraction);
        $schema = $fields['schema'] ?? Contract::DEFAULT_SCHEMA;
        if ($schema instanceof \BackedEnum) {
            $schema = $schema->value;
        }
        if (!is_string($schema) || !str_contains($schema, '/')) {
            throw new \InvalidArgumentException(Words::say(Messages::SCHEMA_NOT_DOMAIN, [
                'defaultSchema' => Words::quoted(Contract::DEFAULT_SCHEMA),
                'schema' => Words::quoted($schema),
            ]));
        }
        $document = new \stdClass();
        $document->protocolVersion = Contract::PROTOCOL_VERSION;
        $document->schema = $schema;
        $document->entities = self::items(array_key_exists('entities', $fields) ? $fields['entities'] : [], 'entities');
        $document->relationships = self::items(array_key_exists('relationships', $fields) ? $fields['relationships'] : [], 'relationships');
        $seen = [];
        foreach ([...$document->entities, ...$document->relationships] as $item) {
            if (isset($seen[$item->id])) {
                throw new \InvalidArgumentException(Words::say(Messages::DUPLICATE_ID, [
                    'id' => Words::quoted($item->id),
                    'first' => self::named($seen[$item->id]),
                    'second' => self::named($item),
                ]));
            }
            $seen[$item->id] = $item;
        }
        foreach ($fields as $name => $value) {
            $name = (string) $name;
            if (in_array($name, ['protocolVersion', 'schema', 'entities', 'relationships'], true)) {
                continue;
            }
            if (!in_array($name, self::OPTIONAL, true)) {
                throw new \InvalidArgumentException(Words::say(Messages::EXTRACTION_UNKNOWN_FIELD, [
                    'field' => Words::quoted($name),
                    'fields' => implode(', ', self::OPTIONAL),
                ]));
            }
            if ($value !== null) {
                // An empty array given for metadata is the empty object the schema wants.
                $document->{$name} = self::tree($name === 'metadata' ? Json::asObject($value) : $value, null);
            }
        }

        return $document;
    }

    /**
     * The items of `items`, the collection `field`: a list of them, or an object of them keyed by ID, each as the
     * protocol's JSON, checked, and in order of ID.
     *
     * @return list<\stdClass>
     */
    private static function items(mixed $items, string $field): array
    {
        [$required, $singular] = self::REQUIRED[$field];
        $listed = [];
        if ($items instanceof \stdClass || (is_array($items) && !array_is_list($items))) {
            foreach (Json::fields($items) as $key => $item) {
                $key = (string) $key;
                $item = self::item(self::tree($item, $key));
                if (!$item instanceof \stdClass) {
                    throw new \InvalidArgumentException(Words::say(Messages::ITEM_NOT_OBJECT, [
                        'field' => $field,
                        'key' => Words::quoted($key),
                        'kind' => Words::described($item),
                    ]));
                }
                if (property_exists($item, 'id') && $item->id !== $key) {
                    throw new \InvalidArgumentException(Words::say(Messages::ITEM_KEY_MISMATCH, [
                        'field' => $field,
                        'key' => Words::quoted($key),
                        'id' => Words::quoted($item->id),
                    ]));
                }
                $listed[] = (object) (['id' => $key] + get_object_vars($item));
            }
        } elseif (is_array($items)) {
            foreach ($items as $index => $item) {
                $item = self::item(self::tree($item, null));
                if (!$item instanceof \stdClass) {
                    throw new \InvalidArgumentException(Words::say(Messages::ITEM_NOT_OBJECT, [
                        'field' => $field,
                        'key' => $index,
                        'kind' => Words::described($item),
                    ]));
                }
                if (!property_exists($item, 'id')) {
                    throw new \InvalidArgumentException(Words::say(Messages::ITEM_NO_ID, ['field' => $field, 'index' => $index]));
                }
                $listed[] = $item;
            }
        } else {
            throw new \InvalidArgumentException(Words::say(Messages::ITEMS_NOT_COLLECTION, [
                'field' => $field,
                'kind' => Words::described($items),
            ]));
        }
        foreach ($listed as $item) {
            if (!is_string($item->id) || $item->id === '') {
                throw new \InvalidArgumentException(Words::say(Messages::ITEM_ID_NOT_STRING, [
                    'item' => ucfirst(Words::article($singular)),
                    'id' => Words::quoted($item->id),
                ]));
            }
            foreach ($required as $name) {
                if (!is_string($item->{$name} ?? null)) {
                    throw new \InvalidArgumentException(Words::say(Messages::ITEM_NEEDS_FIELD, [
                        'item' => $singular,
                        'id' => Words::quoted($item->id),
                        'field' => $name,
                    ]));
                }
            }
        }
        usort($listed, static fn (\stdClass $a, \stdClass $b): int => Order::utf16($a->id, $b->id));

        return $listed;
    }

    /**
     * `value` as the JSON it writes, decoded; an item's (keyed by `key`, when it is) that JSON can't write is an error
     * naming it.
     *
     * @throws \InvalidArgumentException it holds a value JSON can't write
     */
    private static function tree(mixed $value, ?string $key): mixed
    {
        try {
            return Json::tree($value);
        } catch (\JsonException $error) {
            $fields = Json::fields($value);
            $id = $key ?? (is_object($value) && !$value instanceof \stdClass ? ($value->id ?? null) : ($fields['id'] ?? null));
            $holder = $id === null ? 'The extraction holds' : 'The item ' . Words::quoted($id) . ' holds';
            throw new \InvalidArgumentException(
                "{$holder} a value JSON can't write ({$error->getMessage()}); use strings, finite numbers, booleans, null, "
                    . 'arrays and objects',
                0,
                $error,
            );
        }
    }

    /** `item` with its data an object: an empty array given for it is the empty one, as `Entity` writes it. */
    private static function item(mixed $item): mixed
    {
        if ($item instanceof \stdClass && ($item->data ?? null) === []) {
            $item->data = new \stdClass();
        }

        return $item;
    }

    /**
     * An item as a shared ID's message names it, as the Engine does: its label (a relationship without one, its ends),
     * and where its first evidence is.
     */
    private static function named(\stdClass $item): string
    {
        if (($item->label ?? null) === null && property_exists($item, 'from')) {
            $name = Words::quoted($item->from) . " \u{2192} " . Words::quoted($item->to ?? null);
        } else {
            $name = Words::quoted($item->label ?? null);
        }
        // Evidence is the runner's to check: a malformed one names nothing, rather than failing here.
        $evidence = $item->evidence ?? null;
        $first = is_array($evidence) && $evidence !== [] ? $evidence[0] : null;
        if (!$first instanceof \stdClass || !is_string($first->source ?? null)) {
            return $name;
        }
        $line = Json::int(($first->location ?? null) instanceof \stdClass ? ($first->location->line ?? null) : null);

        return "{$name} ({$first->source}" . ($line === null ? '' : ":{$line}") . ')';
    }
}
