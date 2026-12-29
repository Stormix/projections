<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * JSON as the SDK reads and writes it: decoded with JSON objects as `\stdClass`, so `{}` and `[]` stay apart and a
 * document is written back as it was read, and encoded as JavaScript's `JSON.stringify` writes it, with no characters
 * escaped that it leaves alone and every float in the fewest digits that read back as it. The protocol's types
 * (`Schema\…`) read and write their fields with it.
 */
final class Json
{
    /** How deep a document may nest: deeper than any extraction or request needs. */
    private const int MAX_DEPTH = 4096;

    /** The flags every document is written with: characters left as they are, as JavaScript writes them. */
    private const int WRITE = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS
        | JSON_PRESERVE_ZERO_FRACTION | JSON_THROW_ON_ERROR;

    private function __construct() {}

    /**
     * The value `text` holds: JSON objects as `\stdClass`, arrays as lists.
     *
     * @throws \JsonException it isn't JSON
     */
    public static function decode(string $text): mixed
    {
        return json_decode($text, false, self::MAX_DEPTH, JSON_THROW_ON_ERROR);
    }

    /**
     * `value` as JSON, compact: an array that is a list as an array, any other array or object as an object (a
     * `\JsonSerializable` as what it serializes to, an `ExactNumber` as the number its text is), each float in the
     * fewest digits that read back as it, whatever php.ini sets `serialize_precision` to.
     *
     * @throws \JsonException it holds a value JSON can't: a float that isn't finite, a string that isn't UTF-8
     */
    public static function encode(mixed $value, int $flags = 0): string
    {
        [$written, $mark] = self::marked($value, $flags);
        if (!str_contains($written, $mark)) {
            return $written;
        }

        // Each held number's mark, quoted, as the number its text is: digits and an exponent, which JSON writes as is.
        return preg_replace_callback(
            '/"' . preg_quote($mark, '/') . '([-+.0-9e]+)"/u',
            static fn (array $held): string => $held[1],
            $written,
        );
    }

    /**
     * `value` as the JSON value it writes, decoded: what the runner reads of it, each `ExactNumber` in it kept.
     *
     * @throws \JsonException it holds a value JSON can't
     */
    public static function tree(mixed $value): mixed
    {
        [$written, $mark] = self::marked($value, 0);
        $tree = self::decode($written);

        return str_contains($written, $mark) ? self::unmarked($tree, $mark) : $tree;
    }

    /**
     * `value` as `json_encode` writes it, each `ExactNumber` with a mark of this write alone, and that mark.
     *
     * @return array{string, string}
     */
    private static function marked(mixed $value, int $flags): array
    {
        return ExactNumber::marking(static function () use ($value, $flags): string {
            $precision = ini_get('serialize_precision');
            ini_set('serialize_precision', '-1');
            try {
                return json_encode($value, self::WRITE | $flags, self::MAX_DEPTH);
            } finally {
                ini_set('serialize_precision', $precision === false ? '-1' : $precision);
            }
        });
    }

    /** A decoded value with each held number `mark` marks the `ExactNumber` it stands for. */
    private static function unmarked(mixed $value, string $mark): mixed
    {
        if (is_string($value)) {
            return ExactNumber::unmarked($value, $mark);
        } elseif (is_array($value)) {
            return array_map(static fn (mixed $item): mixed => self::unmarked($item, $mark), $value);
        } elseif ($value instanceof \stdClass) {
            foreach (get_object_vars($value) as $name => $item) {
                $value->{$name} = self::unmarked($item, $mark);
            }

            return $value;
        } else {
            return $value;
        }
    }

    /**
     * The fields of a decoded JSON object (`\stdClass`) or an array, by name; none for anything else.
     *
     * @return array<string|int, mixed>
     */
    public static function fields(mixed $json): array
    {
        if ($json instanceof \stdClass) {
            return get_object_vars($json);
        } elseif (is_array($json)) {
            return $json;
        } else {
            return [];
        }
    }

    /** `value` when it is a string, else null. */
    public static function string(mixed $value): ?string
    {
        return is_string($value) ? $value : null;
    }

    /** `value` when it is a boolean, else null. */
    public static function bool(mixed $value): ?bool
    {
        return is_bool($value) ? $value : null;
    }

    /** `value` when it is a whole number an `int` holds (`3`, or `3.0`, as JSON reads it), else null. */
    public static function int(mixed $value): ?int
    {
        if (is_int($value)) {
            return $value;
        } elseif (is_float($value) && is_finite($value) && floor($value) === $value && $value >= (float) PHP_INT_MIN && $value < -(float) PHP_INT_MIN) {
            return (int) $value;
        } else {
            return null;
        }
    }

    /** `value` as a float when it is a number, else null. */
    public static function float(mixed $value): ?float
    {
        return is_int($value) || is_float($value) ? (float) $value : null;
    }

    /**
     * `value` when it is a JSON object: a `\stdClass` or other object, or an array that isn't a nonempty list; else
     * null.
     *
     * @return array<string, mixed>|object|null
     */
    public static function object(mixed $value): array|object|null
    {
        if (is_object($value)) {
            return $value;
        } elseif (is_array($value) && ($value === [] || !array_is_list($value))) {
            return $value;
        } else {
            return null;
        }
    }

    /**
     * `value` as a JSON object writes it: an empty array as `{}`, which `json_encode` would write as `[]`.
     *
     * @param array<string, mixed>|object|null $value
     *
     * @return array<string, mixed>|object|null
     */
    public static function asObject(array|object|null $value): array|object|null
    {
        return $value === [] ? new \stdClass() : $value;
    }

    /**
     * The items of `value`, a list, each read by `read` (an item it reads as null is left out); null when it isn't
     * a list.
     *
     * @template T
     *
     * @param callable(mixed): (T|null) $read
     *
     * @return list<T>|null
     */
    public static function list(mixed $value, callable $read): ?array
    {
        if (!is_array($value) || !array_is_list($value)) {
            return null;
        }
        $items = [];
        foreach ($value as $item) {
            $kept = $read($item);
            if ($kept !== null) {
                $items[] = $kept;
            }
        }

        return $items;
    }

    /**
     * The record `value` holds, read by `read`, when it is a JSON object; else null.
     *
     * @template T
     *
     * @param callable(mixed): T $read
     *
     * @return T|null
     */
    public static function record(mixed $value, callable $read): mixed
    {
        return is_object($value) || is_array($value) ? $read($value) : null;
    }

    /**
     * The case of `enum` whose value `value` is, or `value` itself when it is one; else null.
     *
     * @template T of \BackedEnum
     *
     * @param class-string<T> $enum
     *
     * @return T|null
     */
    public static function enum(mixed $value, string $enum): ?\BackedEnum
    {
        if ($value instanceof $enum) {
            return $value;
        } elseif (is_string($value) || is_int($value)) {
            return $enum::tryFrom($value);
        } else {
            return null;
        }
    }

    /**
     * The fields among `fields` that `known` doesn't name, by name.
     *
     * @param array<string|int, mixed> $fields
     * @param list<string> $known
     *
     * @return array<string, mixed>
     */
    public static function others(array $fields, array $known): array
    {
        $others = [];
        foreach ($fields as $name => $value) {
            if (!in_array((string) $name, $known, true)) {
                $others[(string) $name] = $value;
            }
        }

        return $others;
    }

    /**
     * A JSON object of the `fields` that are set (not null), in their order, then each of `others` they don't name.
     *
     * @param array<string, mixed> $fields
     * @param array<string, mixed> $others
     */
    public static function set(array $fields, array $others = []): object
    {
        $object = new \stdClass();
        foreach ($fields as $name => $value) {
            if ($value !== null) {
                $object->{$name} = $value;
            }
        }
        foreach ($others as $name => $value) {
            if (!property_exists($object, (string) $name) && !array_key_exists((string) $name, $fields)) {
                $object->{$name} = $value;
            }
        }

        return $object;
    }
}
