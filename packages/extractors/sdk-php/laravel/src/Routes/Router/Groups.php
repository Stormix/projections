<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Routes\Group;

/**
 * Groups: a closure or file run in the group's attributes, `Route::group()`'s array, and controllers qualified by a
 * group's namespace.
 *
 * @internal
 */
trait Groups
{
    /**
     * `->group(...)`: a closure run, or a file read, in the group's attributes; `Route::group([...], ...)` takes them as
     * an array first.
     */
    private function group(Env $env, Link $link, Group $attributes, Expr $expr, Group $group): void
    {
        $attributes = clone $attributes;
        if (count($link->args) === 2) {
            $options = $this->literal($env, $link->args[0]->value);
            if ($options?->kind !== LiteralKind::Array) {
                $this->unresolved($env, $expr, "the group's attributes are computed", $group);

                return;
            }
            $this->groupOptions($options, $attributes);
            $callback = $link->args[1]->value;
        } elseif (count($link->args) === 1) {
            $callback = $link->args[0]->value;
        } else {
            $this->unresolved($env, $expr, "the group's arguments are spread", $group);

            return;
        }
        $under = $group->merge($attributes);
        if ($callback->kind === ExprKind::Closure && $callback->function !== null) {
            $saved = $env->variables;
            $this->body($env, $callback->function->body, $under);
            $env->variables = $saved;
        } else {
            $path = $this->string($env, $callback);
            if ($path === null) {
                $this->unresolved($env, $expr, "the group's routes are computed", $group);
            } else {
                $this->file($path, $under, true, $env, $expr);
            }
        }
    }

    /** `Route::group()`'s array of attributes. */
    private function groupOptions(Literal $options, Group $attributes): void
    {
        $text = static fn (string $key): ?string => $options->get($key)?->toText();
        $prefix = $text('prefix');
        if ($prefix !== null) {
            $attributes->prefix = Group::joinPaths($attributes->prefix, $prefix);
        }
        $name = $text('as');
        if ($name !== null) {
            $attributes->name .= $name;
        }
        array_push($attributes->middleware, ...($options->get('middleware')?->strings() ?? []));
        array_push($attributes->withoutMiddleware, ...($options->get('excluded_middleware')?->strings() ?? []));
        $attributes->namespace = $text('namespace') ?? $attributes->namespace;
        $attributes->domain = $text('domain') ?? $attributes->domain;
        $attributes->controller = $text('controller') ?? $attributes->controller;
        $wheres = $options->get('where');
        if ($wheres?->kind === LiteralKind::Array) {
            foreach ($wheres->items as [$key, $value]) {
                $parameter = $key?->toText();
                $pattern = $value->toText();
                if ($parameter !== null && $pattern !== null) {
                    $attributes->wheres[$parameter] = $pattern;
                }
            }
        }
    }

    /** A controller class named in a group with a namespace: `Admin\UserController` in `App\Http\Controllers`. */
    private function qualify(string $class, Group $group): string
    {
        if (str_starts_with($class, '\\')) {
            return substr($class, 1);
        } elseif ($group->namespace !== null && !str_starts_with($class, $group->namespace)) {
            return "{$group->namespace}\\{$class}";
        }

        return $class;
    }
}
