<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes;

use GitHubNext\Projections\Laravel\Str;

/**
 * `Route::resource`, `apiResource`, `singleton` and `apiSingleton`, expanded to their actions' routes as Laravel's
 * `ResourceRegistrar` expands them.
 */
final class Resources
{
    private const array RESOURCE = ['index', 'create', 'store', 'show', 'edit', 'update', 'destroy'];
    private const array API_RESOURCE = ['index', 'store', 'show', 'update', 'destroy'];
    private const array SINGLETON = ['show', 'edit', 'update'];
    private const array CREATABLE_SINGLETON = ['create', 'store', 'show', 'edit', 'update', 'destroy'];
    private const array API_SINGLETON = ['show', 'update'];
    private const array CREATABLE_API_SINGLETON = ['store', 'show', 'update', 'destroy'];

    /** The actions a shallow nested resource routes at its own path, not under its parent's. */
    private const array MEMBER_ACTIONS = ['show', 'edit', 'update', 'destroy'];

    private function __construct() {}

    /**
     * The routes `resource` declares under `group`, at `source:line`.
     *
     * @return list<Route>
     */
    public static function expand(Resource $resource, Group $group, string $source, int $line): array
    {
        $name = $resource->name;
        $slash = strrpos($name, '/');
        if ($slash !== false) {
            $group = $group->merge(new Group(prefix: substr($name, 0, $slash)));
            $name = substr($name, $slash + 1);
        }
        $segments = explode('.', $name);
        $last = array_pop($segments);
        $parentPath = array_map(static fn (string $parent): string => "{$parent}/{" . self::wildcard($resource, $parent) . '}', $segments);
        $nested = static fn (string $own): string => implode('/', [...$parentPath, $own]);
        $parameter = self::wildcard($resource, $last);
        $routes = [];
        foreach (self::actions($resource) as $action) {
            [$verbs, $member] = self::routeOf($action, $resource->singleton, $parameter);
            $shallow = $resource->shallow && $segments !== [] && in_array($action, self::MEMBER_ACTIONS, true);
            $base = $shallow ? $last : $nested($last);
            $uri = $member === '' ? $base : "{$base}/{$member}";
            foreach (Constraints::sorted($resource->scoped) as [$scoped, $field]) {
                $uri = str_replace("{{$scoped}}", "{{$scoped}:{$field}}", $uri);
            }
            $route = Route::at($verbs, $uri, Action::controller($resource->controller, $action), $group, $source, $line);
            $route->addName($resource->names->name($shallow ? $last : $name, $action));
            array_push($route->middleware, ...$resource->middleware);
            foreach ($resource->middlewareFor as [$actions, $middleware]) {
                if (in_array($action, $actions, true)) {
                    array_push($route->middleware, ...$middleware);
                }
            }
            array_push($route->withoutMiddleware, ...$resource->withoutMiddleware);
            foreach ($resource->withoutMiddlewareFor as [$actions, $middleware]) {
                if (in_array($action, $actions, true)) {
                    array_push($route->withoutMiddleware, ...$middleware);
                }
            }
            $route->wheres = array_replace($route->wheres, $resource->wheres);
            array_push($route->options, ...$resource->options);
            $routes[] = $route;
        }

        return $routes;
    }

    /**
     * The actions `resource` routes, in Laravel's order.
     *
     * @return list<string>
     */
    private static function actions(Resource $resource): array
    {
        $actions = self::table($resource);
        if ($resource->singleton && $resource->destroyable && !in_array('destroy', $actions, true)) {
            $actions[] = 'destroy';
        }
        if ($resource->only !== null) {
            $actions = array_values(array_filter($actions, static fn (string $action): bool => in_array($action, $resource->only, true)));
        }

        return array_values(array_filter($actions, static fn (string $action): bool => !in_array($action, $resource->except, true)));
    }

    /**
     * The actions a resource of `resource`'s kind has before `only` and `except`.
     *
     * @return list<string>
     */
    private static function table(Resource $resource): array
    {
        if (!$resource->singleton) {
            return $resource->api ? self::API_RESOURCE : self::RESOURCE;
        } elseif ($resource->api) {
            return $resource->creatable ? self::CREATABLE_API_SINGLETON : self::API_SINGLETON;
        }

        return $resource->creatable ? self::CREATABLE_SINGLETON : self::SINGLETON;
    }

    /** A resource's route parameter: its `parameters()` name, else its singular with `-` as `_`. */
    private static function wildcard(Resource $resource, string $name): string
    {
        return str_replace('-', '_', array_key_exists($name, $resource->parameters) ? $resource->parameters[$name] : Str::singular($name));
    }

    /**
     * The verbs and the path after the resource's own of an action: `edit` is `GET`/`HEAD` at `{photo}/edit`.
     *
     * @return array{list<string>, string}
     */
    private static function routeOf(string $action, bool $singleton, string $parameter): array
    {
        $member = $singleton ? '' : "{{$parameter}}";
        $get = ['GET', 'HEAD'];

        return match ($action) {
            'index' => [$get, ''],
            'create' => [$get, 'create'],
            'store' => [['POST'], ''],
            'show' => [$get, $member],
            'edit' => [$get, $singleton ? 'edit' : "{$member}/edit"],
            'update' => [['PUT', 'PATCH'], $member],
            default => [['DELETE'], $member],
        };
    }
}
