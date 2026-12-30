<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

/**
 * Parameter constraints (`where`), kept by parameter: PHP keys an array by a number when the parameter's name is one, so
 * they are read back as text, in byte order of the parameter's name.
 */
final class Constraints
{
    private function __construct() {}

    /**
     * `wheres`' parameters and patterns, in byte order of the parameter.
     *
     * @param array<array-key, string> $wheres
     *
     * @return list<array{string, string}>
     */
    public static function sorted(array $wheres): array
    {
        $pairs = [];
        foreach ($wheres as $parameter => $pattern) {
            $pairs[] = [(string) $parameter, $pattern];
        }
        usort($pairs, static fn (array $a, array $b): int => strcmp($a[0], $b[0]));

        return $pairs;
    }

    /**
     * `wheres` as a JSON object, its parameters in byte order.
     *
     * @param array<array-key, string> $wheres
     */
    public static function object(array $wheres): \stdClass
    {
        $object = new \stdClass();
        foreach (self::sorted($wheres) as [$parameter, $pattern]) {
            $object->{$parameter} = $pattern;
        }

        return $object;
    }
}
