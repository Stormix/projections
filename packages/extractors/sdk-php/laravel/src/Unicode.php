<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel;

/**
 * Text as Rust's standard library reads it, on UTF-8 with PHP's bundled extensions alone (no `mbstring` or `intl`): its
 * characters, the whitespace, letters, digits and capitals among them, and lowercase, from `UnicodeData`.
 *
 * @internal
 */
final class Unicode
{
    /** Capital sigma, which lowercases to `ς` at the end of a word. */
    private const string SIGMA = "\u{03A3}";

    /** @var array<string, array{list<int>, list<int>}> Each table, parsed: its ranges' starts and ends. */
    private static array $tables = [];

    /** @var array<int, string>|null What `char::to_lowercase` changes, by code point. */
    private static ?array $lowercase = null;

    private function __construct() {}

    /**
     * The characters of `text`, each its bytes; a byte that starts no character is one of its own.
     *
     * @return list<string>
     */
    public static function chars(string $text): array
    {
        if ($text === '') {
            return [];
        } elseif (preg_match_all('/./su', $text, $matches) !== false) {
            return $matches[0];
        }
        $chars = [];
        for ($at = 0, $length = strlen($text); $at < $length; $at += strlen($chars[array_key_last($chars)])) {
            $chars[] = self::charAt($text, $at);
        }

        return $chars;
    }

    /** The character starting at byte `at` of `text` (`''` past its end), as many bytes as its first says. */
    public static function charAt(string $text, int $at): string
    {
        if (!isset($text[$at])) {
            return '';
        }
        $lead = ord($text[$at]);
        if ($lead < 0x80) {
            return $text[$at];
        }

        return substr($text, $at, self::width($lead));
    }

    /** How many bytes the character a UTF-8 lead byte starts has: 1 for a byte that starts none. */
    public static function width(int $lead): int
    {
        if ($lead >= 0xF0 && $lead <= 0xF4) {
            return 4;
        } elseif ($lead >= 0xE0 && $lead <= 0xEF) {
            return 3;
        } elseif ($lead >= 0xC2 && $lead <= 0xDF) {
            return 2;
        }

        return 1;
    }

    /** The code point of the character `c`. */
    public static function codepoint(string $c): int
    {
        $lead = ord($c[0]);
        if ($lead < 0x80 || strlen($c) === 1) {
            return $lead;
        } elseif (strlen($c) === 2) {
            return (($lead & 0x1F) << 6) | (ord($c[1]) & 0x3F);
        } elseif (strlen($c) === 3) {
            return (($lead & 0x0F) << 12) | ((ord($c[1]) & 0x3F) << 6) | (ord($c[2]) & 0x3F);
        }

        return (($lead & 0x07) << 18) | ((ord($c[1]) & 0x3F) << 12) | ((ord($c[2]) & 0x3F) << 6) | (ord($c[3]) & 0x3F);
    }

    /** The character of the code point `codepoint`, in UTF-8. */
    public static function character(int $codepoint): string
    {
        if ($codepoint < 0x80) {
            return chr($codepoint);
        } elseif ($codepoint < 0x800) {
            return chr(0xC0 | ($codepoint >> 6)) . chr(0x80 | ($codepoint & 0x3F));
        } elseif ($codepoint < 0x10000) {
            return chr(0xE0 | ($codepoint >> 12)) . chr(0x80 | (($codepoint >> 6) & 0x3F)) . chr(0x80 | ($codepoint & 0x3F));
        }

        return chr(0xF0 | ($codepoint >> 18)) . chr(0x80 | (($codepoint >> 12) & 0x3F)) . chr(0x80 | (($codepoint >> 6) & 0x3F)) . chr(0x80 | ($codepoint & 0x3F));
    }

    /** Whether the character `c` is whitespace, as `char::is_whitespace` says. */
    public static function isWhitespace(string $c): bool
    {
        if (strlen($c) <= 1) {
            return $c === ' ' || ($c >= "\t" && $c <= "\r");
        }

        return self::in('WHITE_SPACE', $c);
    }

    /** Whether the character `c` is a letter, as `char::is_alphabetic` says. */
    public static function isAlphabetic(string $c): bool
    {
        if (strlen($c) <= 1) {
            return ($c >= 'a' && $c <= 'z') || ($c >= 'A' && $c <= 'Z');
        }

        return self::in('ALPHABETIC', $c);
    }

    /** Whether the character `c` is a letter or a number, as `char::is_alphanumeric` says. */
    public static function isAlphanumeric(string $c): bool
    {
        if (strlen($c) <= 1) {
            return ($c >= 'a' && $c <= 'z') || ($c >= 'A' && $c <= 'Z') || ($c >= '0' && $c <= '9');
        }

        return self::in('ALPHABETIC', $c) || self::in('NUMERIC', $c);
    }

    /** Whether the character `c` is a capital, as `char::is_uppercase` says. */
    public static function isUppercase(string $c): bool
    {
        if (strlen($c) <= 1) {
            return $c >= 'A' && $c <= 'Z';
        }

        return self::in('UPPERCASE', $c);
    }

    /** The character `c` in lowercase, as `char::to_lowercase` gives it: one character or more. */
    public static function lowerChar(string $c): string
    {
        if (strlen($c) === 1) {
            return strtolower($c);
        }
        self::$lowercase ??= self::mapping(UnicodeData::LOWERCASE);

        return self::$lowercase[self::codepoint($c)] ?? $c;
    }

    /** `text` in lowercase, as `str::to_lowercase` gives it: a capital sigma at the end of a word is `ς`. */
    public static function lower(string $text): string
    {
        if (preg_match('/[\x80-\xFF]/', $text) !== 1) {
            return strtolower($text);
        }
        $chars = self::chars($text);
        $lower = '';
        foreach ($chars as $index => $c) {
            if ($c === self::SIGMA) {
                $final = self::casedAfterIgnorable(array_reverse(array_slice($chars, 0, $index)))
                    && !self::casedAfterIgnorable(array_slice($chars, $index + 1));
                $lower .= $final ? "\u{03C2}" : "\u{03C3}";
            } else {
                $lower .= self::lowerChar($c);
            }
        }

        return $lower;
    }

    /** `text` without the whitespace at its start and end, as `str::trim` leaves it. */
    public static function trim(string $text): string
    {
        return self::trimEnd(self::trimStart($text));
    }

    /** `text` without the whitespace at its start, as `str::trim_start` leaves it. */
    public static function trimStart(string $text): string
    {
        $at = 0;
        $length = strlen($text);
        while ($at < $length && self::isWhitespace($c = self::charAt($text, $at))) {
            $at += strlen($c);
        }

        return substr($text, $at);
    }

    /** `text` without the whitespace at its end, as `str::trim_end` leaves it. */
    public static function trimEnd(string $text): string
    {
        $chars = self::chars($text);
        while ($chars !== [] && self::isWhitespace($chars[array_key_last($chars)])) {
            array_pop($chars);
        }

        return implode('', $chars);
    }

    /**
     * The words of `text`, split at whitespace, as `str::split_whitespace` gives them.
     *
     * @return list<string>
     */
    public static function words(string $text): array
    {
        $words = [];
        $word = '';
        foreach (self::chars($text) as $c) {
            if (self::isWhitespace($c)) {
                if ($word !== '') {
                    $words[] = $word;
                }
                $word = '';
            } else {
                $word .= $c;
            }
        }
        if ($word !== '') {
            $words[] = $word;
        }

        return $words;
    }

    /**
     * Why `bytes` aren't UTF-8, as Rust's `Utf8Error` says it (`invalid utf-8 sequence of 1 bytes from index 5`); null
     * when they are.
     */
    public static function utf8Error(string $bytes): ?string
    {
        if (preg_match('//u', $bytes) === 1) {
            return null;
        }
        $length = strlen($bytes);
        for ($at = 0; $at < $length;) {
            $lead = ord($bytes[$at]);
            if ($lead < 0x80) {
                $at++;
                continue;
            }
            [$size, $low, $high] = self::sequence($lead);
            if ($size === 0) {
                return "invalid utf-8 sequence of 1 bytes from index {$at}";
            }
            for ($valid = 1; $valid < $size; $valid++) {
                if ($at + $valid >= $length) {
                    return "incomplete utf-8 byte sequence from index {$at}";
                }
                $byte = ord($bytes[$at + $valid]);
                $first = $valid === 1;
                if ($byte < ($first ? $low : 0x80) || $byte > ($first ? $high : 0xBF)) {
                    return "invalid utf-8 sequence of {$valid} bytes from index {$at}";
                }
            }
            $at += $size;
        }

        return null;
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
            $lead >= 0xE1 && $lead <= 0xEC, $lead === 0xEE, $lead === 0xEF => [3, 0x80, 0xBF],
            $lead === 0xED => [3, 0x80, 0x9F],
            $lead === 0xF0 => [4, 0x90, 0xBF],
            $lead >= 0xF1 && $lead <= 0xF3 => [4, 0x80, 0xBF],
            $lead === 0xF4 => [4, 0x80, 0x8F],
            default => [0, 0, 0],
        };
    }

    /**
     * Whether, past the case-ignorable characters at the start of `chars`, the next one is cased: what `str::to_lowercase`
     * asks before and after a sigma.
     *
     * @param list<string> $chars
     */
    private static function casedAfterIgnorable(array $chars): bool
    {
        foreach ($chars as $c) {
            if (!self::in('CASE_IGNORABLE', $c)) {
                return self::in('CASED', $c);
            }
        }

        return false;
    }

    /** Whether the character `c` is in the table `name` of `UnicodeData`. */
    private static function in(string $name, string $c): bool
    {
        [$starts, $ends] = self::$tables[$name] ??= self::ranges(constant(UnicodeData::class . "::{$name}"));
        $codepoint = self::codepoint($c);
        $low = 0;
        $high = count($starts) - 1;
        while ($low <= $high) {
            $middle = ($low + $high) >> 1;
            if ($codepoint < $starts[$middle]) {
                $high = $middle - 1;
            } elseif ($codepoint > $ends[$middle]) {
                $low = $middle + 1;
            } else {
                return true;
            }
        }

        return false;
    }

    /**
     * A table's ranges, `41-5A,61`, as their starts and ends.
     *
     * @return array{list<int>, list<int>}
     */
    private static function ranges(string $table): array
    {
        $starts = [];
        $ends = [];
        foreach (explode(',', $table) as $range) {
            [$start, $end] = array_pad(explode('-', $range), 2, null);
            $starts[] = (int) hexdec($start);
            $ends[] = (int) hexdec($end ?? $start);
        }

        return [$starts, $ends];
    }

    /**
     * A mapping, `130:69 307`, by code point.
     *
     * @return array<int, string>
     */
    private static function mapping(string $table): array
    {
        $mapping = [];
        foreach (explode(',', $table) as $entry) {
            [$from, $to] = explode(':', $entry);
            $mapping[(int) hexdec($from)] = implode('', array_map(static fn (string $hex): string => self::character((int) hexdec($hex)), explode(' ', $to)));
        }

        return $mapping;
    }
}
