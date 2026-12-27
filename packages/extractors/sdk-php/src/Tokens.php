<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor;

/**
 * Token estimates: a port of the reference estimator (packages/tokens, Rust), which
 * packages/schemas/fixtures/token-estimates.json holds this port to. A version's weight table decides everything an
 * estimate depends on, and a version never changes, so an estimate pinned to one is the same in every release.
 */
final class Tokens
{
    /** Costs are thousandths of a token, and ranges per mille of the estimate. */
    private const int MILLI = 1000;

    private function __construct() {}

    /**
     * The token estimator versions this SDK ships, oldest first.
     *
     * @return list<string>
     */
    public static function estimators(): array
    {
        return TokenEstimator::versions();
    }

    /**
     * Estimates how many tokens a language model counts in `text`, with estimator version `estimator` and `family`, or
     * the version's default: the estimate, the range a real count is expected to fall in, and what made it. The version
     * is never implicit, so an estimate is the same in every release.
     *
     * @throws \InvalidArgumentException there is no such estimator version, or no such family in it
     */
    public static function estimate(string $text, string $estimator, ?string $family = null): TokenEstimate
    {
        $table = TokenEstimator::of($estimator);
        $name = $family ?? $table->default;
        $column = $table->families[$name] ?? null;
        if ($column === null) {
            $known = array_map('strval', array_keys($table->families));
            sort($known, SORT_STRING);
            throw new \InvalidArgumentException(
                'unknown token family ' . Words::quoted($name) . " in estimator {$estimator}; expected one of " . implode(', ', $known),
            );
        }
        $pieces = TokenPieces::split($text, $table);
        $empty = $text === '';
        $estimate = self::rounded($pieces, $column['costs'], $empty);
        if ($column['range'] !== null) {
            [$low, $high] = self::scaled($estimate, $column['range']);
        } else {
            $ends = array_map(
                static fn (string $span): array => self::scaled(
                    self::rounded($pieces, $table->families[$span]['costs'], $empty),
                    $table->families[$span]['range'],
                ),
                $column['spans'] ?? [],
            );
            $low = min(array_column($ends, 0));
            $high = max(array_column($ends, 1));
        }

        return new TokenEstimate($estimate, $low, $high, $estimator, $name);
    }

    /**
     * The pieces version `estimator`'s pre-tokenizer splits `text` into, each `[text, [[table, length], …]]`, as the
     * shared conformance cases write them.
     *
     * @internal
     *
     * @return list<array{string, list<array{string, int}>}>
     *
     * @throws \InvalidArgumentException there is no such estimator version
     */
    public static function pieces(string $text, string $estimator): array
    {
        $table = TokenEstimator::of($estimator);
        $names = $table->tableNames();

        return array_map(
            static fn (array $piece): array => [$piece[0], array_map(static fn (array $term): array => [$names[$term[0]], $term[1]], $piece[1])],
            TokenPieces::split($text, $table),
        );
    }

    /**
     * The tokens `pieces` cost with a family's `costs`, rounded, and at least one unless the text is empty.
     *
     * @param list<array{string, list<array{int, int}>}> $pieces
     * @param list<array{lengths: list<int>, beyond: int}> $costs
     */
    private static function rounded(array $pieces, array $costs, bool $empty): int
    {
        if ($empty) {
            return 0;
        }
        $milli = 0;
        foreach ($pieces as [, $terms]) {
            foreach ($terms as [$table, $length]) {
                $milli += self::cost($costs[$table], $length);
            }
        }

        return max(1, intdiv($milli + intdiv(self::MILLI, 2), self::MILLI));
    }

    /** @param array{lengths: list<int>, beyond: int} $costs */
    private static function cost(array $costs, int $length): int
    {
        $lengths = $costs['lengths'];
        if ($length === 0) {
            return 0;
        } elseif ($length <= count($lengths)) {
            return $lengths[$length - 1];
        } else {
            return $lengths[count($lengths) - 1] + $costs['beyond'] * ($length - count($lengths));
        }
    }

    /**
     * The range `estimate` scales to with per mille `bounds`: the low end rounded down, but at least one for a nonzero
     * estimate, and the high end rounded up.
     *
     * @param array{low: int, high: int} $bounds
     *
     * @return array{int, int}
     */
    private static function scaled(int $estimate, array $bounds): array
    {
        $low = max(intdiv($estimate * $bounds['low'], self::MILLI), min($estimate, 1));

        return [$low, intdiv($estimate * $bounds['high'] + self::MILLI - 1, self::MILLI)];
    }
}
