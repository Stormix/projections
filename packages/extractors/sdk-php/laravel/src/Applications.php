<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel;

/**
 * Laravel applications in a repository: each directory whose `composer.json` requires `laravel/framework` and that
 * holds what an application has (`artisan`, `routes/*.php` or `database/migrations/*.php`). The Laravel framework's own
 * repository and its packages require `illuminate/*` components instead, so they aren't applications.
 */
final class Applications
{
    /** The package an application requires. */
    public const string FRAMEWORK = 'laravel/framework';

    /** Directories whose applications describe other systems: dependencies, tests' and packages' fixtures, build output. */
    public const array IGNORED = ['vendor', 'node_modules', 'tests', 'test', 'fixtures', 'examples', 'stubs', 'storage', 'tmp'];

    /**
     * How deeply `composer.json` may nest before it isn't read, as Rust's `serde_json` reads it: 127 arrays and objects
     * within each other, which `json_decode` counts one more than.
     */
    private const int MAX_DEPTH = 128;

    private function __construct() {}

    /** Whether `path` lies in an ignored directory. */
    public static function ignored(string $path): bool
    {
        $segments = explode('/', $path);
        array_pop($segments);

        return array_intersect($segments, self::IGNORED) !== [];
    }

    /** Whether a `composer.json`'s `require` names `laravel/framework`. */
    public static function requiresFramework(string $manifest): bool
    {
        $read = json_decode($manifest, true, self::MAX_DEPTH);
        if (!is_array($read) || self::infinite($read)) {
            return false;
        }
        $require = $read['require'] ?? null;

        return is_array($require) && array_key_exists(self::FRAMEWORK, $require);
    }

    /**
     * The roots (`''` or a directory ending in `/`) of the Laravel applications among `files`, outside ignored
     * directories, sorted; `read` reads a repository-relative file, or gives null when it can't.
     *
     * @param list<string> $files
     * @param callable(string): ?string $read
     *
     * @return list<string>
     */
    public static function find(array $files, callable $read): array
    {
        $roots = [];
        foreach ($files as $file) {
            $root = self::ignored($file) ? null : self::applicationFile($file);
            if ($root !== null) {
                $roots[$root] = true;
            }
        }
        $roots = array_map('strval', array_keys($roots));
        sort($roots, SORT_STRING);
        $listed = array_fill_keys($files, true);

        return array_values(array_filter($roots, static function (string $root) use ($listed, $read): bool {
            $manifest = "{$root}composer.json";
            if (!isset($listed[$manifest])) {
                return false;
            }
            $text = $read($manifest);

            return $text !== null && self::requiresFramework($text);
        }));
    }

    /**
     * The directory of an application file, `''` or ending in `/`, if `path` is one: `artisan`, a route file or a
     * migration directly in `database/migrations`.
     */
    private static function applicationFile(string $path): ?string
    {
        $parts = explode('/', $path);
        $count = count($parts);
        $last = $parts[$count - 1];
        $root = static fn (int $segments): string => implode('', array_map(static fn (string $part): string => "{$part}/", array_slice($parts, 0, $count - $segments)));
        if ($last === 'artisan') {
            return $root(1);
        } elseif ($count >= 2 && $parts[$count - 2] === 'routes' && str_ends_with($last, '.php')) {
            return $root(2);
        } elseif ($count >= 3 && $parts[$count - 3] === 'database' && $parts[$count - 2] === 'migrations' && str_ends_with($last, '.php')) {
            return $root(3);
        }

        return null;
    }

    /** Whether a number in `value` is too large for a double, which `serde_json` refuses and PHP reads as infinite. */
    private static function infinite(mixed $value): bool
    {
        if (is_float($value)) {
            return is_infinite($value);
        } elseif (is_array($value)) {
            foreach ($value as $item) {
                if (self::infinite($item)) {
                    return true;
                }
            }
        }

        return false;
    }
}
