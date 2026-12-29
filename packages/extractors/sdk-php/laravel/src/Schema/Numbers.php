<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/**
 * Numbers as Rust reads them from text, so a default is the number Laravel's migrations and dumps write: a 64-bit
 * integer when the text is one, else a double, else none.
 *
 * @internal
 */
final class Numbers
{
    /** The digits of the largest 64-bit integer, which a negative one may exceed by one. */
    private const string MAX_DIGITS = '9223372036854775807';

    private function __construct() {}

    /** `text` as a 64-bit integer, as Rust's `str::parse::<i64>` reads one: an optional sign, then digits alone. */
    public static function integer(string $text): ?int
    {
        if (preg_match('/^([+-]?)([0-9]+)$/D', $text, $parts) !== 1) {
            return null;
        }
        $digits = ltrim($parts[2], '0');
        $limit = $parts[1] === '-' ? '9223372036854775808' : self::MAX_DIGITS;
        if (strlen($digits) > strlen($limit) || (strlen($digits) === strlen($limit) && strcmp($digits, $limit) > 0)) {
            return null;
        } elseif ($digits === $limit && $parts[1] === '-') {
            return PHP_INT_MIN;
        }
        $value = (int) $digits;

        return $parts[1] === '-' ? -$value : $value;
    }

    /**
     * `text` as a double, as Rust's `str::parse::<f64>` reads one (`1.5`, `.5`, `1e3`, `inf`, `NaN`); null when it
     * isn't one.
     */
    public static function double(string $text): ?float
    {
        if (preg_match('/^[+-]?(?:inf|infinity|nan)$/Di', $text) === 1) {
            $sign = str_starts_with($text, '-') ? -1.0 : 1.0;

            return stripos($text, 'nan') !== false ? NAN : $sign * INF;
        } elseif (preg_match('/^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/D', $text) !== 1) {
            return null;
        }

        return (float) $text;
    }

    /**
     * The JSON a number written as `text` is, as `serde_json` holds it: an integer, a finite double, null for one that
     * isn't finite, or the text when it is neither.
     */
    public static function json(string $text): int|float|string|null
    {
        $integer = self::integer($text);
        if ($integer !== null) {
            return $integer;
        }
        $double = self::double($text);
        if ($double === null) {
            return $text;
        }

        return is_finite($double) ? $double : null;
    }
}
