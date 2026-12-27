<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Testing;

use GitHubNext\Projections\Extractor\Contract;
use GitHubNext\Projections\Extractor\Text;

/**
 * An extraction checked against the extraction schema's structure: its fields, closed, and its items'. The names of
 * domain schemas and vocabularies, and their rules, are the Engine's to check.
 *
 * @internal
 */
final class WellFormed
{
    /** The deepest an extraction's JSON nests, counted from the document as depth zero. */
    private const int MAX_DEPTH = 50;

    /** The largest number an extraction may hold: JavaScript's safe integers, as the schema bounds them. */
    private const int MAX_SAFE = 9007199254740991;

    /** An extraction's fields. */
    private const array DOCUMENT_FIELDS = [
        'protocolVersion', 'schema', 'vocabularies', 'entities', 'relationships', 'volatile', 'presentation', 'missingInputs', 'presence', 'metadata',
    ];

    /** The fields each kind of item needs, and those it may have. */
    private const array ITEM_FIELDS = [
        'entities' => [['id', 'kind'], ['label', 'labelFormat', 'labelParts', 'data', 'previousIds', 'evidence', 'confidence']],
        'relationships' => [['id', 'kind', 'from', 'to'], ['label', 'labelFormat', 'labelParts', 'data', 'previousIds', 'evidence', 'confidence']],
    ];

    private const array LABEL_FORMATS = ['code', 'text'];

    private const array CONFIDENCE = ['authoritative', 'derived', 'inferred'];

    private function __construct() {}

    private static function malformed(string $where): \InvalidArgumentException
    {
        return new \InvalidArgumentException("Extraction is not well formed: {$where}");
    }

    private static function text(mixed $value): bool
    {
        return is_string($value) && !Text::blank($value);
    }

    private static function uniqueTexts(mixed $value): bool
    {
        return is_array($value) && array_filter($value, self::text(...)) === $value && count(array_unique($value)) === count($value);
    }

    private static function position(mixed $value): bool
    {
        return is_int($value) && $value >= 1 && $value <= self::MAX_SAFE;
    }

    /** @throws \InvalidArgumentException it isn't well formed */
    public static function check(\stdClass $document): void
    {
        self::depth($document, 0);
        $unknown = array_diff(array_keys(get_object_vars($document)), self::DOCUMENT_FIELDS);
        if ($unknown !== []) {
            throw self::malformed('an extraction has no field ' . min($unknown));
        }
        if (($document->protocolVersion ?? null) !== Contract::PROTOCOL_VERSION) {
            throw self::malformed('/protocolVersion must be ' . Contract::PROTOCOL_VERSION);
        }
        if (!is_string($document->schema ?? null) || !str_contains($document->schema, '/')) {
            throw self::malformed('/schema must name a domain schema');
        }
        foreach (['entities', 'relationships'] as $field) {
            if (!is_array($document->{$field} ?? null)) {
                throw self::malformed("/{$field} must be an array");
            }
            foreach ($document->{$field} as $index => $item) {
                self::item($item, $field, $index);
            }
        }
        self::fields($document);
        self::numbers($document, '');
    }

    /** The extraction's optional fields, each of its shape. */
    private static function fields(\stdClass $document): void
    {
        $objects = static fn (mixed $value): bool => is_array($value) && array_filter($value, static fn (mixed $each): bool => $each instanceof \stdClass) === $value;
        if (isset($document->vocabularies) && !self::uniqueTexts($document->vocabularies)) {
            throw self::malformed('/vocabularies must be distinct vocabulary names');
        } elseif (isset($document->volatile) && !$objects($document->volatile)) {
            throw self::malformed('/volatile must be an array of objects');
        } elseif (isset($document->presentation) && !$objects($document->presentation)) {
            throw self::malformed('/presentation must be an array of objects');
        } elseif (isset($document->missingInputs) && !self::uniqueTexts($document->missingInputs)) {
            throw self::malformed('/missingInputs must be distinct nonblank paths');
        } elseif (isset($document->metadata) && !$document->metadata instanceof \stdClass) {
            throw self::malformed('/metadata must be an object');
        }
        $presence = $document->presence ?? null;
        if (property_exists($document, 'presence') && !in_array($presence, ['present', 'absent'], true)) {
            throw self::malformed('/presence must be present or absent');
        } elseif ($presence === 'absent' && ($document->entities !== [] || $document->relationships !== [] || empty($document->missingInputs))) {
            throw self::malformed('an absent extraction has no items, and names what is missing in /missingInputs');
        }
    }

    private static function item(mixed $item, string $field, int $index): void
    {
        $at = "/{$field}/{$index}";
        [$needs, $optional] = self::ITEM_FIELDS[$field];
        if (!$item instanceof \stdClass) {
            throw self::malformed("{$at} must be an object");
        }
        foreach ($needs as $name) {
            if (!self::text($item->{$name} ?? null)) {
                throw self::malformed("{$at}/{$name} must be a nonblank string");
            }
        }
        $unknown = array_diff(array_keys(get_object_vars($item)), $needs, $optional);
        if ($unknown !== []) {
            throw self::malformed("{$at} has no field " . min($unknown));
        }
        if (($field === 'entities' || property_exists($item, 'label')) && !is_string($item->label ?? null)) {
            throw self::malformed("{$at}/label must be a string");
        } elseif (property_exists($item, 'labelFormat') && !in_array($item->labelFormat, self::LABEL_FORMATS, true)) {
            throw self::malformed("{$at}/labelFormat must be code or text");
        } elseif (property_exists($item, 'labelParts') && !self::labelParts($item->labelParts, $item->label ?? null)) {
            throw self::malformed("{$at}/labelParts must be runs of text, each with its format, that join exactly to its label");
        } elseif (property_exists($item, 'data') && !$item->data instanceof \stdClass) {
            throw self::malformed("{$at}/data must be an object");
        } elseif (property_exists($item, 'previousIds') && !self::uniqueTexts($item->previousIds)) {
            throw self::malformed("{$at}/previousIds must be distinct nonblank strings");
        } elseif (property_exists($item, 'confidence') && !in_array($item->confidence, self::CONFIDENCE, true)) {
            throw self::malformed("{$at}/confidence must be one of " . implode(', ', self::CONFIDENCE));
        }
        if (property_exists($item, 'evidence')) {
            self::evidence($item->evidence, "{$at}/evidence");
        }
    }

    /** Whether `parts` are runs of text, each with its format, whose texts join to `label`, as the Engine requires. */
    private static function labelParts(mixed $parts, mixed $label): bool
    {
        if (!is_array($parts) || $parts === []) {
            return false;
        }
        foreach ($parts as $part) {
            $fields = $part instanceof \stdClass ? get_object_vars($part) : [];
            ksort($fields);
            if (array_keys($fields) !== ['format', 'text'] || !is_string($fields['text']) || $fields['text'] === '' || !in_array($fields['format'], self::LABEL_FORMATS, true)) {
                return false;
            }
        }

        return implode('', array_column($parts, 'text')) === $label;
    }

    private static function evidence(mixed $evidence, string $at): void
    {
        if (!is_array($evidence)) {
            throw self::malformed("{$at} must be an array");
        }
        foreach ($evidence as $index => $each) {
            $where = "{$at}/{$index}";
            $fields = $each instanceof \stdClass ? get_object_vars($each) : null;
            if ($fields === null || array_diff(array_keys($fields), ['kind', 'source', 'location']) !== [] || !self::text($fields['kind'] ?? null) || !self::text($fields['source'] ?? null)) {
                throw self::malformed("{$where} must be an object with a kind and a source, and nothing else but a location");
            }
            $location = $fields['location'] ?? null;
            $place = $location instanceof \stdClass ? get_object_vars($location) : null;
            if (array_key_exists('location', $fields) && ($place === null || array_diff(array_keys($place), ['line', 'column']) !== []
                || !self::position($place['line'] ?? null) || (array_key_exists('column', $place) && !self::position($place['column'])))) {
                throw self::malformed("{$where}/location must be an object with a line, and a column, from 1");
            }
        }
    }

    private static function numbers(mixed $value, string $at): void
    {
        if ((is_int($value) || is_float($value)) && abs($value) > self::MAX_SAFE) {
            throw self::malformed("{$at} is a number beyond ±" . self::MAX_SAFE);
        }
        if ($value instanceof \stdClass || is_array($value)) {
            foreach ((array) $value as $key => $child) {
                self::numbers($child, "{$at}/{$key}");
            }
        }
    }

    private static function depth(mixed $value, int $depth): void
    {
        if ($depth > self::MAX_DEPTH) {
            throw new \InvalidArgumentException('Extraction JSON nesting exceeds ' . self::MAX_DEPTH . ' levels');
        }
        if ($value instanceof \stdClass || is_array($value)) {
            foreach ((array) $value as $child) {
                self::depth($child, $depth + 1);
            }
        }
    }
}
