<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel;

use GitHubNext\Projections\Laravel\Php\Parser;

/**
 * Laravel's `Str` helpers the schema's and routes' names are made with: English plurals and singulars, as `Str::plural`
 * and `Str::singular` give them (Doctrine Inflector's rules, which agree with ActiveSupport's for the words tables and
 * resources are named with), snake case, and the table and foreign key an Eloquent model has by default.
 *
 * The plural and singular rules are ActiveSupport's (`activesupport/lib/active_support/inflections.rb`), used under its
 * license:
 *
 * Copyright (c) 2005-2022 David Heinemeier Hansson
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
 * documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to
 * permit persons to whom the Software is furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
 * Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
 * WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
 * COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
 * OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
 */
final class Str
{
    /** The plural rules, oldest first: each pattern, matched without case, and its replacement. */
    private const array PLURALS = [
        ['$', 's'],
        ['s$', 's'],
        ['^(ax|test)is$', '${1}es'],
        ['(octop|vir)us$', '${1}i'],
        ['(octop|vir)i$', '${1}i'],
        ['(alias|status)$', '${1}es'],
        ['(bu)s$', '${1}ses'],
        ['(buffal|tomat)o$', '${1}oes'],
        ['([ti])um$', '${1}a'],
        ['([ti])a$', '${1}a'],
        ['sis$', 'ses'],
        ['(?:([^f])fe|([lr])f)$', '${1}${2}ves'],
        ['(hive)$', '${1}s'],
        ['([^aeiouy]|qu)y$', '${1}ies'],
        ['(x|ch|ss|sh)$', '${1}es'],
        ['(matr|vert|ind)(?:ix|ex)$', '${1}ices'],
        ['^(m|l)ouse$', '${1}ice'],
        ['^(m|l)ice$', '${1}ice'],
        ['^(ox)$', '${1}en'],
        ['^(oxen)$', '${1}'],
        ['(quiz)$', '${1}zes'],
    ];

    /** The singular rules, oldest first: each pattern, matched without case, and its replacement. */
    private const array SINGULARS = [
        ['s$', ''],
        ['(ss)$', '${1}'],
        ['(n)ews$', '${1}ews'],
        ['([ti])a$', '${1}um'],
        ['((a)naly|(b)a|(d)iagno|(p)arenthe|(p)rogno|(s)ynop|(t)he)(sis|ses)$', '${1}sis'],
        ['(^analy)(sis|ses)$', '${1}sis'],
        ['([^f])ves$', '${1}fe'],
        ['(hive)s$', '${1}'],
        ['(tive)s$', '${1}'],
        ['([lr])ves$', '${1}f'],
        ['([^aeiouy]|qu)ies$', '${1}y'],
        ['(s)eries$', '${1}eries'],
        ['(m)ovies$', '${1}ovie'],
        ['(x|ch|ss|sh)es$', '${1}'],
        ['^(m|l)ice$', '${1}ouse'],
        ['(bus)(es)?$', '${1}'],
        ['(o)es$', '${1}'],
        ['(shoe)s$', '${1}'],
        ['(cris|test)(is|es)$', '${1}is'],
        ['^(a)x[ie]s$', '${1}xis'],
        ['(octop|vir)(us|i)$', '${1}us'],
        ['(alias|status)(es)?$', '${1}'],
        ['^(ox)en', '${1}'],
        ['(vert|ind)ices$', '${1}ex'],
        ['(matr)ices$', '${1}ix'],
        ['(quiz)zes$', '${1}'],
        ['(database)s$', '${1}'],
    ];

    /** Words whose plural is irregular: each singular and its plural. */
    private const array IRREGULARS = [
        ['person', 'people'],
        ['man', 'men'],
        ['child', 'children'],
        ['sex', 'sexes'],
        ['move', 'moves'],
        ['zombie', 'zombies'],
    ];

    /** Words that are their own plural. */
    private const array UNCOUNTABLES = ['equipment', 'information', 'rice', 'money', 'species', 'series', 'fish', 'sheep', 'jeans', 'police'];

    /** @var list<array{string, string}>|null The plural rules, newest last, as PCRE patterns and their replacements. */
    private static ?array $plurals = null;

    /** @var list<array{string, string}>|null The singular rules, newest last, as PCRE patterns and their replacements. */
    private static ?array $singulars = null;

    private function __construct() {}

    /** `Str::plural($word)`: `user` is `users`, `category` `categories`. */
    public static function plural(string $word): string
    {
        return self::inflected($word, self::$plurals ??= self::rules(self::PLURALS, true));
    }

    /** `Str::singular($word)`: `photos` is `photo`, `people` `person`, `categories` `category`. */
    public static function singular(string $word): string
    {
        return self::inflected($word, self::$singulars ??= self::rules(self::SINGULARS, false));
    }

    /** `Str::snake($value)`: `BlogPost` is `blog_post`; a capital after any character starts a word. */
    public static function snake(string $value): string
    {
        $chars = array_values(array_filter(Unicode::chars($value), static fn (string $c): bool => !Unicode::isWhitespace($c)));
        $snake = '';
        foreach ($chars as $index => $c) {
            $snake .= Unicode::lowerChar($c);
            if (isset($chars[$index + 1]) && Unicode::isUppercase($chars[$index + 1])) {
                $snake .= '_';
            }
        }

        return $snake;
    }

    /**
     * The table an Eloquent model's class uses by default (`Model::getTable()`): its short name's last word pluralized,
     * in snake case, so `App\Models\BlogPost` is `blog_posts`.
     */
    public static function modelTable(string $class): string
    {
        $short = Parser::lastSegment($class);
        $start = 0;
        $at = 0;
        foreach (Unicode::chars($short) as $c) {
            if (Unicode::isUppercase($c)) {
                $start = $at;
            }
            $at += strlen($c);
        }

        return self::snake(substr($short, 0, $start) . self::plural(substr($short, $start)));
    }

    /**
     * The foreign key column an Eloquent model is referenced by (`Model::getForeignKey()`): `App\Models\BlogPost` is
     * `blog_post_id`.
     */
    public static function modelForeignKey(string $class): string
    {
        return self::snake(Parser::lastSegment($class)) . '_id';
    }

    /** Whether `word` ends with an uncountable word, which starts it or follows a character that isn't a word's. */
    private static function uncountable(string $word): bool
    {
        $lower = Unicode::lower($word);
        foreach (self::UNCOUNTABLES as $candidate) {
            if (!str_ends_with($lower, $candidate)) {
                continue;
            }
            $before = Unicode::chars(substr($lower, 0, strlen($lower) - strlen($candidate)));
            $last = $before === [] ? null : $before[array_key_last($before)];
            if ($last === null || !($last === '_' || Unicode::isAlphanumeric($last))) {
                return true;
            }
        }

        return false;
    }

    /**
     * `word` inflected by the first of `rules`, newest first, that matches it; an uncountable word is itself.
     *
     * @param list<array{string, string}> $rules
     */
    private static function inflected(string $word, array $rules): string
    {
        if ($word === '' || self::uncountable($word)) {
            return $word;
        }
        foreach (array_reverse($rules) as [$pattern, $replacement]) {
            if (preg_match($pattern, $word) === 1) {
                return (string) preg_replace($pattern, $replacement, $word, 1);
            }
        }

        return $word;
    }

    /**
     * The plural (`toPlural`) or singular rules, oldest first: the defaults, then each irregular word's, as
     * ActiveSupport's `irregular` adds them.
     *
     * @param list<array{string, string}> $defaults
     *
     * @return list<array{string, string}>
     */
    private static function rules(array $defaults, bool $toPlural): array
    {
        $rules = array_map(static fn (array $rule): array => [self::pattern($rule[0]), $rule[1]], $defaults);
        foreach (self::IRREGULARS as [$singular, $plural]) {
            [$s0, $sRest] = self::splitFirst($singular);
            [$p0, $pRest] = self::splitFirst($plural);
            if (strcasecmp($s0, $p0) === 0) {
                $rest = $toPlural ? $pRest : $sRest;
                $rules[] = [self::pattern('(' . preg_quote($s0, '/') . ')' . preg_quote($sRest, '/') . '$'), '${1}' . $rest];
                $rules[] = [self::pattern('(' . preg_quote($p0, '/') . ')' . preg_quote($pRest, '/') . '$'), '${1}' . $rest];
            } else {
                $whole = $toPlural ? $plural : $singular;
                $rules[] = [self::pattern(preg_quote($s0 . $sRest, '/') . '$'), $whole];
                $rules[] = [self::pattern(preg_quote($p0 . $pRest, '/') . '$'), $whole];
            }
        }

        return $rules;
    }

    /** A rule's pattern as PCRE matches it: without case, on characters, `$` the end of the word alone. */
    private static function pattern(string $rule): string
    {
        return "/{$rule}/iuD";
    }

    /**
     * A word's first character and the rest, as ActiveSupport's `irregular` splits them.
     *
     * @return array{string, string}
     */
    private static function splitFirst(string $word): array
    {
        $first = Unicode::charAt($word, 0);

        return [$first, substr($word, strlen($first))];
    }
}
