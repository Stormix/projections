<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Tests;

use GitHubNext\Projections\Laravel\Unicode;

require_once __DIR__ . '/RouteRequests.php';

/**
 * The differential corpus `laravel-routes` moved to PHP with (`packages/extractors/laravel-routes/tests/fixtures/corpus`,
 * its README says how it was made): applications, the inputs each case reads them with, and what the Rust reader wrote
 * for each, which the library must write again.
 */
final class RouteCorpus
{
    /** How many hex digits of an extraction's SHA-256 a truncation case keeps. */
    public const int DIGEST_LENGTH = 16;

    /** What the corpus's runner writes to stderr before each case's lines: a NUL, which no log line holds. */
    public const string MARK = "\0case ";

    private function __construct() {}

    /**
     * The lines of the corpus's JSON Lines file `name`, each decoded.
     *
     * @return list<object>
     */
    public static function lines(string $name): array
    {
        $lines = array_filter(explode("\n", (string) file_get_contents(self::path($name))), static fn (string $line): bool => $line !== '');

        return array_values(array_map(static fn (string $line): object => json_decode($line, false, 512, JSON_THROW_ON_ERROR), $lines));
    }

    /**
     * A scratch repository holding each of the corpus's applications (`apps.jsonl`), by name, removed when the process
     * ends.
     *
     * @return array<string, string>
     */
    public static function applications(): array
    {
        $files = [];
        foreach (self::lines('apps.jsonl') as $file) {
            $files[$file->app][$file->path] = $file->contents;
        }

        return array_map(static fn (array $contents): string => Requests::repository($contents), $files);
    }

    /** The corpus's directory, or a path in it. */
    public static function path(string $path = ''): string
    {
        return RouteRequests::fixtures('corpus' . ($path === '' ? '' : "/{$path}"));
    }

    /**
     * An extraction's JSON as both sides are compared: its entities and relationships in order of ID (UTF-16 code
     * units, the Engine's order), each object's members in byte order, written with PHP's pretty printer.
     */
    public static function canonical(string $json): string
    {
        $value = json_decode($json, false, 512, JSON_THROW_ON_ERROR);
        foreach (['entities', 'relationships'] as $items) {
            if (isset($value->{$items}) && is_array($value->{$items})) {
                usort($value->{$items}, static fn (object $a, object $b): int => self::compare(self::utf16($a->id), self::utf16($b->id)));
            }
        }

        return json_encode(self::sorted($value), JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    }

    /** The first `DIGEST_LENGTH` hex digits of `text`'s SHA-256. */
    public static function digest(string $text): string
    {
        return substr(hash('sha256', $text), 0, self::DIGEST_LENGTH);
    }

    /** `value` with each object's members in byte order, objects kept objects. */
    private static function sorted(mixed $value): mixed
    {
        if ($value instanceof \stdClass) {
            $members = get_object_vars($value);
            uksort($members, static fn (int|string $a, int|string $b): int => strcmp((string) $a, (string) $b));
            $sorted = new \stdClass();
            foreach ($members as $name => $member) {
                $sorted->{$name} = self::sorted($member);
            }

            return $sorted;
        } elseif (is_array($value)) {
            return array_map(self::sorted(...), $value);
        }

        return $value;
    }

    /**
     * Two lists of code units in lexicographic order.
     *
     * @param list<int> $a
     * @param list<int> $b
     */
    private static function compare(array $a, array $b): int
    {
        foreach ($a as $index => $unit) {
            if (!isset($b[$index])) {
                return 1;
            } elseif ($unit !== $b[$index]) {
                return $unit <=> $b[$index];
            }
        }

        return count($a) <=> count($b);
    }

    /**
     * `text`'s UTF-16 code units, which order as the Engine orders IDs.
     *
     * @return list<int>
     */
    private static function utf16(string $text): array
    {
        $units = [];
        foreach (Unicode::chars($text) as $c) {
            $codepoint = Unicode::codepoint($c);
            if ($codepoint >= 0x10000) {
                $codepoint -= 0x10000;
                $units[] = 0xD800 | ($codepoint >> 10);
                $units[] = 0xDC00 | ($codepoint & 0x3FF);
            } else {
                $units[] = $codepoint;
            }
        }

        return $units;
    }
}
