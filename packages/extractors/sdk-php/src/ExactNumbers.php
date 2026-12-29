<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The writer for numbers past JavaScript's safe-integer range and the objects that look like the form it writes them
 * in ("Exact numbers" and "Reserved forms" in the extractions contract), and the reader that reads them back.
 *
 * @internal
 */
final class ExactNumbers
{
    /** The reserved name of an exact number. */
    private const string EXACT_NUMBER = 'exactNumber';

    /** The character that escapes a real object that looks like a reserved form. */
    private const string ESCAPE = '~';

    private function __construct() {}

    /**
     * `document`, a finished extraction, as the Engine holds it: in its items' `data` and its `metadata`, each one-key
     * object whose key is `exactNumber` after any `~` escaped with one more `~`, whatever its value, then each number
     * past JavaScript's safe-integer range (`ExactNumber::textOf`) as an exact number, `{"exactNumber": "<text>"}`. A
     * new document: `document` is unchanged.
     */
    public static function written(\stdClass $document): \stdClass
    {
        $written = clone $document;
        foreach (['entities', 'relationships'] as $listed) {
            if (is_array($document->{$listed} ?? null)) {
                $written->{$listed} = array_map(self::item(...), $document->{$listed});
            }
        }
        if (($document->metadata ?? null) instanceof \stdClass) {
            $written->metadata = self::fields($document->metadata);
        }

        return $written;
    }

    /** An entity or relationship with its `data` written; anything else as it is. */
    private static function item(mixed $item): mixed
    {
        if (!$item instanceof \stdClass || !($item->data ?? null) instanceof \stdClass) {
            return $item;
        }
        $written = clone $item;
        $written->data = self::fields($item->data);

        return $written;
    }

    /** Each value of `fields`, never `fields` itself: an item's data and the metadata aren't forms. */
    private static function fields(\stdClass $fields): \stdClass
    {
        $written = new \stdClass();
        foreach (get_object_vars($fields) as $name => $value) {
            $written->{$name} = self::value($value);
        }

        return $written;
    }

    private static function value(mixed $value): mixed
    {
        $text = ExactNumber::textOf($value);
        if ($text !== null) {
            return (object) [self::EXACT_NUMBER => $text];
        } elseif (is_array($value)) {
            return array_map(self::value(...), $value);
        } elseif ($value instanceof \stdClass && self::collides($value)) {
            $name = (string) array_key_first(get_object_vars($value));

            return (object) [self::ESCAPE . $name => self::value($value->{$name})];
        } elseif ($value instanceof \stdClass) {
            return self::fields($value);
        } else {
            return $value;
        }
    }

    /**
     * `value` as an extractor holds it, read back from what a writer wrote (a generated value the generation store
     * replays): each exact number as the number it is (`ExactNumber::parse`), which `written` writes back as it was,
     * and each escaped key with one `~` less. An `exactNumber` object whose text isn't canonical (`"n/a"`, `"007"`,
     * `"1E+20"`) holds no number: it is an ordinary object.
     */
    public static function decoded(mixed $value): mixed
    {
        if (is_array($value)) {
            return array_map(self::decoded(...), $value);
        } elseif (!$value instanceof \stdClass) {
            return $value;
        }
        $fields = get_object_vars($value);
        $text = count($fields) === 1 ? ($fields[self::EXACT_NUMBER] ?? null) : null;
        $number = is_string($text) ? ExactNumber::parse($text) : null;
        if ($number !== null) {
            return $number;
        }
        $escaped = self::collides($value) && str_starts_with((string) array_key_first($fields), self::ESCAPE);
        $decoded = new \stdClass();
        foreach ($fields as $name => $item) {
            $decoded->{$escaped ? substr((string) $name, strlen(self::ESCAPE)) : $name} = self::decoded($item);
        }

        return $decoded;
    }

    /** Whether `fields` is a one-key object whose key is `exactNumber` after any `~`. */
    private static function collides(\stdClass $fields): bool
    {
        $names = array_keys(get_object_vars($fields));

        return count($names) === 1 && ltrim((string) $names[0], self::ESCAPE) === self::EXACT_NUMBER;
    }
}
