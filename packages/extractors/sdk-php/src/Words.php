<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * How the SDK says things: the shared messages (`Messages`) with their placeholders filled, and values named in
 * JSON's terms, as every SDK names them.
 *
 * @internal
 */
final class Words
{
    private function __construct() {}

    /**
     * `template`, a shared message, each of its `{placeholder}`s filled from `values` by name; one `values` lacks is
     * left as it is.
     *
     * @param array<string, string|int> $values
     */
    public static function say(string $template, array $values = []): string
    {
        return preg_replace_callback(
            '/\{([a-zA-Z]+)\}/',
            static fn (array $match): string => array_key_exists($match[1], $values) ? (string) $values[$match[1]] : $match[0],
            $template,
        ) ?? $template;
    }

    /** `value` as JSON writes it (`"a"`, `3`, `null`), as a message quotes it; a value JSON can't write, by its type. */
    public static function quoted(mixed $value): string
    {
        try {
            return Json::encode($value);
        } catch (\JsonException) {
            return get_debug_type($value);
        }
    }

    /** What `value` is, in JSON's terms: `null`, `a boolean`, `a number`, `a string`, `an array` or `an object`. */
    public static function described(mixed $value): string
    {
        if ($value === null) {
            return 'null';
        } elseif (is_bool($value)) {
            return 'a boolean';
        } elseif (is_int($value) || is_float($value)) {
            return 'a number';
        } elseif (is_string($value)) {
            return 'a string';
        } elseif (is_array($value) && array_is_list($value)) {
            return 'an array';
        } elseif (is_array($value) || is_object($value)) {
            return 'an object';
        } else {
            return self::article(get_debug_type($value));
        }
    }

    /** `noun` after its indefinite article: `an entity`, `a relationship`. */
    public static function article(string $noun): string
    {
        return (preg_match('/^[aeiou]/i', $noun) === 1 ? 'an ' : 'a ') . $noun;
    }
}
