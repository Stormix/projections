<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * The built-in's inputs, read once from the definition (`Options::read`) into what a composition is built from: the
 * only class that reads `inputs`, so no stage reads them while it runs. The files stage takes all three. The default
 * finds each application whose composer.json requires laravel/framework, with its own migrations and schema dump.
 */
final readonly class Options
{
    /**
     * @param ?string $application `inputs.application` as written: the directory of the one application read; null
     *     finds every one
     * @param list<string> $paths `inputs.paths` as written (a single string is a list of one): more directories of
     *     migrations, beside `database/migrations`
     * @param ?string $dump `inputs.dump` as written: the schema dump the application starts from; null finds it in
     *     `database/schema`
     */
    public function __construct(public ?string $application = null, public array $paths = [], public ?string $dump = null) {}

    /**
     * The built-in's inputs, read from `definition`, failing as the built-in does on an invalid one:
     * `inputs.application`, `inputs.paths`, then `inputs.dump`.
     *
     * @throws ExtractorFailedException an input is invalid
     */
    public static function read(object $definition): self
    {
        $inputs = $definition->inputs ?? null;
        $inputs = $inputs instanceof \stdClass ? $inputs : new \stdClass();
        $application = self::named($inputs, 'application');
        $paths = [];
        if (property_exists($inputs, 'paths')) {
            $paths = is_string($inputs->paths) ? [$inputs->paths] : self::strings($inputs->paths);
        }
        self::checkPaths($paths);

        return new self($application, $paths, self::named($inputs, 'dump'));
    }

    /**
     * That the application, paths and dump are what their inputs must be, each a nonempty string without NULs. The
     * files stage checks them so too, before it reads anything.
     *
     * @param list<string> $paths
     *
     * @throws ExtractorFailedException one isn't
     */
    public static function check(?string $application, array $paths, ?string $dump): void
    {
        if ($application !== null) {
            self::text($application, 'inputs.application');
        }
        self::checkPaths($paths);
        if ($dump !== null) {
            self::text($dump, 'inputs.dump');
        }
    }

    /** The input `name` of `inputs`, a nonempty string without NULs; null when it isn't given. */
    private static function named(\stdClass $inputs, string $name): ?string
    {
        return property_exists($inputs, $name) ? self::text($inputs->{$name}, "inputs.{$name}") : null;
    }

    /**
     * `inputs.paths` given as a list, each a nonempty string without NULs.
     *
     * @return list<string>
     */
    private static function strings(mixed $value): array
    {
        if (!is_array($value)) {
            throw self::invalid('inputs.paths', 'inputs.paths must be an array');
        }

        return array_map(static fn (mixed $path): string => self::text($path, 'inputs.paths'), $value);
    }

    /** @param list<string> $paths */
    private static function checkPaths(array $paths): void
    {
        foreach ($paths as $path) {
            self::text($path, 'inputs.paths');
        }
    }

    /**
     * `value`, a nonempty string without NULs, as the input `label` must be.
     *
     * @throws ExtractorFailedException it isn't
     */
    private static function text(mixed $value, string $label): string
    {
        if (!is_string($value)) {
            throw self::invalid($label, "{$label} must be a nonempty string");
        } elseif (Unicode::trim($value) === '' || str_contains($value, "\0")) {
            throw self::invalid($label, "{$label} must be a nonempty string without NULs");
        }

        return $value;
    }

    /** The failure of the input `label` that isn't what it must be, for `why`. */
    private static function invalid(string $label, string $why): ExtractorFailedException
    {
        $summary = match ($label) {
            'inputs.paths' => "inputs.paths doesn't name directories: name the directories of more migrations, relative to the repository's root",
            'inputs.dump' => "inputs.dump isn't a file's path: set it to the schema dump to start from, such as database/schema/mysql-schema.sql",
            default => "inputs.application isn't a directory: set it to the Laravel application's directory, relative to the repository's root",
        };

        return Extractor::fail($summary, $why);
    }
}
