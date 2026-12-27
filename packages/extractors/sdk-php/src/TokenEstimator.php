<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A token estimator version's weight table, read the first time it is used. A character class is a fixed name
 * (`upper`, `lower`, `digit`, `space`, `newline`, `blank`, `punct`, `cjk` or `emoji`), or the index of a letter's script
 * in the table's `scripts`.
 *
 * @internal
 */
final class TokenEstimator
{
    /** The tables every version has, in order; each script's table follows them, in the order of `scripts`. */
    public const array FIXED_TABLES = [
        'spaces', 'newlines', 'lower', 'capitalized', 'upper', 'common', 'prefix', 'digits', 'punct', 'breaks', 'cjk', 'emoji',
    ];

    /** The classes a weight table's `classes` name that aren't scripts. */
    private const array NAMED_CLASSES = ['digit', 'blank', 'newline', 'punct', 'cjk', 'emoji'];

    /** The first code point that isn't ASCII. */
    private const int NON_ASCII = 0x80;

    /** @var array<string, self> */
    private static array $parsed = [];

    /**
     * @param list<string> $scripts
     * @param list<array{int, int, string|int}> $ranges
     * @param array<string, true> $common
     * @param array<string, array{range: ?array{low: int, high: int}, spans: ?list<string>, costs: list<array{lengths: list<int>, beyond: int}>}> $families
     */
    private function __construct(
        public readonly string $version,
        public readonly array $scripts,
        private readonly int $other,
        private readonly array $ranges,
        private readonly array $common,
        public readonly string $default,
        public readonly array $families,
    ) {}

    /**
     * The versions there are, oldest first.
     *
     * @return list<string>
     */
    public static function versions(): array
    {
        return array_map(static fn (array $entry): string => $entry[0], TokenWeights::TABLES);
    }

    /**
     * Version `version`'s weight table.
     *
     * @throws \InvalidArgumentException there is no such version
     */
    public static function of(string $version): self
    {
        if (isset(self::$parsed[$version])) {
            return self::$parsed[$version];
        }
        foreach (TokenWeights::TABLES as [$name, $json]) {
            if ($name === $version) {
                return self::$parsed[$version] = self::parse($version, $json);
            }
        }
        throw new \InvalidArgumentException(
            'unknown token estimator ' . Words::quoted($version) . '; expected one of ' . implode(', ', self::versions()),
        );
    }

    /**
     * The tables' names, by index: the fixed tables, then each script's.
     *
     * @return list<string>
     */
    public function tableNames(): array
    {
        return [...self::FIXED_TABLES, ...$this->scripts];
    }

    /** Whether `word` is one of the table's common words, which cost a token each. */
    public function isCommon(string $word): bool
    {
        return isset($this->common[$word]);
    }

    /** The class of code point `code`: ASCII by its rules, anything else by the range holding it, else `other`. */
    public function classify(int $code): string|int
    {
        if ($code < self::NON_ASCII) {
            return self::asciiClass(chr($code));
        }
        $low = 0;
        $high = count($this->ranges);
        while ($low < $high) {
            $middle = intdiv($low + $high, 2);
            if ($this->ranges[$middle][1] < $code) {
                $low = $middle + 1;
            } else {
                $high = $middle;
            }
        }
        if ($low < count($this->ranges) && $this->ranges[$low][0] <= $code) {
            return $this->ranges[$low][2];
        } else {
            return $this->other;
        }
    }

    private static function asciiClass(string $c): string
    {
        if ($c >= 'A' && $c <= 'Z') {
            return 'upper';
        } elseif ($c >= 'a' && $c <= 'z') {
            return 'lower';
        } elseif ($c >= '0' && $c <= '9') {
            return 'digit';
        } elseif ($c === ' ') {
            return 'space';
        } elseif ($c === "\n" || $c === "\r") {
            return 'newline';
        } elseif ($c === "\t" || $c === "\v" || $c === "\f") {
            return 'blank';
        } else {
            return 'punct';
        }
    }

    private static function parse(string $version, string $json): self
    {
        $table = json_decode($json, true, 512, JSON_THROW_ON_ERROR);
        $scripts = $table['scripts'];
        $names = [...self::FIXED_TABLES, ...$scripts];
        $families = [];
        foreach ($table['families'] as $name => $column) {
            $families[(string) $name] = [
                'range' => $column['range'] ?? null,
                'spans' => $column['spans'] ?? null,
                'costs' => array_map(static fn (string $t): array => $column['tables'][$t], $names),
            ];
        }
        $ranges = [];
        foreach ($table['classes'] as [$first, $last, $class]) {
            $index = in_array($class, self::NAMED_CLASSES, true) ? $class : array_search($class, $scripts, true);
            $ranges[] = [(int) hexdec($first), (int) hexdec($last), $index];
        }
        $common = [];
        foreach (explode(' ', $table['common']) as $word) {
            if ($word !== '') {
                $common[$word] = true;
            }
        }

        return new self(
            $version,
            $scripts,
            (int) array_search('other', $scripts, true),
            $ranges,
            $common,
            $table['default'],
            $families,
        );
    }
}
