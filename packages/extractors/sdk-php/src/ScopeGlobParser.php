<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * A scope glob's tokens, as the runner's matcher (the `globset` crate) parses it: each a list of a kind and its parts,
 * for `ScopeGlob` to match with.
 *
 * @internal
 */
final class ScopeGlobParser
{
    /**
     * The deepest that alternatives which write something may nest: the runner's matcher writes each as two nested
     * levels of a regular expression, whose parser takes 250 at most, so it compiles none nested 125 deep.
     */
    private const MAX_ALTERNATES_DEPTH = 124;

    /** The glob's tokens as globset parses them, each a list of a kind and its parts. */
    private array $branches = [[]];

    /** Where each open `{`'s alternatives start among the branches. */
    private array $alternates = [];

    /**
     * Each open group of alternatives: the deepest group that writes something closed inside it, and whether anything
     * does.
     *
     * @var list<array{int, bool}>
     */
    private array $groups = [];

    /** The glob's characters, and where the parser is in them. */
    private array $characters;

    private int $index = 0;

    private ?string $previous = null;

    private ?string $current = null;

    private function __construct(string $glob)
    {
        $this->characters = preg_split('//u', $glob, -1, PREG_SPLIT_NO_EMPTY) ?: str_split($glob);
    }

    /** `glob`'s tokens, or null when the runner's matcher doesn't compile it. */
    public static function parse(string $glob): ?array
    {
        return (new self($glob))->tokens();
    }

    private function bump(): ?string
    {
        $this->previous = $this->current;
        $this->current = $this->characters[$this->index] ?? null;
        $this->index++;

        return $this->current;
    }

    private function peek(): ?string
    {
        return $this->characters[$this->index] ?? null;
    }

    private function push(array $token): void
    {
        $this->branches[count($this->branches) - 1][] = $token;
    }

    private function pair(): void
    {
        $this->push(['zero-or-more']);
        $this->push(['zero-or-more']);
    }

    private function star(): void
    {
        $before = $this->previous;
        if ($this->peek() !== '*') {
            $this->push(['zero-or-more']);
            return;
        }
        $this->bump();
        $last = count($this->branches) - 1;
        if ($this->branches[$last] === []) {
            if ($this->peek() !== null && $this->peek() !== '/') {
                $this->pair();
            } else {
                $this->push(['recursive-prefix']);
                $this->bump();
            }
            return;
        }
        if ($before !== '/' && (count($this->branches) <= 1 || !in_array($before, [',', '{'], true))) {
            $this->pair();
            return;
        }
        $following = $this->peek();
        if ($following === null) {
            $this->bump();
            $suffix = true;
        } elseif (in_array($following, [',', '}'], true) && count($this->branches) >= 2) {
            $suffix = true;
        } elseif ($following === '/') {
            $this->bump();
            $suffix = false;
        } else {
            $this->pair();
            return;
        }
        $popped = array_pop($this->branches[$last]);
        if (in_array($popped[0], ['recursive-prefix', 'recursive-suffix'], true)) {
            $this->push($popped);
        } else {
            $this->push([$suffix ? 'recursive-suffix' : 'recursive-zero-or-more']);
        }
    }

    /** A character class's ranges, or false when the runner's matcher doesn't compile it. */
    private function characterClass(): bool
    {
        $ranges = [];
        $negated = false;
        if (in_array($this->peek(), ['!', '^'], true)) {
            $this->bump();
            $negated = true;
        }
        $first = true;
        $inRange = false;
        while (true) {
            $character = $this->bump();
            if ($character === null) {
                return false;
            }
            if ($character === ']') {
                if (!$first) {
                    break;
                }
                $ranges[] = [$character, $character];
            } elseif ($character === '-') {
                if ($first) {
                    $ranges[] = ['-', '-'];
                } elseif ($inRange) {
                    if (!self::extend($ranges[count($ranges) - 1], '-')) {
                        return false;
                    }
                    $inRange = false;
                } else {
                    $inRange = true;
                }
            } else {
                if ($inRange) {
                    if (!self::extend($ranges[count($ranges) - 1], $character)) {
                        return false;
                    }
                } else {
                    $ranges[] = [$character, $character];
                }
                $inRange = false;
            }
            $first = false;
        }
        if ($inRange) {
            $ranges[] = ['-', '-'];
        }
        $this->push(['class', $negated, $ranges]);

        return true;
    }

    /** `span` ending at `end`, unless that comes before its start. */
    private static function extend(array &$span, string $end): bool
    {
        $span[1] = $end;

        return self::codePoint($end) >= self::codePoint($span[0]);
    }

    /** The code point `character`, one UTF-8 character, is; its first byte when it isn't UTF-8. */
    private static function codePoint(string $character): int
    {
        $first = ord($character[0]);
        $length = strlen($character);
        if ($length === 1 || $first < 0xC0) {
            return $first;
        }
        $point = $first & (0xFF >> ($length + 1));
        for ($at = 1; $at < $length; $at++) {
            $point = ($point << 6) | (ord($character[$at]) & 0x3F);
        }

        return $point;
    }

    /**
     * Closes the innermost group, false when the runner's matcher doesn't compile the glob: one whose branches write
     * something nests a level deeper than its deepest, and none may nest past MAX_ALTERNATES_DEPTH.
     */
    private function closeGroup(): bool
    {
        [$inner, $writes] = array_pop($this->groups);
        if (!$writes) {
            return true;
        }
        if ($inner >= self::MAX_ALTERNATES_DEPTH) {
            return false;
        }
        $last = array_key_last($this->groups);
        if ($last !== null) {
            $this->groups[$last] = [max($this->groups[$last][0], $inner + 1), true];
        }

        return true;
    }

    /** The glob's tokens, or null when the runner's matcher doesn't compile it. */
    private function tokens(): ?array
    {
        $character = $this->bump();
        while ($character !== null) {
            $last = array_key_last($this->groups);
            if ($last !== null && !in_array($character, ['{', '}', ','], true)) {
                $this->groups[$last][1] = true;
            }
            if ($character === '?') {
                $this->push(['any']);
            } elseif ($character === '*') {
                $this->star();
            } elseif ($character === '[') {
                if (!$this->characterClass()) {
                    return null;
                }
            } elseif ($character === '{') {
                $this->alternates[] = count($this->branches);
                $this->branches[] = [];
                $this->groups[] = [0, false];
            } elseif ($character === '}') {
                if ($this->alternates === [] || !$this->closeGroup()) {
                    return null;
                }
                $start = array_pop($this->alternates);
                $branches = array_slice($this->branches, $start);
                array_splice($this->branches, $start);
                $this->push(['alternates', $branches]);
            } elseif ($character === ',' && $this->alternates !== []) {
                $this->branches[] = [];
            } elseif ($character === '\\') {
                $escaped = $this->bump();
                if ($escaped === null) {
                    return null;
                }
                $this->push(['literal', $escaped]);
            } else {
                $this->push(['literal', $character]);
            }
            $character = $this->bump();
        }

        return count($this->branches) > 1 ? null : $this->branches[0];
    }
}
