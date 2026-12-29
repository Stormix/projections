<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Testing;

use GitHubNext\Projections\Extractor\CanonicalJson;
use GitHubNext\Projections\Extractor\ExactNumbers;
use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\Json;
use GitHubNext\Projections\Extractor\Messages;
use GitHubNext\Projections\Extractor\Order;
use GitHubNext\Projections\Extractor\Schema\Extraction;
use GitHubNext\Projections\Extractor\Words;

/**
 * The check for an extension, a pipeline composed on top of a built-in's: it keeps every item the built-in draws,
 * unchanged, keeps its schema, and draws the same extraction when run again.
 */
final class Preservation
{
    private function __construct() {}

    /**
     * Checks that `extend`, a fresh run of the extension, preserves what `builtIn`, a fresh run of the built-in, draws,
     * and returns both extractions and the items the extension adds, for its own assertions. `equivalent` is a
     * documented built-in-specific exception to exact preservation, if any: whether an item the extension changed still
     * counts as the built-in's.
     *
     * @param callable(): (Extraction|array<string, mixed>|\stdClass) $builtIn
     * @param callable(): (Extraction|array<string, mixed>|\stdClass) $extend
     * @param (callable(\stdClass, \stdClass): bool)|null $equivalent
     *
     * @throws \InvalidArgumentException an extraction isn't well formed, or the extension lost or changed an item,
     *     changed the schema, or drew another extraction when run again
     */
    public static function compose(callable $builtIn, callable $extend, ?callable $equivalent = null): Composition
    {
        // Checked and copied before the extension runs, which could change what the built-in's run shares with it.
        $before = self::normalized($builtIn());
        $drawn = self::finished($extend());
        if (!$drawn instanceof \stdClass || $before->schema !== ($drawn->schema ?? null)) {
            throw new \InvalidArgumentException(Messages::EXTENSION_CHANGED_SCHEMA);
        }
        $extended = self::normalized($drawn);
        if (CanonicalJson::encode($extended) !== CanonicalJson::encode(self::normalized($extend()))) {
            throw new \InvalidArgumentException(Messages::EXTENSION_NOT_DETERMINISTIC);
        }
        foreach (['entities', 'relationships'] as $field) {
            $byId = [];
            foreach ($extended->{$field} as $item) {
                $byId[$item->id] = $item;
            }
            foreach ($before->{$field} as $item) {
                $found = $byId[$item->id] ?? null;
                if ($found === null) {
                    throw new \InvalidArgumentException(Words::say(Messages::EXTENSION_LOST_ITEM, ['id' => $item->id]));
                }
                $same = CanonicalJson::encode($item) === CanonicalJson::encode($found)
                    || ($equivalent !== null && $equivalent(Json::tree($item), Json::tree($found)) === true);
                if (!$same) {
                    throw new \InvalidArgumentException(Words::say(Messages::EXTENSION_CHANGED_ITEM, ['id' => $item->id]));
                }
            }
        }
        $existing = [];
        foreach ([...$before->entities, ...$before->relationships] as $item) {
            $existing[$item->id] = true;
        }
        $added = [];
        foreach ([...$extended->entities, ...$extended->relationships] as $item) {
            if (!isset($existing[$item->id])) {
                $added[] = $item->id;
            }
        }
        usort($added, Order::utf16(...));

        return new Composition($before, $extended, $added);
    }

    /**
     * `document`, what an extractor's function returns (an `Extraction`, or its fields with items listed or keyed by
     * ID), as the protocol's JSON the entry point would write, without what a request found of its subject.
     */
    private static function finished(mixed $document): mixed
    {
        return $document instanceof Extraction || is_array($document) || $document instanceof \stdClass
            ? Extractor::normalize($document)
            : Json::tree($document);
    }

    /**
     * `document` checked as an extraction as `Request::encode` writes it, with its exact numbers, and copied, its items
     * in ID order, so nothing the extractor holds is shared with it.
     */
    private static function normalized(mixed $document): \stdClass
    {
        $finished = self::finished($document);
        if (!$finished instanceof \stdClass) {
            throw new \InvalidArgumentException('Extraction is not well formed: an extraction is an object');
        }
        $normalized = ExactNumbers::written($finished);
        CanonicalJson::encode($normalized);
        WellFormed::check($normalized);
        $ids = [];
        foreach (['entities', 'relationships'] as $field) {
            usort($normalized->{$field}, static fn (\stdClass $a, \stdClass $b): int => Order::utf16($a->id, $b->id));
            foreach ($normalized->{$field} as $item) {
                if (isset($ids[$item->id])) {
                    throw new \InvalidArgumentException('Extraction is not well formed: two items have the id ' . Words::quoted($item->id));
                }
                $ids[$item->id] = true;
            }
        }
        self::previousIds($normalized, $ids);
        $drawn = array_fill_keys(array_map(static fn (\stdClass $entity): string => $entity->id, $normalized->entities), true);
        foreach ($normalized->relationships as $edge) {
            if (!isset($drawn[$edge->from], $drawn[$edge->to])) {
                throw new \InvalidArgumentException("Relationship {$edge->id} has an endpoint not drawn by the extraction");
            }
        }

        return $normalized;
    }

    /**
     * Refuses a previous ID an item still has, or one an entity and a relationship both claim.
     *
     * @param array<string, true> $ids
     */
    private static function previousIds(\stdClass $document, array $ids): void
    {
        $claims = [];
        foreach (['entities', 'relationships'] as $field) {
            foreach ($document->{$field} as $item) {
                foreach ($item->previousIds ?? [] as $previous) {
                    $claimed = $claims[$previous] ?? null;
                    if (isset($ids[$previous]) || ($claimed !== null && $claimed !== $field)) {
                        throw new \InvalidArgumentException(Words::say(Messages::EXTENSION_AMBIGUOUS_PREVIOUS_ID, ['id' => Words::quoted($previous)]));
                    }
                    $claims[$previous] = $field;
                }
            }
        }
    }
}
