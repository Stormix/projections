<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/** RFC 8785 canonical JSON: the bytes the Engine hashes, as every SDK writes them. */
final class CanonicalJson
{
    /** The longest run of digits JavaScript writes before switching to exponent notation. */
    private const int PLAIN_DIGITS = 21;

    /** The most leading zeros JavaScript writes after `0.` before switching to exponent notation. */
    private const int LEADING_ZEROS = 6;

    private function __construct() {}

    /**
     * `value` as RFC 8785 canonical JSON: object keys in UTF-16 code-unit order, numbers and strings as JavaScript's
     * `JSON.stringify` writes them, no white space. An array that is a list is an array, any other array or object an
     * object (a `\JsonSerializable` as what it serializes to, a backed enum as its value).
     *
     * @throws \InvalidArgumentException it holds a number JSON can't (NaN, an infinity), or a value that isn't JSON
     */
    public static function encode(mixed $value): string
    {
        if ($value instanceof ExactNumber) {
            // As JavaScript reads its text, so a digest is every SDK's (Python hashes a held float, Java a JsonNumber, as
            // their doubles): past a double's range, it is an infinity JSON can't hold.
            return self::number((float) $value->text);
        } elseif ($value instanceof \JsonSerializable) {
            return self::encode($value->jsonSerialize());
        } elseif ($value instanceof \BackedEnum) {
            return self::encode($value->value);
        } elseif ($value === null) {
            return 'null';
        } elseif (is_bool($value)) {
            return $value ? 'true' : 'false';
        } elseif (is_int($value) || is_float($value)) {
            return self::number((float) $value);
        } elseif (is_string($value)) {
            return self::string($value);
        } elseif (is_array($value) && array_is_list($value)) {
            return '[' . implode(',', array_map(self::encode(...), $value)) . ']';
        } elseif (is_array($value) || $value instanceof \stdClass) {
            $fields = Json::fields($value);
            $keys = array_map('strval', array_keys($fields));
            usort($keys, Order::utf16(...));
            $members = array_map(static fn (string $key): string => self::string($key) . ':' . self::encode($fields[$key]), $keys);

            return '{' . implode(',', $members) . '}';
        } else {
            throw new \InvalidArgumentException(get_debug_type($value) . " isn't a JSON value");
        }
    }

    /** A string as `JSON.stringify` writes it: only quotes, backslashes and control characters escaped. */
    private static function string(string $value): string
    {
        try {
            return Json::encode($value);
        } catch (\JsonException $error) {
            throw new \InvalidArgumentException("A string JSON can't hold: {$error->getMessage()}", 0, $error);
        }
    }

    /** A number as JavaScript's `Number.prototype.toString` writes it, which RFC 8785 adopts. */
    private static function number(float $number): string
    {
        if (is_nan($number) || is_infinite($number)) {
            $named = is_nan($number) ? 'NaN' : ($number > 0 ? 'Infinity' : '-Infinity');
            throw new \InvalidArgumentException(Words::say(Messages::NUMBER_NOT_FINITE, ['value' => $named]));
        }
        if ($number == 0) {
            return '0';
        }
        $sign = $number < 0 ? '-' : '';
        // The fewest digits that read back as the number, as JavaScript writes them.
        preg_match('/^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/', Json::encode(abs($number)), $parts);
        $fraction = $parts[2] ?? '';
        $digits = ltrim($parts[1] . $fraction, '0');
        $exponent = (int) ($parts[3] ?? 0) - strlen($fraction);
        $text = rtrim($digits, '0');
        $exponent += strlen($digits) - strlen($text);
        $count = strlen($text);
        $point = $exponent + $count;
        if ($count <= $point && $point <= self::PLAIN_DIGITS) {
            return $sign . $text . str_repeat('0', $point - $count);
        } elseif (0 < $point && $point <= self::PLAIN_DIGITS) {
            return $sign . substr($text, 0, $point) . '.' . substr($text, $point);
        } elseif (-self::LEADING_ZEROS < $point && $point <= 0) {
            return $sign . '0.' . str_repeat('0', -$point) . $text;
        }
        $power = $point - 1;
        $mantissa = $count === 1 ? $text : $text[0] . '.' . substr($text, 1);

        return $sign . $mantissa . 'e' . ($power >= 0 ? '+' : '-') . abs($power);
    }
}
