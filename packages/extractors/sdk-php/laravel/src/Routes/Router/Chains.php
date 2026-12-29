<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Routes\Group;
use GitHubNext\Projections\Laravel\Routes\Resource;
use GitHubNext\Projections\Laravel\Routes\Resources;

/**
 * `Route::...` chains: the registrar's attributes, then the group, route or resource they lead to.
 *
 * @internal
 */
trait Chains
{
    /** The methods that declare one route. */
    private const array VERBS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'any', 'match', 'view', 'redirect', 'permanentredirect', 'fallback'];

    /** Bindings and macros change how routes resolve their parameters, not the routes. */
    private const array NOT_DECLARATIONS = ['bind', 'model', 'macro', 'substitutebindings', 'middlewarepriority'];

    /** `Route::...` chains: attributes, then a group, a route or a resource and its modifiers. */
    private function routeChain(Env $env, Chain $calls, Expr $expr, Group $group): void
    {
        $attributes = new Group();
        foreach ($calls->links as $index => $link) {
            $rest = array_slice($calls->links, $index + 1);
            $method = strtolower($link->name);
            $first = $link->args[0]->value ?? null;
            if (in_array($method, ['prefix', 'name', 'as', 'middleware', 'withoutmiddleware', 'controller', 'namespace', 'domain', 'where', 'scopebindings', 'withoutscopedbindings', 'missing'], true)) {
                if (!$this->attribute($env, $attributes, $method, $link, $first, $expr, $group)) {
                    return;
                }
                continue;
            } elseif ($method === 'group') {
                $this->group($env, $link, $attributes, $expr, $group);
            } elseif (in_array($method, self::VERBS, true)) {
                $this->declareRoute($env, $method, $link, $rest, $expr, $group->merge($attributes), $group);
            } elseif (in_array($method, ['resource', 'apiresource', 'singleton', 'apisingleton'], true)) {
                $this->resource($env, $method, $link, $rest, $expr, $group->merge($attributes), $group);
            } elseif (in_array($method, ['resources', 'apiresources', 'singletons', 'apisingletons'], true)) {
                $this->resources($env, $method, $link, $first, $expr, $group->merge($attributes), $group);
            } elseif ($method === 'pattern' || $method === 'patterns') {
                $this->pattern($env, $method, $link, $first, $expr, $group);
            } elseif (in_array($method, ['middlewaregroup', 'pushmiddlewaretogroup', 'prependmiddlewaretogroup', 'aliasmiddleware'], true)) {
                $this->middlewareDeclaration($env, $method, $link, $expr, $group);
            } elseif (in_array($method, self::NOT_DECLARATIONS, true)) {
                // Nothing to read.
            } else {
                $this->macroCall($env, $link, $rest, $expr, $group->merge($attributes), $group);
            }

            return;
        }
    }

    /** An attribute chained before a group or route: whether it was read, else it is listed as unresolved. */
    private function attribute(Env $env, Group $attributes, string $method, Link $link, ?Expr $first, Expr $expr, Group $group): bool
    {
        if ($method === 'prefix' || $method === 'name' || $method === 'as' || $method === 'controller' || $method === 'namespace' || $method === 'domain') {
            $value = $this->string($env, $first);
            if ($value === null) {
                $this->unresolved($env, $expr, $method === 'as' || $method === 'name' ? 'the name is computed' : "the {$method} is computed", $group);

                return false;
            } elseif ($method === 'prefix') {
                $attributes->prefix = Group::joinPaths($attributes->prefix, $value);
            } elseif ($method === 'name' || $method === 'as') {
                $attributes->name .= $value;
            } elseif ($method === 'controller') {
                $attributes->controller = ltrim($value, '\\');
            } elseif ($method === 'namespace') {
                $attributes->namespace = ltrim($value, '\\');
            } else {
                $attributes->domain = ltrim($value, '\\');
            }
        } elseif ($method === 'middleware' || $method === 'withoutmiddleware') {
            $middleware = $this->list($env, $link, $expr, $group, 'middleware');
            if ($middleware === null) {
                return false;
            } elseif ($method === 'middleware') {
                array_push($attributes->middleware, ...$middleware);
            } else {
                array_push($attributes->withoutMiddleware, ...$middleware);
            }
        } elseif ($method === 'where') {
            $wheres = $first === null ? null : $this->literal($env, $first);
            if ($wheres?->kind !== LiteralKind::Array) {
                $this->unresolved($env, $expr, 'the constraints are computed', $group);

                return false;
            }
            foreach ($wheres->items as [$key, $value]) {
                $parameter = $key?->toText();
                $pattern = $value->toText();
                if ($parameter !== null && $pattern !== null) {
                    $attributes->wheres[$parameter] = $pattern;
                }
            }
        } elseif ($method === 'scopebindings') {
            $attributes->scopeBindings = true;
        } elseif ($method === 'withoutscopedbindings') {
            $attributes->scopeBindings = false;
        }

        return true;
    }

    /**
     * A route a verb declares, with the modifiers chained after it, in `under` (the group with the attributes chained
     * before it); what it can't read is listed in `group`.
     *
     * @param list<Link> $rest
     */
    private function declareRoute(Env $env, string $method, Link $link, array $rest, Expr $expr, Group $under, Group $group): void
    {
        try {
            $route = $this->route($env, $method, $link, $under);
        } catch (Unreadable $reason) {
            $this->unresolved($env, $expr, $reason->getMessage(), $group);

            return;
        }
        $this->modifyRoute($env, $route, $rest, $under);
        $this->out->routes[] = $route;
    }

    /**
     * `Route::resource`, `apiResource`, `singleton` or `apiSingleton`, with its options and modifiers.
     *
     * @param list<Link> $rest
     */
    private function resource(Env $env, string $method, Link $link, array $rest, Expr $expr, Group $under, Group $group): void
    {
        $args = Chain::bind($link->args, ['name', 'controller', 'options']) ?? [];
        $name = $this->string($env, $args[0] ?? null);
        $controller = $this->string($env, $args[1] ?? null);
        if ($name === null || $controller === null) {
            $this->unresolved($env, $expr, 'the resource or its controller is computed', $group);

            return;
        }
        $resource = new Resource($name, $this->qualify($controller, $under), str_starts_with($method, 'api'), str_ends_with($method, 'singleton'));
        if (($args[2] ?? null) !== null) {
            $this->resourceOptions($env, $resource, $args[2], $expr, $group);
        }
        $this->modifyResource($env, $resource, $rest, $under);
        array_push($this->out->routes, ...Resources::expand($resource, $under, $env->path, $expr->line));
    }

    /** `Route::resources`, `apiResources`, `singletons` or `apiSingletons`: each resource and controller of an array. */
    private function resources(Env $env, string $method, Link $link, ?Expr $first, Expr $expr, Group $under, Group $group): void
    {
        $items = $first === null ? null : $this->literal($env, $first);
        if ($items?->kind !== LiteralKind::Array) {
            $this->unresolved($env, $expr, 'the resources are computed', $group);

            return;
        }
        foreach ($items->items as [$key, $value]) {
            $name = $key?->toText();
            $controller = $value->toText();
            if ($name === null || $controller === null) {
                continue;
            }
            $resource = new Resource($name, $this->qualify($controller, $under), str_starts_with($method, 'api'), str_ends_with($method, 'singletons'));
            if (isset($link->args[1])) {
                $this->resourceOptions($env, $resource, $link->args[1]->value, $expr, $group);
            }
            array_push($this->out->routes, ...Resources::expand($resource, $under, $env->path, $expr->line));
        }
    }

    /** `Route::pattern($key, $pattern)` or `Route::patterns([...])`: global parameter patterns. */
    private function pattern(Env $env, string $method, Link $link, ?Expr $first, Expr $expr, Group $group): void
    {
        if ($method === 'pattern') {
            $args = Chain::bind($link->args, ['key', 'pattern']) ?? [];
            $key = $this->string($env, $args[0] ?? null);
            $pattern = $this->string($env, $args[1] ?? null);
            if ($key === null || $pattern === null) {
                $this->unresolved($env, $expr, 'the pattern is computed', $group);
            } else {
                $this->patterns[$key] = $pattern;
            }

            return;
        }
        $patterns = $first === null ? null : $this->literal($env, $first);
        if ($patterns?->kind !== LiteralKind::Array) {
            $this->unresolved($env, $expr, 'the patterns are computed', $group);

            return;
        }
        foreach ($patterns->items as [$key, $value]) {
            $parameter = $key?->toText();
            $pattern = $value->toText();
            if ($parameter !== null && $pattern !== null) {
                $this->patterns[$parameter] = $pattern;
            }
        }
    }

    /** `Route::middlewareGroup`, `pushMiddlewareToGroup`, `prependMiddlewareToGroup` or `aliasMiddleware`. */
    private function middlewareDeclaration(Env $env, string $method, Link $link, Expr $expr, Group $group): void
    {
        $args = Chain::bind($link->args, ['name', 'middleware']) ?? [];
        $name = $this->string($env, $args[0] ?? null);
        $values = ($args[1] ?? null) === null ? null : $this->literal($env, $args[1])?->strings();
        if ($name === null || $values === null) {
            $this->unresolved($env, $expr, 'the middleware is computed', $group);

            return;
        }
        [$role, $entries] = match ($method) {
            'aliasmiddleware' => ['alias', $values],
            'middlewaregroup' => ['group', $values],
            'pushmiddlewaretogroup' => ['group', array_map(static fn (string $value): string => "append {$value}", $values)],
            default => ['group', array_map(static fn (string $value): string => "prepend {$value}", $values)],
        };
        $this->out->middleware->add($role, $name, $entries, $env->path, $expr->line);
    }

    /**
     * A `Route::` method Laravel doesn't have: what the team's macro of that name expands to, in `under`; else
     * unresolved, in `group`.
     *
     * @param list<Link> $rest
     */
    private function macroCall(Env $env, Link $link, array $rest, Expr $expr, Group $under, Group $group): void
    {
        $macro = $this->macros->get($link->name);
        if ($macro !== null && $rest === []) {
            $this->expand($env, $macro, $link, $expr, $under);
        } elseif ($macro !== null) {
            $this->unresolved($env, $expr, 'calls a method on what a macro declares', $group);
        } else {
            $this->unresolved($env, $expr, "a Route method Projections doesn't expand", $group);
        }
    }
}
