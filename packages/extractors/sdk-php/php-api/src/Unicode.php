<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/**
 * The character classes the library reads source and inputs with, as Unicode defines them (`White_Space`,
 * `Alphabetic`, the numbers), on UTF-8 text, with PHP's bundled `pcre` alone: no `mbstring`, `ctype` or `intl`.
 *
 * @internal
 */
final class Unicode
{
    /** The characters Unicode calls `White_Space`, as a character class's contents. */
    private const string WHITE_SPACE = '\x{9}-\x{D}\x{20}\x{85}\x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}';

    /** What a byte sequence that isn't UTF-8 reads as. */
    private const string REPLACEMENT = "\u{FFFD}";

    private function __construct() {}

    /** Whether the character `c` is whitespace, as Unicode's `White_Space` says. */
    public static function isWhitespace(string $c): bool
    {
        if (strlen($c) === 1) {
            return $c === ' ' || ($c >= "\t" && $c <= "\r");
        }

        return preg_match('/^[' . self::WHITE_SPACE . ']$/u', $c) === 1;
    }

    /** Whether the character `c` is an ASCII letter. */
    public static function isAsciiLetter(string $c): bool
    {
        return strlen($c) === 1 && (($c >= 'a' && $c <= 'z') || ($c >= 'A' && $c <= 'Z'));
    }

    /** Whether the character `c` is an ASCII digit. */
    public static function isAsciiDigit(?string $c): bool
    {
        return $c !== null && strlen($c) === 1 && $c >= '0' && $c <= '9';
    }

    /** Whether the character `c` is alphabetic, as Unicode's `Alphabetic` says. */
    public static function isAlphabetic(string $c): bool
    {
        if (strlen($c) === 1) {
            return self::isAsciiLetter($c);
        }

        return preg_match('/^\p{Alphabetic}$/u', $c) === 1;
    }

    /** Whether the character `c` is alphabetic or a number (Unicode's `Alphabetic`, or `Nd`, `Nl` or `No`). */
    public static function isAlphanumeric(string $c): bool
    {
        if (strlen($c) === 1) {
            return self::isAsciiLetter($c) || self::isAsciiDigit($c);
        }

        return preg_match('/^[\p{Alphabetic}\p{Nd}\p{Nl}\p{No}]$/u', $c) === 1;
    }

    /** `text` without the whitespace at its start and end. */
    public static function trim(string $text): string
    {
        return self::trimEnd(self::trimStart($text));
    }

    /** `text` without the whitespace at its start. */
    public static function trimStart(string $text): string
    {
        return preg_replace('/^[' . self::WHITE_SPACE . ']+/u', '', $text) ?? $text;
    }

    /** `text` without the whitespace at its end. */
    public static function trimEnd(string $text): string
    {
        return preg_replace('/[' . self::WHITE_SPACE . ']+$/Du', '', $text) ?? $text;
    }

    /**
     * Where in `text` its first whitespace character is, in bytes, and that character's length; null when it has none.
     *
     * @return array{int, int}|null
     */
    public static function firstWhitespace(string $text): ?array
    {
        if (preg_match('/[' . self::WHITE_SPACE . ']/u', $text, $match, PREG_OFFSET_CAPTURE) !== 1) {
            return null;
        }

        return [$match[0][1], strlen($match[0][0])];
    }

    /** `text` without each `prefix` at its start, however many there are. */
    public static function stripAll(string $text, string $prefix): string
    {
        while ($prefix !== '' && str_starts_with($text, $prefix)) {
            $text = substr($text, strlen($prefix));
        }

        return $text;
    }

    /** `text` without each `suffix` at its end, however many there are. */
    public static function stripAllEnd(string $text, string $suffix): string
    {
        while ($suffix !== '' && str_ends_with($text, $suffix)) {
            $text = substr($text, 0, -strlen($suffix));
        }

        return $text;
    }

    /** `text` without each `affix` at its start and end, however many there are. */
    public static function stripAround(string $text, string $affix): string
    {
        return self::stripAllEnd(self::stripAll($text, $affix), $affix);
    }

    /**
     * `bytes` as UTF-8 text: each maximal part of a sequence that can't be a character replaced by U+FFFD, so a comment
     * or string that isn't UTF-8 doesn't stop the source from being read, as PHP reads source as bytes.
     */
    public static function lossy(string $bytes): string
    {
        if (preg_match('//u', $bytes) === 1) {
            return $bytes;
        }
        $text = '';
        $length = strlen($bytes);
        $at = 0;
        while ($at < $length) {
            $lead = ord($bytes[$at]);
            if ($lead < 0x80) {
                $text .= $bytes[$at];
                $at++;
                continue;
            }
            [$size, $low, $high] = self::sequence($lead);
            if ($size === 0) {
                $text .= self::REPLACEMENT;
                $at++;
                continue;
            }
            $valid = 1;
            while ($valid < $size && $at + $valid < $length) {
                $byte = ord($bytes[$at + $valid]);
                $first = $valid === 1;
                if ($byte < ($first ? $low : 0x80) || $byte > ($first ? $high : 0xBF)) {
                    break;
                }
                $valid++;
            }
            $text .= $valid === $size ? substr($bytes, $at, $size) : self::REPLACEMENT;
            $at += $valid;
        }

        return $text;
    }

    /**
     * The length of the character a UTF-8 lead byte starts, and the range its second byte must be in; `[0, 0, 0]` for
     * a byte no character starts with.
     *
     * @return array{int, int, int}
     */
    private static function sequence(int $lead): array
    {
        return match (true) {
            $lead >= 0xC2 && $lead <= 0xDF => [2, 0x80, 0xBF],
            $lead === 0xE0 => [3, 0xA0, 0xBF],
            $lead === 0xED => [3, 0x80, 0x9F],
            $lead >= 0xE1 && $lead <= 0xEF => [3, 0x80, 0xBF],
            $lead === 0xF0 => [4, 0x90, 0xBF],
            $lead >= 0xF1 && $lead <= 0xF3 => [4, 0x80, 0xBF],
            $lead === 0xF4 => [4, 0x80, 0x8F],
            default => [0, 0, 0],
        };
    }

    /** The length in bytes of the UTF-8 character whose first byte is `lead`, in text that is UTF-8. */
    public static function width(string $lead): int
    {
        $byte = ord($lead);

        return match (true) {
            $byte < 0x80 => 1,
            $byte < 0xE0 => 2,
            $byte < 0xF0 => 3,
            default => 4,
        };
    }

    /**
     * `text` as a quoted string literal, as Rust's `{:?}` writes one in a message: `"`, `\` and control characters
     * escaped, and so are the characters that combine with the one before them or can't be shown, as `\u{…}`.
     */
    public static function debugQuoted(string $text): string
    {
        $escapes = ['"' => '\\"', '\\' => '\\\\', "\t" => '\\t', "\r" => '\\r', "\n" => '\\n', "\0" => '\\0'];
        $written = '"';
        foreach (preg_split('//u', $text, -1, PREG_SPLIT_NO_EMPTY) ?: [] as $c) {
            if (isset($escapes[$c])) {
                $written .= $escapes[$c];
            } elseif (preg_match('/^[\p{C}\p{Mn}\p{Me}\p{Zl}\p{Zp}]$/u', $c) === 1 || ($c !== ' ' && preg_match('/^\p{Zs}$/u', $c) === 1)) {
                $written .= sprintf('\\u{%x}', self::codepoint($c));
            } else {
                $written .= $c;
            }
        }

        return $written . '"';
    }

    /** The code point of the UTF-8 character `c`. */
    private static function codepoint(string $c): int
    {
        $count = strlen($c);
        if ($count === 1) {
            return ord($c);
        }
        $point = ord($c[0]) & (0xFF >> ($count + 1));
        for ($index = 1; $index < $count; $index++) {
            $point = ($point << 6) | (ord($c[$index]) & 0x3F);
        }

        return $point;
    }
}
