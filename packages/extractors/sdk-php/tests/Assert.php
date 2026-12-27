<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Extractor\Tests;

use GitHubNext\Projections\Extractor\Json;

/** The tests' assertions: each throws an `\AssertionError` saying what differs. */
final class Assert
{
    private function __construct() {}

    public static function same(mixed $expected, mixed $actual, string $what = ''): void
    {
        if ($expected !== $actual) {
            throw new \AssertionError(self::prefix($what) . 'expected ' . self::shown($expected) . ', got ' . self::shown($actual));
        }
    }

    /** That `actual` writes the JSON `expected` writes, whatever order its members are in. */
    public static function json(string $expected, mixed $actual, string $what = ''): void
    {
        $want = Json::decode($expected);
        $got = Json::tree($actual);
        if ($want != $got) {
            throw new \AssertionError(self::prefix($what) . "expected {$expected}, got " . Json::encode($actual));
        }
    }

    /**
     * That `run` throws a `type` whose message is `message` (or starts with it, when it ends with `…`).
     *
     * @param class-string<\Throwable> $type
     */
    public static function throws(string $type, string $message, callable $run): \Throwable
    {
        try {
            $run();
        } catch (\Throwable $error) {
            $prefix = str_ends_with($message, '…') ? substr($message, 0, -strlen('…')) : null;
            $matches = $prefix === null ? $error->getMessage() === $message : str_starts_with($error->getMessage(), $prefix);
            if (!$error instanceof $type || !$matches) {
                throw new \AssertionError('expected ' . $type . ' "' . $message . '", got ' . get_class($error) . ' "' . $error->getMessage() . '"');
            }

            return $error;
        }
        throw new \AssertionError("expected {$type} \"{$message}\", but nothing was thrown");
    }

    private static function prefix(string $what): string
    {
        return $what === '' ? '' : "{$what}: ";
    }

    private static function shown(mixed $value): string
    {
        try {
            return Json::encode($value);
        } catch (\JsonException) {
            return get_debug_type($value);
        }
    }
}
