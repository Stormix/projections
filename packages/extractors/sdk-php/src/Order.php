<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The orders the protocol writes strings in: an item's ID in UTF-16 code units, the Engine's order, and a path in its
 * UTF-8 bytes.
 *
 * @internal
 */
final class Order
{
    private function __construct() {}

    /**
     * How `a` compares with `b`, UTF-8 strings, in UTF-16 code units. UTF-8's bytes compare as code points do, and so
     * as UTF-16's units do, but for U+E000 to U+FFFF, which UTF-16 writes after the surrogates every character from
     * U+10000 is written with: so each of their lead bytes, 0xEE and 0xEF, compares as a byte above a four-byte
     * character's lead (0xF0 to 0xF4), which no UTF-8 holds.
     */
    public static function utf16(string $a, string $b): int
    {
        return strcmp(strtr($a, "\xEE\xEF", "\xF5\xF6"), strtr($b, "\xEE\xEF", "\xF5\xF6"));
    }

    /**
     * `strings` in UTF-8 byte order, each once.
     *
     * @param iterable<string> $strings
     *
     * @return list<string>
     */
    public static function bytes(iterable $strings): array
    {
        $sorted = [];
        foreach ($strings as $string) {
            $sorted[$string] = true;
        }
        $sorted = array_map('strval', array_keys($sorted));
        usort($sorted, strcmp(...));

        return $sorted;
    }
}
