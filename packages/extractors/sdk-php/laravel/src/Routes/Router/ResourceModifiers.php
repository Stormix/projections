<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Routes\Group;
use GitHubNext\Projections\Laravel\Routes\Resource;
use GitHubNext\Projections\Laravel\Routes\ResourceNames;

/**
 * A resource's options array and the modifiers chained after it.
 *
 * @internal
 */
trait ResourceModifiers
{
    /** A resource's options array: `['only' => [...], 'names' => [...], 'parameters' => [...]]`. */
    private function resourceOptions(Env $env, Resource $resource, Expr $options, Expr $expr, Group $group): void
    {
        $literal = $this->literal($env, $options);
        if ($literal === null) {
            $this->unresolved($env, $expr, "the resource's options are computed", $group);

            return;
        }
        $only = $literal->get('only')?->strings();
        if ($only !== null) {
            $resource->only = $only;
        }
        $except = $literal->get('except')?->strings();
        if ($except !== null) {
            $resource->except = $except;
        }
        $names = $literal->get('names');
        if ($names !== null) {
            $resource->names = self::namesOf($names);
        }
        self::pairs($literal->get('parameters'), $resource->parameters);
        array_push($resource->middleware, ...($literal->get('middleware')?->strings() ?? []));
        $shallow = $literal->get('shallow');
        if ($shallow?->kind === LiteralKind::Bool && $shallow->value === true) {
            $resource->shallow = true;
        }
    }

    /**
     * Each key and value of `literal`, an array, as text, into `into`: whether it is an array.
     *
     * @param array<array-key, string> $into
     */
    private static function pairs(?Literal $literal, array &$into): bool
    {
        if ($literal?->kind !== LiteralKind::Array) {
            return false;
        }
        foreach ($literal->items as [$key, $value]) {
            $name = $key?->toText();
            $text = $value->toText();
            if ($name !== null && $text !== null) {
                $into[$name] = $text;
            }
        }

        return true;
    }

    /**
     * The modifiers chained after a resource: `->only()`, `->except()`, `->names()`, `->parameters()`, ...
     *
     * @param list<Link> $links
     */
    private function modifyResource(Env $env, Resource $resource, array $links, Group $group): void
    {
        foreach ($links as $link) {
            $method = strtolower($link->name);
            $first = $link->args[0]->value ?? null;
            $second = $link->args[1]->value ?? null;
            $strings = $this->strings($env, $link);
            if ($method === 'scoped') {
                if ($first !== null && !self::pairs($this->literal($env, $first), $resource->scoped)) {
                    $this->unresolved($env, $link->expr, 'the scoped fields are computed', $group);

                    return;
                }
                $resource->options[] = 'scopeBindings';
                $applied = true;
            } else {
                $applied = $this->resourceModifier($env, $resource, $method, $first, $second, $strings);
            }
            if ($applied === null) {
                $this->unresolved($env, $link->expr, "a resource modifier Projections doesn't apply", $group);
            } elseif (!$applied) {
                $this->unresolved($env, $link->expr, "the resource modifier's arguments are computed", $group);
            }
        }
    }

    /**
     * A resource modifier other than `scoped`: whether its arguments could be read, or null when it isn't one this
     * applies.
     *
     * @param list<string>|null $strings each argument's strings
     */
    private function resourceModifier(Env $env, Resource $resource, string $method, ?Expr $first, ?Expr $second, ?array $strings): ?bool
    {
        switch ($method) {
            case 'only':
                $resource->only = $strings ?? $resource->only;

                return $strings !== null;
            case 'except':
                $resource->except = $strings ?? $resource->except;

                return $strings !== null;
            case 'middleware':
                array_push($resource->middleware, ...($strings ?? []));

                return $strings !== null;
            case 'withoutmiddleware':
                array_push($resource->withoutMiddleware, ...($strings ?? []));

                return $strings !== null;
            case 'middlewarefor':
            case 'withoutmiddlewarefor':
                $actions = $first === null ? null : $this->literal($env, $first)?->strings();
                $middleware = $second === null ? null : $this->literal($env, $second)?->strings();
                if ($actions === null || $middleware === null) {
                    return false;
                } elseif ($method === 'middlewarefor') {
                    $resource->middlewareFor[] = [$actions, $middleware];
                } else {
                    $resource->withoutMiddlewareFor[] = [$actions, $middleware];
                }

                return true;
            case 'names':
                $names = $first === null ? null : $this->literal($env, $first);
                if ($names !== null) {
                    $resource->names = self::namesOf($names);
                }

                return $names !== null;
            case 'name':
                $action = $this->string($env, $first);
                $name = $this->string($env, $second);
                if ($action === null || $name === null) {
                    return false;
                }
                $each = $resource->names->each ?? [];
                $each[$action] = $name;
                $resource->names = ResourceNames::each($each);

                return true;
            case 'parameters':
                return self::pairs($first === null ? null : $this->literal($env, $first), $resource->parameters);
            case 'parameter':
                $name = $this->string($env, $first);
                $parameter = $this->string($env, $second);
                if ($name === null || $parameter === null) {
                    return false;
                }
                $resource->parameters[$name] = $parameter;

                return true;
            case 'where':
                return self::pairs($first === null ? null : $this->literal($env, $first), $resource->wheres);
            case 'shallow':
                $resource->shallow = $first === null || !($this->literal($env, $first)?->isFalse() ?? false);

                return true;
            case 'creatable':
                $resource->creatable = true;

                return true;
            case 'destroyable':
                $resource->destroyable = true;

                return true;
            case 'withtrashed':
            case 'missing':
                $resource->options[] = $method === 'withtrashed' ? 'withTrashed' : 'missing';

                return true;
            default:
                return null;
        }
    }
}
