<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * The built-in's inputs, read once from the definition (`Options::read`) into what a composition is built from: the
 * only class that reads `inputs`, so each stage gets its part when it's created, never while it runs. The default reads
 * every application whose composer.json requires laravel/framework.
 */
final readonly class Options
{
    /**
     * @param ?string $application `inputs.application`: the one application's directory, as written, the part the
     *     applications stage takes (`LaravelRoutes::applications`); null finds every application
     */
    public function __construct(public ?string $application = null) {}

    /**
     * The built-in's inputs, read from `definition`, failing as the built-in does on an invalid one.
     *
     * @throws ExtractorFailedException an input is invalid
     */
    public static function read(object $definition): self
    {
        $inputs = $definition->inputs ?? null;
        $application = $inputs instanceof \stdClass && property_exists($inputs, 'application') ? self::text($inputs->application) : null;
        if ($application !== null) {
            self::root($application);
        }

        return new self($application);
    }

    /**
     * The directory `application` names, as the applications stage reads it: `''` for the project's root, else the
     * directory and a `/`, its leading `./` and its slashes trimmed. One that isn't a nonempty string without NULs fails
     * as `inputs.application` does.
     *
     * @throws ExtractorFailedException it isn't a nonempty string without NULs
     */
    public static function root(string $application): string
    {
        $root = trim(self::text($application), '/');
        while (str_starts_with($root, './')) {
            $root = substr($root, 2);
        }

        return $root === '' || $root === '.' ? '' : "{$root}/";
    }

    /**
     * `value`, a nonempty string without NULs, as `inputs.application` must be.
     *
     * @throws ExtractorFailedException it isn't
     */
    private static function text(mixed $value): string
    {
        if (!is_string($value)) {
            throw self::invalid('inputs.application must be a nonempty string');
        } elseif (Unicode::trim($value) === '' || str_contains($value, "\0")) {
            throw self::invalid('inputs.application must be a nonempty string without NULs');
        }

        return $value;
    }

    /** The failure of an `inputs.application` that doesn't name a directory, for `why`. */
    private static function invalid(string $why): ExtractorFailedException
    {
        return Extractor::fail("inputs.application isn't a directory: set it to the Laravel application's directory, relative to the repository's root", $why);
    }
}
