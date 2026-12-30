<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Routes\Group;
use GitHubNext\Projections\Laravel\Routes\Route;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * The modifiers chained after a route. A modifier whose value can't be read (a constraint, middleware, a name, a
 * domain, a prefix, an ability or a default) is kept on the route, as written, rather than listed apart from it: the
 * route is still there, at the path it declares.
 *
 * @internal
 */
trait Modifiers
{
    /** The options a modifier sets, by its lowercase name, as the route lists them. */
    private const array ROUTE_OPTIONS = [
        'scopebindings' => 'scopeBindings',
        'withoutscopedbindings' => 'withoutScopedBindings',
        'withtrashed' => 'withTrashed',
        'block' => 'block',
        'fallback' => 'fallback',
        'missing' => 'missing',
        'lock' => 'lock',
    ];

    /**
     * The modifiers chained after a route: `->name()`, `->middleware()`, `->where()`, ...
     *
     * @param list<Link> $links
     */
    private function modifyRoute(Env $env, Route $route, array $links, Group $group): void
    {
        foreach ($links as $link) {
            $method = strtolower($link->name);
            if (str_starts_with($method, 'where') && $method !== 'where') {
                $this->whereHelper($env, $route, $method, $link);
            } elseif (array_key_exists($method, self::ROUTE_OPTIONS)) {
                if (!in_array(self::ROUTE_OPTIONS[$method], $route->options, true)) {
                    $route->options[] = self::ROUTE_OPTIONS[$method];
                }
            } elseif (!$this->modifier($env, $route, $method, $link)) {
                $this->unresolved($env, $link->expr, "a route modifier Projections doesn't apply", $group);
            }
        }
    }

    /** A `where*` helper: `whereNumber('id')`, `whereIn('category', [...])`, kept as written when it's computed. */
    private function whereHelper(Env $env, Route $route, string $method, Link $link): void
    {
        $second = $link->args[1]->value ?? null;
        $pattern = match ($method) {
            'wherenumber' => '[0-9]+',
            'wherealpha' => '[a-zA-Z]+',
            'wherealphanumeric' => '[a-zA-Z0-9]+',
            'whereuuid' => self::UUID_PATTERN,
            'whereulid' => self::ULID_PATTERN,
            'wherein' => self::joined($second === null ? null : $this->literal($env, $second)?->strings()),
            default => null,
        };
        $parameters = $this->parameters($env, $link->args[0]->value ?? null);
        if ($parameters === null || $pattern === null) {
            $route->computed[] = self::written($env, $link);

            return;
        }
        foreach ($parameters as $parameter) {
            $route->wheres[$parameter] = $pattern;
        }
    }

    /** @param list<string>|null $values */
    private static function joined(?array $values): ?string
    {
        return $values === null ? null : implode('|', $values);
    }

    /** A modifier with a value: whether this applies it, kept as written on the route when its value is computed. */
    private function modifier(Env $env, Route $route, string $method, Link $link): bool
    {
        $first = $link->args[0]->value ?? null;
        $second = $link->args[1]->value ?? null;
        if ($method === 'name' || $method === 'as') {
            $name = $this->string($env, $first);
            if ($name === null) {
                $route->computed[] = self::written($env, $link);
            } else {
                $route->addName($name);
            }
        } elseif ($method === 'middleware' || $method === 'withoutmiddleware') {
            $middleware = $this->strings($env, $link);
            if ($middleware === null) {
                $route->computed[] = self::written($env, $link);
            } elseif ($method === 'middleware') {
                array_push($route->middleware, ...$middleware);
            } else {
                array_push($route->withoutMiddleware, ...$middleware);
            }
        } elseif ($method === 'where') {
            $this->where($env, $route, $link);
        } elseif ($method === 'domain' || $method === 'prefix') {
            $value = $this->string($env, $first);
            if ($value === null) {
                $route->computed[] = self::written($env, $link);
                $route->unplaced = true;
            } elseif ($method === 'domain') {
                $route->domain = $value;
            } else {
                $route->path = '/' . Group::joinPaths($value, $route->path);
            }
        } elseif ($method === 'can') {
            // `->can('update', 'post')` is the `can:update,post` middleware.
            $ability = $this->string($env, $first);
            $models = $second === null ? [] : $this->literal($env, $second)?->strings();
            if ($ability === null || $models === null) {
                $route->computed[] = self::written($env, $link);
            } else {
                $route->middleware[] = 'can:' . implode(',', [$ability, ...$models]);
            }
        } elseif ($method === 'defaults') {
            $key = $this->string($env, $first);
            $value = $second === null ? null : $this->literal($env, $second)?->display();
            if ($key === null || $value === null) {
                $route->computed[] = self::written($env, $link);
            } else {
                $route->options[] = "defaults({$key}, {$value})";
            }
        } else {
            return false;
        }

        return true;
    }

    /** `->where('id', '[0-9]+')` or `->where(['id' => '[0-9]+'])`. */
    private function where(Env $env, Route $route, Link $link): void
    {
        $first = $link->args[0]->value ?? null;
        $literal = $first === null ? null : $this->literal($env, $first);
        if ($literal?->kind === LiteralKind::Array) {
            foreach ($literal->items as [$key, $value]) {
                $parameter = $key?->toText();
                $pattern = $value->toText();
                if ($parameter !== null && $pattern !== null) {
                    $route->wheres[$parameter] = $pattern;
                }
            }

            return;
        }
        $parameter = $literal?->toText();
        $pattern = $this->string($env, $link->args[1]->value ?? null);
        if ($parameter === null || $pattern === null) {
            $route->computed[] = self::written($env, $link);
        } else {
            $route->wheres[$parameter] = $pattern;
        }
    }

    /** A modifier as written, every argument in full with its name or spread: `where('song', config('routes.song'))`. */
    private static function written(Env $env, Link $link): string
    {
        $args = [];
        foreach ($link->args as $arg) {
            $value = self::collapsed($env->written($arg->value));
            if ($arg->name !== null) {
                $args[] = "{$arg->name}: {$value}";
            } elseif ($arg->spread) {
                $args[] = "...{$value}";
            } else {
                $args[] = $value;
            }
        }

        return $link->name . '(' . implode(', ', $args) . ')';
    }

    /**
     * PHP source with each run of whitespace outside a quoted string made one space, so reformatting doesn't change it
     * and two strings that differ only in their spaces stay apart.
     */
    private static function collapsed(string $source): string
    {
        $out = '';
        $quote = null;
        $escaped = false;
        $space = false;
        foreach (Unicode::chars(Unicode::trim($source)) as $c) {
            if ($quote !== null) {
                $out .= $c;
                if ($escaped) {
                    $escaped = false;
                } elseif ($c === '\\') {
                    $escaped = true;
                } elseif ($c === $quote) {
                    $quote = null;
                }
                continue;
            }
            if (Unicode::isWhitespace($c)) {
                $space = true;
                continue;
            }
            if ($space) {
                $out .= ' ';
                $space = false;
            }
            if ($c === "'" || $c === '"') {
                $quote = $c;
            }
            $out .= $c;
        }

        return $out;
    }
}
