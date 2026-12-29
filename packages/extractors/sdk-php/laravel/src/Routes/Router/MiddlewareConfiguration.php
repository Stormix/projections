<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\FunctionNode;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Routes\Group;

/**
 * The middleware an application configures, kept visible so a change to it shows: Laravel 11's
 * `withMiddleware(function (Middleware $middleware) { ... })` in `bootstrap/app.php`, and the `$middleware`,
 * `$middlewareGroups` and `$middlewareAliases` of an older application's `app/Http/Kernel.php`.
 *
 * @internal
 */
final class MiddlewareConfiguration
{
    /** A group's changes `web(...)` and `api(...)` take, in the order of their parameters. */
    private const array CHANGES = ['append', 'prepend', 'remove', 'replace'];

    /** What each group method does to a group's members, as its entries say. */
    private const array GROUP_VERBS = ['group' => '', 'appendtogroup' => 'append ', 'prependtogroup' => 'prepend ', 'removefromgroup' => 'remove '];

    private function __construct() {}

    /** `expr`'s function, when it is a closure. */
    public static function closure(?Expr $expr): ?FunctionNode
    {
        return $expr?->kind === ExprKind::Closure ? $expr->function : null;
    }

    /** Laravel 11's `withMiddleware` callback: `$middleware->web(append: [...])`, `->alias([...])`, `->append(...)`. */
    public static function configure(Router $router, Env $env, FunctionNode $function): void
    {
        $variable = $function->params[0]->name ?? null;
        if ($variable === null) {
            return;
        }
        $group = new Group();
        foreach ($function->body as $statement) {
            if ($statement->kind !== StmtKind::Expr || $statement->expr === null) {
                continue;
            }
            $calls = Chain::of($statement->expr);
            if ($calls === null || !$calls->fromVariable($variable)) {
                $router->unresolved($env, $statement->expr, 'not a middleware configuration', $group);
                continue;
            }
            foreach ($calls->links as $link) {
                self::link($router, $env, $link, $group);
            }
        }
    }

    /** One call of a `withMiddleware` chain. */
    private static function link(Router $router, Env $env, Link $link, Group $group): void
    {
        $method = strtolower($link->name);
        $positional = [];
        foreach ($link->args as $arg) {
            if ($arg->name === null) {
                $positional[] = $router->literal($env, $arg->value);
            }
        }
        $line = $link->expr->line;
        if ($method === 'web' || $method === 'api') {
            $router->out->middleware->add('group', $method, self::changes($router, $env, $link, $group), $env->path, $line);
        } elseif (array_key_exists($method, self::GROUP_VERBS)) {
            $name = ($positional[0] ?? null)?->toText();
            $values = ($positional[1] ?? null)?->strings();
            if ($name === null || $values === null) {
                $router->unresolved($env, $link->expr, 'the middleware group is computed', $group);

                return;
            }
            $verb = self::GROUP_VERBS[$method];
            $router->out->middleware->add('group', $name, array_map(static fn (string $value): string => "{$verb}{$value}", $values), $env->path, $line);
        } elseif ($method === 'alias') {
            $aliases = $positional[0] ?? null;
            if ($aliases?->kind !== LiteralKind::Array) {
                $router->unresolved($env, $link->expr, 'the aliases are computed', $group);

                return;
            }
            foreach ($aliases->items as [$alias, $class]) {
                $name = $alias?->toText();
                $text = $class->toText();
                if ($name !== null && $text !== null) {
                    $router->out->middleware->add('alias', $name, [$text], $env->path, $line);
                }
            }
        } elseif (in_array($method, ['append', 'prepend', 'remove', 'use'], true)) {
            $values = ($positional[0] ?? null)?->strings();
            if ($values === null) {
                $router->unresolved($env, $link->expr, 'the middleware is computed', $group);

                return;
            }
            $router->out->middleware->add('global', 'global', array_map(static fn (string $value): string => "{$method} {$value}", $values), $env->path, $line);
        } else {
            // Settings of the default middleware (`validateCsrfTokens(except: [...])`, `statefulApi()`,
            // `trustProxies(at: '*')`): recorded as written.
            $arguments = array_map(static fn ($arg): string => $arg->name === null ? $env->text($arg->value) : "{$arg->name}: {$env->text($arg->value)}", $link->args);
            $router->out->middleware->add('setting', $link->name, [implode(', ', $arguments)], $env->path, $line);
        }
    }

    /**
     * `web(append: ..., prepend: ..., remove: ..., replace: [...])`'s changes, each as an entry.
     *
     * @return list<string>
     */
    private static function changes(Router $router, Env $env, Link $link, Group $group): array
    {
        $entries = [];
        foreach (self::CHANGES as $index => $change) {
            $value = null;
            foreach ($link->args as $arg) {
                if ($arg->name === $change) {
                    $value = $arg->value;
                    break;
                }
            }
            if ($value === null && isset($link->args[$index]) && $link->args[$index]->name === null) {
                $value = $link->args[$index]->value;
            }
            if ($value === null) {
                continue;
            }
            $literal = $router->literal($env, $value);
            if ($literal === null) {
                $router->unresolved($env, $link->expr, 'the middleware is computed', $group);
            } elseif ($literal->kind === LiteralKind::Array && $change === 'replace') {
                foreach ($literal->items as [$from, $to]) {
                    $entries[] = 'replace ' . ($from?->toText() ?? '') . ' with ' . ($to->toText() ?? '');
                }
            } else {
                foreach ($literal->strings() ?? [] as $item) {
                    $entries[] = "{$change} {$item}";
                }
            }
        }

        return $entries;
    }

    /**
     * An `app/Http/Kernel.php`'s middleware properties, each declared at the line `lines` gives it.
     *
     * @param array<string, Literal> $properties
     * @param array<string, int> $lines
     */
    public static function kernel(Router $router, Env $env, array $properties, array $lines): void
    {
        $line = static fn (string $name): int => $lines[$name] ?? 1;
        $global = ($properties['middleware'] ?? null)?->strings();
        if ($global !== null) {
            $router->out->middleware->add('global', 'global', $global, $env->path, $line('middleware'));
        }
        $groups = $properties['middlewareGroups'] ?? null;
        if ($groups?->kind === LiteralKind::Array) {
            foreach ($groups->items as [$name, $members]) {
                $text = $name?->toText();
                $listed = $members->strings();
                if ($text !== null && $listed !== null) {
                    $router->out->middleware->add('group', $text, $listed, $env->path, $line('middlewareGroups'));
                }
            }
        }
        foreach (['middlewareAliases', 'routeMiddleware'] as $property) {
            $aliases = $properties[$property] ?? null;
            if ($aliases?->kind !== LiteralKind::Array) {
                continue;
            }
            foreach ($aliases->items as [$alias, $class]) {
                $text = $alias?->toText();
                $value = $class->toText();
                if ($text !== null && $value !== null) {
                    $router->out->middleware->add('alias', $text, [$value], $env->path, $line($property));
                }
            }
        }
        $priority = ($properties['middlewarePriority'] ?? null)?->strings();
        if ($priority !== null) {
            $router->out->middleware->add('setting', 'priority', $priority, $env->path, $line('middlewarePriority'));
        }
    }
}
