<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

use GitHubNext\Projections\Extractor\Diagnostic;
use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Laravel\Applications;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\Parser;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Php\SyntaxException;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * The revision's files the files stage reads: each application's directory, migrations and schema dump, read as
 * text.
 *
 * @internal
 */
final class Files
{
    /** The most a migration, dump or config file may hold: 32 MiB, as Rust's `read_source` reads. */
    private const int MAX_BYTES = 32 * 1024 * 1024;

    private function __construct() {}

    /**
     * The roots (`''` or a directory ending in `/`) of the applications: `application`'s, or each whose composer.json
     * requires laravel/framework.
     *
     * @param list<string> $files
     *
     * @return list<string>
     */
    public static function roots(Request $request, array $files, ?string $application): array
    {
        if ($application === null) {
            return Applications::find($files, static fn (string $path): ?string => self::text($request, $path));
        }
        $root = self::directory($application);

        return [$root === '' || $root === '.' ? '' : "{$root}/"];
    }

    /** A directory an input names, without the `/`s around it or the `./`s before it. */
    public static function directory(string $path): string
    {
        $path = trim($path, '/');
        while (str_starts_with($path, './')) {
            $path = substr($path, 2);
        }

        return $path;
    }

    /** A migration's name: its file's name without `.php`, as the `migrations` table records it. */
    public static function migrationName(string $path): string
    {
        $slash = strrpos($path, '/');
        $file = $slash === false ? $path : substr($path, $slash + 1);

        return str_ends_with($file, '.php') ? substr($file, 0, -strlen('.php')) : $file;
    }

    /**
     * Whether `path` is a migration Laravel runs from `directory` (`database/migrations/`, ending in `/`): a `*_*.php`
     * directly in it.
     */
    public static function inDirectory(string $path, string $directory): bool
    {
        if (!str_starts_with($path, $directory)) {
            return false;
        }
        $file = substr($path, strlen($directory));

        return !str_contains($file, '/') && str_ends_with($file, '.php') && str_contains($file, '_');
    }

    /**
     * The connection `config/database.php` makes the default when the environment doesn't set one: the fallback of its
     * `'default' => env('DB_CONNECTION', 'mysql')`, or a literal default.
     */
    public static function defaultConnection(string $config): ?string
    {
        try {
            $statements = Parser::parse($config, 'config/database.php');
        } catch (SyntaxException) {
            return null;
        }
        $returned = null;
        foreach ($statements as $statement) {
            if ($statement->kind === StmtKind::Return && $statement->expr !== null) {
                $returned = $statement->expr;
                break;
            }
        }
        if ($returned?->kind !== ExprKind::Array) {
            return null;
        }
        $value = null;
        foreach ($returned->items as $item) {
            if ($item->key?->kind === ExprKind::String && $item->key->value === 'default') {
                $value = $item->value;
                break;
            }
        }
        $literal = $value?->kind === ExprKind::Call ? ($value->args[1]->value ?? null) : $value;

        return $literal?->kind === ExprKind::String && !$literal->interpolated ? $literal->value : null;
    }

    /**
     * The schema dump an application at `root` starts from: its only `database/schema/*-schema.sql`, or, when it has
     * several, the default connection's.
     *
     * @param list<string> $files
     *
     * @throws ExtractorFailedException it has several, and none is the default connection's
     */
    public static function dump(Request $request, array $files, string $root): ?string
    {
        $directory = "{$root}database/schema/";
        $dumps = array_values(array_filter($files, static function (string $file) use ($directory): bool {
            $name = str_starts_with($file, $directory) ? substr($file, strlen($directory)) : null;

            return $name !== null && !str_contains($name, '/') && str_ends_with($name, '-schema.sql');
        }));
        if (count($dumps) < 2) {
            return $dumps[0] ?? null;
        }
        $config = "{$root}config/database.php";
        $connection = null;
        if (in_array($config, $files, true)) {
            $summary = "An application's config/database.php can't be read: save it as UTF-8, at most 32 MiB, or select a schema dump with inputs.dump";
            $connection = self::defaultConnection(self::read($request, $config, $summary));
        }
        $chosen = $connection === null ? null : "{$directory}{$connection}-schema.sql";
        if ($chosen !== null && in_array($chosen, $dumps, true)) {
            return $chosen;
        }
        throw Extractor::fail(
            "An application's database/schema holds dumps of several connections: select one with inputs.dump",
            'The dumps are ' . implode(', ', $dumps),
        );
    }

    /**
     * The UTF-8 source at `path`, failing with `summary` when it can't be read as one, as Rust's `read_source` says why.
     *
     * @throws ExtractorFailedException it can't be read
     */
    public static function read(Request $request, string $path, string $summary): string
    {
        $text = self::source($request, $path, $why);
        if ($text === null) {
            throw Extractor::fail($summary, new Diagnostic((string) $why, $path));
        }

        return $text;
    }

    /** The UTF-8 source at `path`, or null when it can't be read as one. */
    public static function text(Request $request, string $path): ?string
    {
        return self::source($request, $path, $why);
    }

    /** The UTF-8 source at `path`; null when it can't be read as one, saying `why` as Rust's `read_source` does. */
    private static function source(Request $request, string $path, ?string &$why): ?string
    {
        try {
            $bytes = $request->readBytes($path, self::MAX_BYTES);
        } catch (\Throwable $error) {
            $why = self::readFailure($request, $path, $error);

            return null;
        }
        $invalid = Unicode::utf8Error($bytes);
        if ($invalid !== null) {
            $why = "Cannot read UTF-8 extractor input {$path}: {$invalid}";

            return null;
        }

        return $bytes;
    }

    /** Why `path` can't be read: a directory isn't a regular file, as Rust says; otherwise what `error` says. */
    private static function readFailure(Request $request, string $path, \Throwable $error): string
    {
        try {
            $normalized = $request->repositoryPath($path);
        } catch (\Throwable) {
            return $error->getMessage();
        }
        $prefix = $request->project() === '' ? '' : $request->project() . '/';
        foreach ($request->files() as $file) {
            if (str_starts_with($prefix . $file, "{$normalized}/")) {
                return 'Not a regular file: ' . rtrim($request->repositoryRoot(), '/\\') . DIRECTORY_SEPARATOR . str_replace('/', DIRECTORY_SEPARATOR, $normalized);
            }
        }

        return $error->getMessage();
    }
}
