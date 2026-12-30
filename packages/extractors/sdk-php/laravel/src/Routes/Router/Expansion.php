<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\CannotExpandException;
use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\MacroCall;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Parser;
use GitHubNext\Projections\Laravel\Php\SyntaxException;
use GitHubNext\Projections\Laravel\Routes\Group;

/**
 * A team's `Route::macro`s: a call to one is read as the PHP its macro expands to, in the call's group.
 *
 * @internal
 */
trait Expansion
{
    /**
     * Reads what `macro` expands `link`'s call to, in `group` (the call's own group with the attributes chained before
     * it). The routes it declares, and what it can't expand, are at the call's line.
     */
    private function expand(Env $env, Macro $macro, Link $link, Expr $expr, Group $group): void
    {
        foreach ($link->args as $arg) {
            if ($arg->spread) {
                $this->unresolved($env, $expr, "spreads its arguments, so its macro can't tell which is which", $group);

                return;
            }
        }
        $call = new MacroCall(
            $link->name,
            array_map(static fn ($arg): string => $env->written($arg->value), $link->args),
            array_map(static fn ($arg): ?string => $arg->name, $link->args),
            array_map(fn ($arg) => $this->literal($env, $arg->value), $link->args),
        );
        try {
            $source = $macro->expand($call);
        } catch (CannotExpandException $reason) {
            $this->unresolved($env, $expr, $reason->getMessage(), $group);

            return;
        }
        try {
            $statements = Parser::parse($source, $env->path);
        } catch (SyntaxException $error) {
            $this->unresolved($env, $expr, "its macro's PHP Projections can't read: {$error->getMessage()}", $group);

            return;
        }
        if ($this->depth >= self::MAX_DEPTH) {
            $this->unresolved($env, $expr, 'the macro expands to itself', $group);

            return;
        }
        $expanded = new Env($env->path, $source, $env->names, $env->variables, $env->properties, $env->methods);
        $routes = count($this->out->routes);
        $listed = count($this->out->unresolved);
        $this->depth++;
        $this->body($expanded, $statements, $group);
        $this->depth--;
        foreach (array_slice($this->out->routes, $routes) as $route) {
            $route->line = $expr->line;
        }
        foreach (array_slice($this->out->unresolved, $listed) as $unresolved) {
            $unresolved->line = $expr->line;
        }
    }
}
