<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi;

/**
 * What a package's `composer.json` says about its sources: the directories and files its `autoload` names. The Rust
 * crate `projections-extractor-php-api` keeps the same rules for `projections explore`, and a test runs both over the
 * same layouts.
 */
final class Composer
{
    /** The package's manifest, whose `autoload` names the package's sources. */
    public const string COMPOSER_JSON = 'composer.json';

    /** The extension of the PHP sources read from an autoloaded directory. */
    public const string PHP_EXTENSION = '.php';

    /** Directories under a source root that hold no shipped code: installed dependencies and test suites. */
    public const array IGNORED_DIRECTORIES = ['vendor', 'tests', 'Tests', 'test', 'node_modules'];

    private function __construct() {}

    /**
     * The manifest `text` holds, a JSON object, a leading byte order mark left out.
     *
     * @throws JsonSyntaxException it isn't JSON
     * @throws \UnexpectedValueException it isn't an object
     */
    public static function manifest(string $text): \stdClass
    {
        $value = JsonReader::read(str_starts_with($text, "\u{FEFF}") ? substr($text, strlen("\u{FEFF}")) : $text);
        if (!$value instanceof \stdClass) {
            throw new \UnexpectedValueException('not a JSON object');
        }

        return $value;
    }

    /**
     * The paths a mapping's value names: one path, or a list of them (`"Acme\\": ["src/", "lib/"]`).
     *
     * @return list<string>
     */
    private static function paths(mixed $value): array
    {
        if (is_string($value)) {
            return [$value];
        } elseif (is_array($value)) {
            return array_values(array_filter($value, 'is_string'));
        }

        return [];
    }

    /** The field `name` of `value`, when it is an object that has one. */
    private static function field(mixed $value, string $name): mixed
    {
        return $value instanceof \stdClass && property_exists($value, $name) ? $value->{$name} : null;
    }

    /**
     * What `manifest`'s `section` (`autoload` or `autoload-dev`) names, each path relative to the package's directory:
     * the directories PSR-4 and PSR-0 map namespaces to and `classmap` scans (sorted, without repeats), the files
     * `files` includes, and `exclude-from-classmap`'s patterns.
     *
     * @return array{directories: list<string>, files: list<string>, excluded: list<string>}
     */
    public static function autoload(\stdClass $manifest, string $section): array
    {
        $section = self::field($manifest, $section);
        $directories = [];
        foreach (['psr-4', 'psr-0'] as $standard) {
            $mapping = self::field($section, $standard);
            if ($mapping instanceof \stdClass) {
                foreach (get_object_vars($mapping) as $value) {
                    array_push($directories, ...self::paths($value));
                }
            }
        }
        array_push($directories, ...self::paths(self::field($section, 'classmap')));
        $directories = array_map(self::normalize(...), $directories);
        sort($directories, SORT_STRING);

        return [
            'directories' => array_values(array_unique($directories, SORT_STRING)),
            'files' => array_map(self::normalize(...), self::paths(self::field($section, 'files'))),
            'excluded' => self::paths(self::field($section, 'exclude-from-classmap')),
        ];
    }

    /**
     * A path as Composer writes it (`./src/`, `src`, `""`), as this library compares them: without `./` or a trailing
     * slash, empty for the package's own directory.
     */
    private static function normalize(string $path): string
    {
        $path = Unicode::stripAllEnd(Unicode::stripAll($path, './'), '/');

        return $path === '.' ? '' : $path;
    }

    /** `relative` inside `directory`, both relative to the project; empty means the project itself. */
    public static function join(string $directory, string $relative): string
    {
        if ($directory === '') {
            return $relative;
        }

        return $relative === '' ? $directory : "{$directory}/{$relative}";
    }

    /** Whether `path` is `directory` or inside it; every path is inside the empty directory. */
    public static function inside(string $path, string $directory): bool
    {
        return $directory === '' || $path === $directory || str_starts_with($path, "{$directory}/");
    }

    /**
     * The part of `file` below the source root `root`, when it is `root` or inside it. A classmap root may have `*`
     * wildcards (`src/addons/*\/lib`), each matching one directory's name, as Composer's `glob` matches them.
     */
    private static function below(string $file, string $root): ?string
    {
        if (!str_contains($root, '*')) {
            if (!self::inside($file, $root)) {
                return null;
            }
            return ltrim(str_starts_with($file, $root) ? substr($file, strlen($root)) : $file, '/');
        }
        $segments = explode('/', $file);
        foreach (explode('/', $root) as $index => $pattern) {
            if (!isset($segments[$index]) || !self::wildcard($pattern, $segments[$index])) {
                return null;
            }
        }

        return implode('/', array_slice($segments, count(explode('/', $root))));
    }

    /** Whether the path segment `text` matches `pattern`, whose `*`s match any run of characters. */
    public static function wildcard(string $pattern, string $text): bool
    {
        $parts = explode('*', $pattern);
        $first = array_shift($parts);
        if (!str_starts_with($text, $first)) {
            return false;
        }
        $rest = substr($text, strlen($first));
        if ($parts === []) {
            return $rest === '';
        }
        $last = array_pop($parts);
        foreach ($parts as $part) {
            $at = strpos($rest, $part);
            if ($at === false) {
                return false;
            }
            $rest = substr($rest, $at + strlen($part));
        }

        return strlen($rest) >= strlen($last) && str_ends_with($rest, $last);
    }

    /** Whether a path below a source root lies in a directory that ships no code: dependencies or a test suite. */
    private static function ignored(string $below): bool
    {
        $segments = explode('/', $below);
        array_pop($segments);
        foreach ($segments as $segment) {
            if (in_array($segment, self::IGNORED_DIRECTORIES, true) || str_starts_with($segment, '.')) {
                return true;
            }
        }

        return false;
    }

    /**
     * A glob as the extractor SDKs' scopes write one (`*` within a segment, `**` across them, `?` one character) as a
     * regular expression.
     */
    private static function glob(string $pattern): string
    {
        $source = '';
        $length = strlen($pattern);
        for ($at = 0; $at < $length; $at++) {
            $c = $pattern[$at];
            if ($c === '*' && ($pattern[$at + 1] ?? null) === '*') {
                $at++;
                if (($pattern[$at + 1] ?? null) === '/') {
                    $at++;
                    $source .= '(?:.*/)?';
                } else {
                    $source .= '.*';
                }
            } elseif ($c === '*') {
                $source .= '[^/]*';
            } elseif ($c === '?') {
                $source .= '[^/]';
            } else {
                $source .= preg_quote($c, '~');
            }
        }

        return "~^{$source}\\z~u";
    }

    /**
     * The PHP files a package at `directory` ships, from its `autoload`: every `.php` file under a PSR-4, PSR-0 or
     * classmap path, and each file `files` names, in path order. A file under a directory that ships no code
     * (`IGNORED_DIRECTORIES`, or a hidden one), under an `autoload-dev` path or matching `exclude-from-classmap` isn't one.
     *
     * @param list<string> $files the project's files
     *
     * @return list<string>
     */
    public static function sources(\stdClass $manifest, string $directory, array $files): array
    {
        $shipped = self::autoload($manifest, 'autoload');
        $development = self::autoload($manifest, 'autoload-dev');
        // Each pattern names a file or a directory, with `*` and `**` wildcards: it excludes what it matches and
        // everything inside it, never a sibling that only shares its prefix (`src/Fixtures` leaves `src/FixturesKit.php`).
        $excluded = [];
        foreach ($shipped['excluded'] as $pattern) {
            // A pattern is anchored at the package's directory, and may say so with a leading `/`.
            $pattern = self::join($directory, self::normalize(ltrim($pattern, '/')));
            array_push($excluded, self::glob($pattern), self::glob("{$pattern}/**"));
        }
        $developed = [];
        foreach ([...$development['directories'], ...$development['files']] as $path) {
            if ($path !== '') {
                $developed[] = self::join($directory, $path);
            }
        }
        $found = [];
        foreach ($shipped['directories'] as $root) {
            $root = self::join($directory, $root);
            foreach ($files as $file) {
                if (!str_ends_with($file, self::PHP_EXTENSION)) {
                    continue;
                }
                $below = self::below($file, $root);
                if ($below === null || self::ignored($below) || self::anyInside($file, $developed) || self::anyMatch($file, $excluded)) {
                    continue;
                }
                $found[] = $file;
            }
        }
        $listed = array_fill_keys($files, true);
        foreach ($shipped['files'] as $file) {
            $path = self::join($directory, $file);
            if (isset($listed[$path])) {
                $found[] = $path;
            }
        }
        sort($found, SORT_STRING);

        return array_values(array_unique($found, SORT_STRING));
    }

    /** @param list<string> $directories */
    private static function anyInside(string $file, array $directories): bool
    {
        foreach ($directories as $directory) {
            if (self::inside($file, $directory)) {
                return true;
            }
        }

        return false;
    }

    /** @param list<string> $patterns */
    private static function anyMatch(string $file, array $patterns): bool
    {
        foreach ($patterns as $pattern) {
            if (preg_match($pattern, $file) === 1) {
                return true;
            }
        }

        return false;
    }

    /**
     * The directories a library's `autoload` reads, relative to the project, leaving out one inside another: what a
     * nested package inside one of them is already part of.
     *
     * @return list<string>
     */
    public static function sourceRoots(\stdClass $manifest, string $directory): array
    {
        $roots = array_map(static fn (string $root): string => self::join($directory, $root), self::autoload($manifest, 'autoload')['directories']);
        $kept = [];
        foreach ($roots as $root) {
            $nested = false;
            foreach ($roots as $outer) {
                if ($outer !== $root && self::inside($root, $outer)) {
                    $nested = true;
                    break;
                }
            }
            if (!$nested) {
                $kept[] = $root;
            }
        }

        return $kept;
    }
}
