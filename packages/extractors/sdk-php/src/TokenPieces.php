<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * The reference pre-tokenizer (packages/tokens/src/pieces.rs): it splits a text into the pieces a tokenizer would, each
 * with the terms it costs, `[table index, length]`, lengths in code points.
 *
 * @internal
 */
final class TokenPieces
{
    /** Each fixed table's index, as `TokenEstimator::FIXED_TABLES` orders them. */
    private const array TABLE = [
        'spaces' => 0, 'newlines' => 1, 'lower' => 2, 'capitalized' => 3, 'upper' => 4, 'common' => 5, 'prefix' => 6,
        'digits' => 7, 'punct' => 8, 'breaks' => 9, 'cjk' => 10, 'emoji' => 11,
    ];

    /** The classes a run of the same class is costed by its own table; any other run is costed as punctuation. */
    private const array RUN_TABLES = ['digit' => 'digits', 'cjk' => 'cjk', 'emoji' => 'emoji'];

    /** The classes a space joins besides letters. */
    private const array SPACE_JOINS = ['punct', 'cjk', 'emoji'];

    /** How many bits of a code point each UTF-8 continuation byte holds. */
    private const int CONTINUATION_BITS = 6;

    /** The bits of a UTF-8 continuation byte that hold the code point. */
    private const int CONTINUATION_MASK = 0x3F;

    /** Every bit of a byte: shifted right by a sequence's length plus one, the bits of its lead that hold the code point. */
    private const int BYTE_MASK = 0xFF;

    /** @var list<string> */
    private readonly array $characters;

    /** @var list<string|int> */
    private readonly array $classes;

    private readonly int $count;

    /** @var list<array{string, list<array{int, int}>}> */
    private array $pieces = [];

    private function __construct(private readonly TokenEstimator $table, string $text)
    {
        $characters = preg_split('//u', Text::wellFormed($text), -1, PREG_SPLIT_NO_EMPTY);
        $this->characters = $characters === false ? [] : $characters;
        $this->classes = array_map(static fn (string $c): string|int => $table->classify(self::codePoint($c)), $this->characters);
        $this->count = count($this->characters);
    }

    /**
     * The pieces `text` splits into with `table`'s classes: `[[text, [[table index, length], …]], …]`. Bytes that
     * aren't well-formed UTF-8 count as U+FFFD.
     *
     * @return list<array{string, list<array{int, int}>}>
     */
    public static function split(string $text, TokenEstimator $table): array
    {
        $splitter = new self($table, $text);
        $index = 0;
        while ($index < $splitter->count) {
            $index = $splitter->piece($index);
        }

        return $splitter->pieces;
    }

    private function piece(int $index): int
    {
        $c = $this->classes[$index];
        if (self::isWhitespace($c)) {
            return $this->whitespace($index);
        } elseif (self::isLetter($c)) {
            return $this->word($index, $index, false);
        } elseif ($c === 'punct' && $index + 1 < $this->count && self::isLetter($this->classes[$index + 1])) {
            return $this->word($index, $index + 1, true);
        } else {
            return $this->runPiece($index, $index);
        }
    }

    /** The end of the run from `start` of characters whose class `belongs`. */
    private function run(int $start, callable $belongs): int
    {
        $end = $start;
        while ($end < $this->count && $belongs($this->classes[$end])) {
            $end++;
        }

        return $end;
    }

    /** @param list<array{int, int}> $terms */
    private function emit(int $start, int $end, array $terms): void
    {
        $text = implode('', array_slice($this->characters, $start, $end - $start));
        $this->pieces[] = [$text, array_values(array_filter($terms, static fn (array $term): bool => $term[1] > 0))];
    }

    private function runPiece(int $origin, int $start): int
    {
        $c = $this->classes[$start];
        $end = $this->run($start, static fn (string|int $other): bool => $other === $c);
        $breaksEnd = $c === 'punct' ? $this->run($end, static fn (string|int $other): bool => $other === 'newline') : $end;
        $table = is_string($c) && isset(self::RUN_TABLES[$c]) ? self::RUN_TABLES[$c] : 'punct';
        $this->emit($origin, $breaksEnd, [[self::TABLE[$table], $end - $start], [self::TABLE['breaks'], $breaksEnd - $end]]);

        return $breaksEnd;
    }

    private function word(int $origin, int $start, bool $prefixed): int
    {
        $isLower = static fn (string|int $c): bool => $c === 'lower' || is_int($c);
        $uppersEnd = $this->run($start, static fn (string|int $c): bool => $c === 'upper');
        $end = $uppersEnd < $this->count && $isLower($this->classes[$uppersEnd]) ? $this->run($uppersEnd, $isLower) : $uppersEnd;
        $terms = $prefixed ? [[self::TABLE['prefix'], 1]] : [];
        $scripts = array_filter(array_slice($this->classes, $start, $end - $start), is_int(...));
        if ($this->table->isCommon(implode('', array_slice($this->characters, $start, $end - $start)))) {
            $terms[] = [self::TABLE['common'], 1];
        } elseif ($scripts !== []) {
            $terms[] = [count(self::TABLE) + max($scripts), $end - $start];
        } else {
            array_push($terms, ...self::wordTerms($uppersEnd - $start, $end - $uppersEnd));
        }
        $this->emit($origin, $end, $terms);

        return $end;
    }

    private function whitespace(int $start): int
    {
        $end = $this->run($start, self::isWhitespace(...));
        $breaks = array_keys(array_slice($this->classes, $start, $end - $start), 'newline', true);
        if ($breaks !== []) {
            $breaksEnd = $start + max($breaks) + 1;
            $this->emit($start, $breaksEnd, [[self::TABLE['newlines'], $breaksEnd - $start]]);

            return $breaksEnd;
        }
        $last = $end - 1;
        $following = $end < $this->count ? $this->classes[$end] : null;
        if ($following === null || !self::joins($this->classes[$last], $following)) {
            $this->emit($start, $end, [[self::TABLE['spaces'], $end - $start]]);

            return $end;
        }
        if ($last > $start) {
            $this->emit($start, $last, [[self::TABLE['spaces'], $last - $start]]);
        }
        if (self::isLetter($following)) {
            return $this->word($last, $end, $this->classes[$last] === 'blank');
        } else {
            return $this->runPiece($last, $end);
        }
    }

    /**
     * A word's ASCII letters by its shape: lowercase, uppercase, capitalized, or an uppercase run before a capitalized
     * word (`HTTPServer` costs as `HTTP` and `Server`).
     *
     * @return list<array{int, int}>
     */
    private static function wordTerms(int $uppers, int $lowers): array
    {
        if ($uppers === 0) {
            return [[self::TABLE['lower'], $lowers]];
        } elseif ($lowers === 0) {
            return [[self::TABLE['upper'], $uppers]];
        } elseif ($uppers === 1) {
            return [[self::TABLE['capitalized'], 1 + $lowers]];
        } else {
            return [[self::TABLE['upper'], $uppers - 1], [self::TABLE['capitalized'], 1 + $lowers]];
        }
    }

    /**
     * Whether a blank joins the piece after it, as o200k's pattern joins it: a space joins a word, punctuation, CJK or
     * emoji (digits take none), and any other blank, such as a tab, joins a word as its prefix.
     */
    private static function joins(string|int $blank, string|int $following): bool
    {
        if ($blank === 'space') {
            return self::isLetter($following) || in_array($following, self::SPACE_JOINS, true);
        } else {
            return $blank === 'blank' && self::isLetter($following);
        }
    }

    private static function isLetter(string|int $c): bool
    {
        return $c === 'upper' || $c === 'lower' || is_int($c);
    }

    private static function isWhitespace(string|int $c): bool
    {
        return $c === 'space' || $c === 'blank' || $c === 'newline';
    }

    /** The code point UTF-8 character `c` encodes. */
    private static function codePoint(string $c): int
    {
        $length = strlen($c);
        if ($length === 1) {
            return ord($c);
        }
        $code = ord($c[0]) & (self::BYTE_MASK >> ($length + 1));
        for ($i = 1; $i < $length; $i++) {
            $code = ($code << self::CONTINUATION_BITS) | (ord($c[$i]) & self::CONTINUATION_MASK);
        }

        return $code;
    }
}
