<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

use GitHubNext\Projections\Laravel\Routes\Router\Router;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * The `api/v0` entities of an application's routes: one per route, per middleware stack, alias or setting the
 * application configures, and per declaration it couldn't expand. A middleware group's members are recorded once, on
 * it; each route names the groups and middleware it goes through, so changing either shows.
 */
final class Entities
{
    /** The longest an unresolved declaration's label is, in characters. */
    private const int LABEL_LENGTH = 80;

    private function __construct() {}

    /**
     * What a route runs and what it goes through, as one line: `App\Http\Controllers\TicketController@show as
     * tickets.show middleware [web, auth] where {ticket: [0-9]+}`.
     */
    public static function signature(Route $route): string
    {
        $signature = $route->action->shown();
        if ($route->name !== null) {
            $signature .= " as {$route->name}";
        }
        if ($route->middleware !== []) {
            $signature .= ' middleware [' . implode(', ', $route->middleware) . ']';
        }
        if ($route->withoutMiddleware !== []) {
            $signature .= ' withoutMiddleware [' . implode(', ', $route->withoutMiddleware) . ']';
        }
        $wheres = $route->constraints();
        if ($wheres !== []) {
            $signature .= ' where {' . implode(', ', array_map(static fn (array $where): string => "{$where[0]}: {$where[1]}", $wheres)) . '}';
        }
        foreach ($route->computed as $computed) {
            $signature .= ' computed ' . Router::quote($computed);
        }
        if ($route->domain !== null) {
            $signature .= " domain {$route->domain}";
        }
        foreach ([...$route->options, ...$route->conditions] as $part) {
            $signature .= " {$part}";
        }

        return $signature;
    }

    /**
     * The entities of the application at `app` (its directory without a trailing slash, `''` at the repository root).
     *
     * @param list<Route> $routes
     * @param list<Middleware> $middleware
     * @param list<Unresolved> $unresolved
     *
     * @return list<array<string, mixed>>
     */
    public static function of(string $app, array $routes, array $middleware, array $unresolved): array
    {
        $seen = [];
        $unique = static function (string $identity) use (&$seen): string {
            $seen[$identity] = ($seen[$identity] ?? 0) + 1;

            return $seen[$identity] === 1 ? $identity : "{$identity} #{$seen[$identity]}";
        };
        $entities = [];
        foreach ($middleware as $item) {
            $key = $item->role === 'global' ? 'global' : "{$item->role}:{$item->name}";
            $entities[] = [
                'id' => $unique(self::id('middleware', $app, $key)),
                'kind' => 'middleware',
                'label' => $item->name,
                'confidence' => 'authoritative',
                'data' => [
                    'signature' => $item->entries === [] ? 'no middleware' : implode(', ', $item->entries),
                    'role' => $item->role,
                    'entries' => $item->entries,
                ],
                'evidence' => self::evidence($item->source, $item->line),
            ];
        }
        foreach ($routes as $route) {
            $entities[] = self::route($route, $app, $unique);
        }
        foreach ($unresolved as $item) {
            $first = Unicode::trim(Router::firstLine($item->text));
            $signature = $item->reason;
            foreach ($item->conditions as $condition) {
                $signature .= " {$condition}";
            }
            $entities[] = [
                'id' => $unique(self::id('unresolved', $app, "{$item->source}:{$first}")),
                'kind' => 'unresolved',
                'label' => Router::shortened($first, self::LABEL_LENGTH),
                'confidence' => 'authoritative',
                'data' => ['signature' => $signature, 'text' => $item->text, 'reason' => $item->reason, 'conditions' => $item->conditions],
                'evidence' => self::evidence($item->source, $item->line),
            ];
        }

        return $entities;
    }

    /**
     * A route's entity, its ID made unique by `unique`.
     *
     * @param callable(string): string $unique
     *
     * @return array<string, mixed>
     */
    private static function route(Route $route, string $app, callable $unique): array
    {
        $verbs = implode('|', $route->verbs);
        $key = "{$route->path} {$verbs}" . ($route->domain === null ? '' : " {$route->domain}");
        $controller = $route->action->kind === ActionKind::Controller;
        $uri = ltrim($route->path, '/');
        $data = [
            'signature' => self::signature($route),
            'verbs' => $route->verbs,
            'path' => $route->path,
            'uri' => $uri === '' ? '/' : $uri,
            'action' => $route->action->shown(),
            'controller' => $controller ? $route->action->class : null,
            'method' => $controller ? $route->action->method : null,
            'name' => $route->name,
            'middleware' => $route->middleware,
            'withoutMiddleware' => $route->withoutMiddleware,
            'where' => Constraints::object($route->wheres),
            'domain' => $route->domain,
            'options' => $route->options,
            'conditions' => $route->conditions,
        ];
        if ($route->computed !== []) {
            $data['computed'] = $route->computed;
        }

        return [
            'id' => $unique(self::id('route', $app, $key)),
            'kind' => 'route',
            'label' => "{$verbs} {$route->path}",
            'confidence' => 'authoritative',
            'data' => $data,
            'evidence' => self::evidence($route->source, $route->line),
        ];
    }

    /**
     * An item's ID: its kind, its application's directory, then its key. A route's key is its path, then its verbs after
     * a space, which sorts before any path character, so IDs order routes by path.
     */
    private static function id(string $kind, string $app, string $key): string
    {
        return $app === '' ? "{$kind}:{$key}" : "{$kind}:{$app}:{$key}";
    }

    /** @return list<array<string, mixed>> */
    private static function evidence(string $source, int $line): array
    {
        return [['kind' => 'laravel-routes', 'source' => $source, 'location' => ['line' => $line]]];
    }
}
