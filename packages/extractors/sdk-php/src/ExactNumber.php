<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A number neither an `int` nor a `float` holds exactly: an integer past an `int`'s 64 bits (a `uint64`, a 128-bit ID),
 * or a double's text no `float` writes (`1e+400`, or more digits than a double has), as `Generations` reads one back from
 * an exact number a writer wrote. `Request::encode` writes it as an exact number, `{"exactNumber": "<text>"}`, when it is
 * past JavaScript's safe-integer range, and `Json::encode` as the number its text is ("Exact numbers" in the extractions
 * contract).
 */
final class ExactNumber implements \JsonSerializable
{
    /** An integer's text as an exact number writes it. */
    private const string INTEGER = '/\A-?(?:0|[1-9][0-9]*)\z/';

    /** A double's text as an exact number writes it, as ECMAScript's `Number#toExponential()` does. */
    private const string DOUBLE = '/\A-?[1-9](?:\.[0-9]*[1-9])?e[+-](?:0|[1-9][0-9]*)\z/';

    /** The largest integer JavaScript holds exactly, `Number.MAX_SAFE_INTEGER`, as the Engine checks numbers. */
    private const int SAFE_INTEGER = 9007199254740991;

    /** How many random bytes make the mark a held number is serialized with while the SDK writes JSON. */
    private const int MARK_BYTES = 16;

    /** The mark of the JSON write under way (`marking`), made afresh for each; null when none is. */
    private static ?string $mark = null;

    private function __construct(
        /** The number's canonical text: an integer's digits, or a double's exponent form. */
        public readonly string $text,
    ) {}

    /**
     * An integer of any size, from its decimal digits (`"18446744073709551615"`, `"-0012"`).
     *
     * @throws \InvalidArgumentException `digits` isn't an integer's decimal digits
     */
    public static function integer(string $digits): self
    {
        if (preg_match('/\A(-?)0*([0-9]+)\z/', $digits, $parts) !== 1) {
            throw new \InvalidArgumentException('An exact integer is decimal digits, not ' . Words::quoted($digits));
        }
        $magnitude = ltrim($parts[2], '0');

        return new self($magnitude === '' ? '0' : $parts[1] . $magnitude);
    }

    /**
     * The number an exact number's canonical text stands for, as a reader reads `{"exactNumber": text}` back: an
     * integer's digits as an `int` when one holds it, and a double's exponent form as a `float` when one writes it;
     * otherwise an `ExactNumber` of the text. Null when the text isn't canonical (`"n/a"`, `"007"`, `"1E+20"`), so the
     * object holds no exact number.
     */
    public static function parse(string $text): int|float|self|null
    {
        if (preg_match(self::INTEGER, $text) === 1) {
            $integer = (int) $text;

            // An int holds it when its digits read back the same. "-0" matches the canonical pattern (the extraction
            // schema's $defs/exactNumber), and every SDK reads it as zero.
            return (string) $integer === $text || $text === '-0' ? $integer : new self($text);
        } elseif (preg_match(self::DOUBLE, $text) === 1) {
            $float = (float) $text;

            // A text past a float's range either way (`1e+400`, or `1e-400`, which underflows to zero) is held as given.
            $written = is_finite($float) && $float !== 0.0 && self::exponential($float) === $text;

            return $written ? $float : new self($text);
        } else {
            return null;
        }
    }

    /**
     * The canonical text an extraction writes `value` in as an exact number, when it is a number the Engine can't
     * hold: an integer outside ±(2^53 − 1) as its digits, and an integer-valued float of that magnitude in exponent
     * form, as ECMAScript's `Number#toExponential()` writes it (`1e+308`, `9.223372036854776e+18`), so an integer and a
     * double never share a text. An `ExactNumber` past that range is its text. Null for anything else.
     */
    public static function textOf(mixed $value): ?string
    {
        if (is_int($value)) {
            return $value > self::SAFE_INTEGER || $value < -self::SAFE_INTEGER ? (string) $value : null;
        } elseif (is_float($value)) {
            $whole = is_finite($value) && floor($value) === $value;

            return $whole && abs($value) > self::SAFE_INTEGER ? self::exponential($value) : null;
        } elseif ($value instanceof self) {
            return $value->safe() ? null : $value->text;
        } else {
            return null;
        }
    }

    /**
     * The number as `json_encode` writes it: its text, a string. While `Json::encode` or `Json::tree` writes a value, it is
     * a mark of that write alone, which the write replaces with the number its text is.
     */
    public function jsonSerialize(): string
    {
        return (self::$mark ?? '') . $this->text;
    }

    /**
     * `write`'s result, run with a fresh mark that `jsonSerialize` writes each held number with, and that mark: random
     * and never given out before, so no string a value already holds carries it.
     *
     * @internal `Json` writes with it.
     *
     * @param callable(): string $write
     *
     * @return array{string, string}
     */
    public static function marking(callable $write): array
    {
        $outer = self::$mark;
        $mark = "\u{E000}" . bin2hex(random_bytes(self::MARK_BYTES)) . "\u{E000}";
        self::$mark = $mark;
        try {
            return [$write(), $mark];
        } finally {
            self::$mark = $outer;
        }
    }

    /**
     * The held number a string `jsonSerialize` wrote with `mark` stands for, or the string itself.
     *
     * @internal `Json` reads with it.
     */
    public static function unmarked(string $value, string $mark): string|self
    {
        return str_starts_with($value, $mark) ? new self(substr($value, strlen($mark))) : $value;
    }

    /** Whether the number is an integer within JavaScript's safe-integer range, which a writer writes as it is. */
    private function safe(): bool
    {
        if (preg_match(self::INTEGER, $this->text) !== 1) {
            return false;
        }
        $integer = (int) $this->text;

        return (string) $integer === $this->text && $integer <= self::SAFE_INTEGER && $integer >= -self::SAFE_INTEGER;
    }

    /** A finite, nonzero `float` as ECMAScript's `Number#toExponential()` writes it. */
    private static function exponential(float $value): string
    {
        // The fewest digits that read back as the number, as Json::encode writes them.
        preg_match('/^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/', Json::encode(abs($value)), $parts);
        $whole = $parts[1];
        $all = $whole . ($parts[2] ?? '');
        $significant = ltrim($all, '0');
        $power = (int) ($parts[3] ?? 0) + strlen($whole) - 1 - (strlen($all) - strlen($significant));
        $places = rtrim($significant, '0');
        $mantissa = strlen($places) === 1 ? $places : $places[0] . '.' . substr($places, 1);

        return ($value < 0 ? '-' : '') . $mantissa . 'e' . ($power >= 0 ? '+' : '-') . abs($power);
    }
}
