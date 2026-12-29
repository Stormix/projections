<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Parser;
use GitHubNext\Projections\Laravel\Php\MemberKind;
use GitHubNext\Projections\Laravel\Php\Names;
use GitHubNext\Projections\Laravel\Php\Stmt;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Php\SyntaxException;
use GitHubNext\Projections\Laravel\Routes\Action;
use GitHubNext\Projections\Laravel\Routes\Group;
use GitHubNext\Projections\Laravel\Routes\Route;

/**
 * How an application registers its route files: Laravel 11's `withRouting(...)` in `bootstrap/app.php`, or an older
 * application's `RouteServiceProvider`, with Laravel's own defaults when it has neither. Its middleware configuration is
 * read alongside.
 *
 * @internal
 */
final class Bootstrap
{
    /** The route files Laravel itself loads for other purposes: console commands and broadcast channels. */
    private const array NOT_HTTP = ['console.php', 'channels.php'];

    /** `withRouting`'s parameters, in order. */
    private const array WITH_ROUTING = ['using', 'web', 'api', 'commands', 'channels', 'pages', 'health', 'apiPrefix', 'then'];

    /** The prefix of the API's routes unless `apiPrefix` says otherwise. */
    private const string API_PREFIX = 'api';

    private const string BOOTSTRAP = 'bootstrap/app.php';
    private const string PROVIDER = 'app/Providers/RouteServiceProvider.php';
    private const string KERNEL = 'app/Http/Kernel.php';

    /** What metadata names an application's registration when it has neither `withRouting` nor a provider. */
    private const string DEFAULTS = "Laravel's default route files";

    private function __construct() {}

    /**
     * Reads the routes `router`'s application registers among `files`, and the route files nothing registers. Where it
     * registers them, as metadata names it.
     *
     * @param list<string> $files
     */
    public static function register(Router $router, array $files): string
    {
        $root = $router->root;
        $listed = array_fill_keys($files, true);
        $registration = null;
        if (isset($listed["{$root}" . self::BOOTSTRAP]) && self::bootstrap($router, "{$root}" . self::BOOTSTRAP)) {
            $registration = self::BOOTSTRAP;
        }
        if (isset($listed["{$root}" . self::KERNEL])) {
            self::kernel($router, "{$root}" . self::KERNEL);
        }
        if ($registration === null && isset($listed["{$root}" . self::PROVIDER]) && self::provider($router, "{$root}" . self::PROVIDER)) {
            $registration = self::PROVIDER;
        }
        if ($registration === null) {
            if (isset($listed["{$root}routes/web.php"])) {
                $router->file("{$root}routes/web.php", self::middlewareGroup('web', ''), true);
            }
            if (isset($listed["{$root}routes/api.php"])) {
                $router->file("{$root}routes/api.php", self::middlewareGroup('api', self::API_PREFIX), true);
            }
        }
        // Route files nothing registers: read as written, without a group's attributes.
        $directory = "{$root}routes/";
        foreach ($files as $file) {
            if (!str_starts_with($file, $directory)) {
                continue;
            }
            $name = substr($file, strlen($directory));
            if (str_contains($name, '/') || !str_ends_with($name, '.php') || in_array($name, self::NOT_HTTP, true) || $router->visited($file)) {
                continue;
            }
            $router->file($file, new Group(), false);
        }

        return $registration ?? self::DEFAULTS;
    }

    private static function middlewareGroup(string $middleware, string $prefix): Group
    {
        return new Group(prefix: $prefix, middleware: [$middleware]);
    }

    /**
     * The statements of the file at `path` and what it is read in, or null when it can't be read.
     *
     * @return array{list<Stmt>, Env}|null
     */
    private static function parsed(Router $router, string $path): ?array
    {
        $source = $router->source($path);
        if ($source === null) {
            return null;
        }
        try {
            $statements = Parser::parse($source, $path);
        } catch (SyntaxException) {
            return null;
        }

        return [$statements, new Env($path, $source, Names::of($statements))];
    }

    /** Reads `bootstrap/app.php`: its `withRouting` and `withMiddleware`. Whether it has a `withRouting`. */
    private static function bootstrap(Router $router, string $path): bool
    {
        $parsed = self::parsed($router, $path);
        if ($parsed === null) {
            return false;
        }
        [$statements, $env] = $parsed;
        $routing = false;
        foreach ($statements as $statement) {
            $expr = $statement->kind === StmtKind::Return || $statement->kind === StmtKind::Expr ? $statement->expr : null;
            if ($expr === null) {
                continue;
            } elseif ($expr->kind === ExprKind::Assign && $expr->right !== null) {
                $expr = $expr->right;
            }
            $calls = Chain::of($expr);
            foreach ($calls === null ? [] : $calls->links as $link) {
                $method = strtolower($link->name);
                if ($method === 'withrouting') {
                    $routing = true;
                    self::withRouting($router, $env, $link);
                } elseif ($method === 'withmiddleware') {
                    $function = MiddlewareConfiguration::closure($link->args[0]->value ?? null);
                    if ($function !== null) {
                        MiddlewareConfiguration::configure($router, $env, $function);
                    }
                }
            }
        }

        return $routing;
    }

    /** `withRouting(web: ..., api: ..., health: '/up', then: ...)`, or `using:` in their place. */
    private static function withRouting(Router $router, Env $env, Link $link): void
    {
        $none = new Group();
        $args = Chain::bind($link->args, self::WITH_ROUTING);
        if ($args === null) {
            $router->unresolved($env, $link->expr, "withRouting's arguments are spread", $none);

            return;
        }
        $at = static fn (string $name): ?Expr => $args[array_search($name, self::WITH_ROUTING, true)];
        $using = $at('using');
        if ($using !== null) {
            self::callback($router, $env, $using, "the routing callback isn't a closure");

            return;
        }
        $web = $at('web');
        if ($web !== null) {
            $paths = $router->literal($env, $web)?->strings();
            if ($paths === null) {
                $router->unresolved($env, $web, 'the web route files are computed', $none);
            }
            foreach ($paths ?? [] as $path) {
                $router->file($path, self::middlewareGroup('web', ''), true, $env, $web);
            }
        }
        $api = $at('api');
        if ($api !== null) {
            $prefix = $at('apiPrefix') === null ? self::API_PREFIX : $router->string($env, $at('apiPrefix'));
            $paths = $router->literal($env, $api)?->strings();
            if ($paths === null || $prefix === null) {
                $router->unresolved($env, $api, 'the API route files or prefix are computed', $none);
            }
            foreach ($prefix === null ? [] : $paths ?? [] as $path) {
                $router->file($path, self::middlewareGroup('api', $prefix), true, $env, $api);
            }
        }
        $health = $at('health');
        if ($health !== null) {
            $path = $router->string($env, $health);
            if ($path === null) {
                $router->unresolved($env, $health, "the health check's path is computed", $none);
            } else {
                $router->out->routes[] = Route::at(['GET', 'HEAD'], $path, Action::health(), $none, $env->path, $health->line);
            }
        }
        $pages = $at('pages');
        if ($pages !== null) {
            $router->unresolved($env, $pages, "Folio's page routes aren't expanded", $none);
        }
        $channels = $at('channels');
        if ($channels !== null) {
            $router->unresolved($env, $channels, "broadcasting's channel authorization route isn't expanded", $none);
        }
        $then = $at('then');
        if ($then !== null) {
            self::callback($router, $env, $then, "the then callback isn't a closure");
        }
    }

    /** Runs the closure `callback` outside any group, or lists it as unresolved, `why`, when it isn't one. */
    private static function callback(Router $router, Env $env, Expr $callback, string $why): void
    {
        $function = MiddlewareConfiguration::closure($callback);
        if ($function === null) {
            $router->unresolved($env, $callback, $why, new Group());
        } else {
            $router->body($env, $function->body, new Group());
        }
    }

    /** Reads an older application's `RouteServiceProvider`: its `boot()` and `map()`. Whether it registers routes. */
    private static function provider(Router $router, string $path): bool
    {
        $parsed = self::parsed($router, $path);
        if ($parsed === null) {
            return false;
        }
        [$statements, $env] = $parsed;
        $members = $router->classMembers($statements, $env);
        if ($members === null) {
            return false;
        }
        [$env->properties, $env->methods] = $members;
        $before = count($router->out->files);
        foreach (['boot', 'map'] as $method) {
            $router->method($env, $method, new Group());
        }

        return count($router->out->files) > $before;
    }

    /** Reads an older application's `app/Http/Kernel.php` middleware. */
    private static function kernel(Router $router, string $path): void
    {
        $parsed = self::parsed($router, $path);
        if ($parsed === null) {
            return;
        }
        [$statements, $env] = $parsed;
        $members = $router->classMembers($statements, $env);
        if ($members === null) {
            return;
        }
        $lines = [];
        foreach (Router::declaredClass($statements)?->members ?? [] as $member) {
            if ($member->kind === MemberKind::Property && $member->name !== null) {
                $lines[$member->name] = $member->line;
            }
        }
        MiddlewareConfiguration::kernel($router, $env, $members[0], $lines);
    }
}
