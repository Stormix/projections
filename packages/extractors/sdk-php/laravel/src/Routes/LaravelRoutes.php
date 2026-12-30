<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

use GitHubNext\Projections\Extractor\Extractor;
use GitHubNext\Projections\Extractor\Pipeline;
use GitHubNext\Projections\Extractor\Request;
use GitHubNext\Projections\Extractor\Stage;
use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Routes\Router\Bootstrap;
use GitHubNext\Projections\Laravel\Routes\Router\Router;

/**
 * The core of the `laravel-routes` built-in, public so a team composes its own routing conventions on top of it rather
 * than fork it: the route table a Laravel application's route files declare, read without running PHP, Composer or the
 * application, as `api/v0`.
 *
 * The application's routing registration (`withRouting` in Laravel 11's `bootstrap/app.php`, or an older application's
 * `RouteServiceProvider`) says which files in `routes/` are read, under which middleware group and prefix. Each file is
 * evaluated as Laravel's router evaluates it, so `Route::get` and the other verbs, groups with their prefixes, names,
 * middleware, controllers, domains and constraints, and `Route::resource`, `apiResource` and `singleton` (with `only`,
 * `except`, `names`, `parameters`, nesting and `shallow`) expand to the routes `php artisan route:list` prints, each
 * with the middleware it goes through. The middleware groups, aliases and settings the application configures are
 * listed too. Anything that needs the running application is listed as unresolved rather than guessed.
 *
 * The built-in is `defaults`, a composition of named stages over a `Routing`, each made by its factory from the
 * definition's inputs, read once into `Options`: `applications` (`STAGE_APPLICATIONS`) finds the applications, or takes
 * the one `Options::$application` names, `read` (`STAGE_READ`) reads each one's routes with the team's `Macros` and
 * `entities` (`STAGE_ENTITIES`) draws them. A team's `Route::macro`s are macros of its own (`Macros::define`), each a
 * PHP callable returning the PHP a call to it stands for, given to the read stage it makes in place of the built-in's;
 * a stage after it can change the routes read. `run` runs a composition as an extractor process, and `extract` is the
 * same as a function of the request.
 */
final class LaravelRoutes
{
    /** The built-in's extractor ID. */
    public const string EXTRACTOR = 'laravel-routes';

    /** Finds the applications with route files (`Routing::$roots`). */
    public const string STAGE_APPLICATIONS = 'laravel-routes/applications';

    /** Reads each application's registration and route files with the team's macros its stage is made with (`read`). */
    public const string STAGE_READ = 'laravel-routes/read';

    /** Draws each application's routes, middleware and unresolved declarations as entities. */
    public const string STAGE_ENTITIES = 'laravel-routes/entities';

    /** What the extraction says it doesn't show, in its metadata. */
    public const array LIMITATIONS = [
        "The routes the application's route files declare, read statically: routes a package registers (Auth::routes(), Fortify, Folio pages, broadcasting) and routes built from computed values are listed as unresolved, not expanded (a route's computed modifier is marked on it); a foreach over a literal list and a class constant declared as a literal are read.",
        "The route files read are those bootstrap/app.php's withRouting or a RouteServiceProvider registers, under their middleware group and prefix (Laravel's web and api defaults when neither is found); other files in routes/ (but console.php and channels.php) are read without a group's attributes and listed in metadata.applications as unregistered.",
        "Conditions such as `if (app()->environment('local'))` are recorded as written, not evaluated: a route under one is listed with it.",
        "Middleware is listed as declared (group names, aliases and classes), not expanded into the members of Laravel's default web and api groups; the changes bootstrap/app.php's withMiddleware or app/Http/Kernel.php makes to them are their own entities.",
        "Routes are listed by path, not in the order Laravel matches them; Route::resourceVerbs, model bindings and implicit enum bindings aren't read.",
    ];

    private function __construct() {}

    /**
     * The applications stage (`STAGE_APPLICATIONS`): the one `application` names (`Options::$application`), or every
     * Laravel application with routes.
     *
     * @return Stage<Routing>
     */
    public static function applications(?string $application): Stage
    {
        return new Stage(self::STAGE_APPLICATIONS, static fn (Routing $routing) => $routing->findApplications($application));
    }

    /**
     * The read stage (`STAGE_READ`): each application's routes, middleware and unresolved declarations, with the team's
     * `macros` (none for the built-in).
     *
     * @return Stage<Routing>
     */
    public static function read(Macros $macros): Stage
    {
        return new Stage(self::STAGE_READ, static fn (Routing $routing) => $routing->read($macros));
    }

    /**
     * The entities stage (`STAGE_ENTITIES`): each application's routes and middleware as entities.
     *
     * @return Stage<Routing>
     */
    public static function entities(): Stage
    {
        return new Stage(self::STAGE_ENTITIES, static fn (Routing $routing) => $routing->draw());
    }

    /**
     * The `laravel-routes` built-in: its stages, in order, the applications stage given `Options::$application` and the
     * read stage no macros.
     *
     * @return Pipeline<Routing>
     */
    public static function defaults(Options $options): Pipeline
    {
        return new Pipeline(self::applications($options->application), self::read(new Macros()), self::entities());
    }

    /**
     * Reads the application at `root` among `files` (repository-relative and sorted); `read` gives a file's contents, or
     * null when it can't. A `Route::` method Laravel doesn't have is read as what its macro among `macros` expands to.
     *
     * @param list<string> $files
     * @param callable(string): ?string $read
     */
    public static function readApplication(string $root, array $files, callable $read, Macros $macros): Application
    {
        $router = new Router($root, $read, $macros);
        $registration = Bootstrap::register($router, $files);
        $out = $router->finish();
        $routes = self::registeredLast($out->routes, $out->files);
        usort($routes, static fn (Route $a, Route $b): int => strcmp($a->path, $b->path) ?: self::compareVerbs($a->verbs, $b->verbs));

        return new Application($root, $registration, $routes, $out->middleware->all, $out->unresolved, $out->files);
    }

    /**
     * Two routes' verbs in order, as lists of text compare.
     *
     * @param list<string> $a
     * @param list<string> $b
     */
    private static function compareVerbs(array $a, array $b): int
    {
        foreach ($a as $index => $verb) {
            if (!isset($b[$index])) {
                return 1;
            }
            $order = strcmp($verb, $b[$index]);
            if ($order !== 0) {
                return $order;
            }
        }

        return count($a) <=> count($b);
    }

    /**
     * `routes` (in the order they were registered) as Laravel's route collection keeps them: a route registered again
     * with the same verbs, domain and path replaces the earlier one. Only unconditional routes from registered files
     * replace each other; a route under a condition, in a file the registration doesn't reach, or whose prefix or domain
     * is computed is an alternative of its own.
     *
     * @param list<Route> $routes
     * @param list<array{string, bool}> $files
     *
     * @return list<Route>
     */
    private static function registeredLast(array $routes, array $files): array
    {
        $registered = [];
        foreach ($files as [$file, $reached]) {
            if ($reached) {
                $registered[$file] = true;
            }
        }
        $replaceable = static fn (Route $route): bool => $route->conditions === [] && !$route->unplaced && isset($registered[$route->source]);
        $key = static fn (Route $route): string => serialize([$route->verbs, $route->domain, $route->path]);
        $last = [];
        foreach ($routes as $index => $route) {
            if ($replaceable($route)) {
                $last[$key($route)] = $index;
            }
        }

        return array_values(array_filter(
            $routes,
            static fn (Route $route, int $index): bool => !$replaceable($route) || $last[$key($route)] === $index,
            ARRAY_FILTER_USE_BOTH,
        ));
    }

    /**
     * The extraction `compose(options)` makes of the revision `request` examines, the definition's inputs read into
     * `Options` first: the built-in's, for `defaults`. A stage's own failure is the extraction's, in its words.
     *
     * @param callable(Options): Pipeline<Routing> $compose
     *
     * @return array<string, mixed>
     */
    public static function extract(Request $request, callable $compose): array
    {
        $pipeline = $compose(Options::read($request->definition()));
        $routing = new Routing($request);
        $pipeline->run($routing);

        return $routing->extraction();
    }

    /**
     * Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction where the
     * runner asked for it (`Extractor::run`). The built-in is `LaravelRoutes::run(LaravelRoutes::defaults(...))`.
     *
     * @param callable(Options): Pipeline<Routing> $compose
     */
    public static function run(callable $compose): never
    {
        Extractor::run(static fn (Request $request): array => self::extract($request, $compose));
    }
}
