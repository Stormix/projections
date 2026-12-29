<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Tests;

use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Laravel\Routes\LaravelRoutes;

require_once __DIR__ . '/Requests.php';

/** Extractions of `laravel-routes` for the library's tests, from requests as the runner sends them (`Requests`). */
final class RouteRequests
{
    private const string LARAVEL = '{"require": {"laravel/framework": "^11.0"}}';

    private function __construct() {}

    /** The fixtures of the `laravel-routes` built-in, which the library's tests read too. */
    public static function fixtures(string $path = ''): string
    {
        return dirname(__DIR__, 3) . '/laravel-routes/tests/fixtures' . ($path === '' ? '' : "/{$path}");
    }

    /**
     * The extraction `compose` builds for `root` with `inputs`, finished as the SDK publishes it.
     *
     * @param array<string, mixed> $inputs
     */
    public static function extract(string $root, array $inputs = [], ?callable $compose = null): \stdClass
    {
        $request = Requests::for($root, $inputs);
        try {
            return $request->finish(LaravelRoutes::extract($request, $compose ?? LaravelRoutes::defaults(...)));
        } finally {
            // The listing `Requests::for` wrote for the request, which nothing reads after it.
            @unlink($request->message()->repository->files->file);
        }
    }

    /**
     * The failure `compose` fails with for `root` with `inputs`: its summary and first error, as the run's report says
     * them (`summary. First: first`).
     *
     * @param array<string, mixed> $inputs
     */
    public static function failure(string $root, array $inputs = [], ?callable $compose = null): string
    {
        try {
            self::extract($root, $inputs, $compose);
        } catch (\Throwable $error) {
            for ($failure = $error; $failure !== null && !$failure instanceof ExtractorFailedException; $failure = $failure->getPrevious()) {
            }
            if ($failure === null) {
                return get_class($error) . ': ' . $error->getMessage();
            }
            $stop = preg_match('/[.!?:]$/', $failure->summary) === 1 ? '' : '.';

            return $failure->summary . ($failure->first === null ? '' : "{$stop} First: {$failure->first}");
        }
        throw new \AssertionError('expected the extraction to fail');
    }

    /**
     * The entities `compose` draws of a Laravel application whose `routes/web.php` is `web`, by ID.
     *
     * @return array<string, object>
     */
    public static function web(string $web, ?callable $compose = null): array
    {
        return Requests::entities(self::extract(Requests::repository(['composer.json' => self::LARAVEL, 'routes/web.php' => $web]), [], $compose));
    }

    /**
     * Each unresolved declaration among `entities`: its line and why.
     *
     * @param array<string, object> $entities
     *
     * @return list<array{int, string}>
     */
    public static function unresolved(array $entities): array
    {
        $unresolved = array_filter($entities, static fn (object $entity): bool => $entity->kind === 'unresolved');

        return array_values(array_map(static fn (object $entity): array => [$entity->evidence[0]->location->line, $entity->data->reason], $unresolved));
    }
}
