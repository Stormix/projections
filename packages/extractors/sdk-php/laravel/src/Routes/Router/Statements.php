<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Php\RootKind;
use GitHubNext\Projections\Laravel\Php\Stmt;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Routes\Group;

/**
 * Statements of a route file: expressions, `if` branches with their conditions, `foreach` over literal lists, includes,
 * and the calls that declare routes.
 *
 * @internal
 */
trait Statements
{
    /**
     * Runs the body of a file, function or callback: a `return` in it ends it, not what called it.
     *
     * @param list<Stmt> $statements
     */
    public function body(Env $env, array $statements, Group $group): void
    {
        $this->run($env, $statements, $group);
        $this->returned = false;
    }

    /**
     * Runs statements, up to a `return` reached unconditionally.
     *
     * @param list<Stmt> $statements
     */
    private function run(Env $env, array $statements, Group $group): void
    {
        foreach ($statements as $statement) {
            if ($this->returned) {
                return;
            }
            switch ($statement->kind) {
                case StmtKind::Expr:
                    if ($statement->expr !== null) {
                        $this->expr($env, $statement->expr, $group);
                    }
                    break;
                case StmtKind::Return:
                    // An arrow function's body, or a provider's `return $this->...`.
                    if ($statement->expr?->kind === ExprKind::Call) {
                        $this->expr($env, $statement->expr, $group);
                    }
                    $this->returned = true;

                    return;
                case StmtKind::If:
                    $this->conditional($env, $statement->branches, $statement->otherwise, $group);
                    break;
                case StmtKind::Loop:
                    $this->loop($env, $statement, $group);
                    break;
                case StmtKind::Block:
                case StmtKind::Try:
                    $this->run($env, $statement->body ?? [], $group);
                    break;
                case StmtKind::Unparsed:
                    $this->unresolvedStatement($env, $statement, (string) $statement->reason, $group);
                    break;
                default:
                    break;
            }
        }
    }

    /** A loop: a `foreach` over a literal list runs its body for each item; any other loop's routes are unresolved. */
    private function loop(Env $env, Stmt $statement, Group $group): void
    {
        if ($statement->keyword !== 'foreach') {
            $this->unresolvedStatement($env, $statement, "a loop's routes depend on its values", $group);

            return;
        }
        $header = $statement->header;
        $values = $header === [] ? null : $this->literal($env, $header[0]);
        if ($values?->kind !== LiteralKind::Array || count($header) < 2 || count($header) > 3) {
            $this->unresolvedStatement($env, $statement, "the loop's values are computed", $group);

            return;
        }
        $variable = static fn (Expr $expr): ?string => $expr->kind === ExprKind::Variable ? (string) $expr->value : null;
        [$key, $value] = count($header) === 3 ? [$variable($header[1]), $variable($header[2])] : [null, $variable($header[1])];
        foreach ($values->items as $index => [$itemKey, $item]) {
            if ($this->returned) {
                break;
            }
            if ($value !== null) {
                $env->variables[$value] = $item;
            }
            if ($key !== null) {
                $env->variables[$key] = $itemKey ?? Literal::number((string) $index);
            }
            $this->run($env, $statement->body ?? [], $group);
        }
    }

    /**
     * An `if`: a branch whose condition is a literal runs or not; otherwise every branch runs, its routes recorded with
     * the condition they are under.
     *
     * @param list<array{Expr, list<Stmt>}> $branches
     * @param ?list<Stmt> $otherwise
     */
    private function conditional(Env $env, array $branches, ?array $otherwise, Group $group): void
    {
        $previous = [];
        foreach ($branches as [$condition, $body]) {
            $under = clone $group;
            foreach ($previous as $earlier) {
                $under->conditions[] = "if !({$earlier})";
            }
            $literal = $this->literal($env, $condition);
            if ($literal?->kind === LiteralKind::Bool && $literal->value === true) {
                $this->run($env, $body, $under);

                return;
            } elseif ($literal?->kind === LiteralKind::Bool) {
                continue;
            }
            $text = $env->text($condition);
            $under->conditions[] = "if ({$text})";
            $this->run($env, $body, $under);
            // A `return` in a branch that may not run doesn't end what follows the `if`.
            $this->returned = false;
            $previous[] = $text;
        }
        if ($otherwise !== null) {
            $under = clone $group;
            foreach ($previous as $earlier) {
                $under->conditions[] = "if !({$earlier})";
            }
            $this->run($env, $otherwise, $under);
            if ($previous !== []) {
                $this->returned = false;
            }
        }
    }

    private function expr(Env $env, Expr $expr, Group $group): void
    {
        if ($expr->kind === ExprKind::Assign) {
            $this->assign($env, $expr, $group);
        } elseif ($expr->kind === ExprKind::Unary && (str_starts_with((string) $expr->op, 'require') || str_starts_with((string) $expr->op, 'include'))) {
            $path = $expr->operand === null ? null : $this->string($env, $expr->operand);
            if ($path === null) {
                $this->unresolved($env, $expr, "the included file's path is computed", $group);
            } else {
                $this->file($path, $group, true, $env, $expr);
            }
        } elseif ($expr->kind === ExprKind::Call) {
            $calls = Chain::of($expr);
            if ($calls === null) {
                $this->unresolved($env, $expr, 'not a route declaration', $group);
            } else {
                $this->call($env, $calls, $expr, $group);
            }
        } elseif ($expr->kind !== ExprKind::Closure && $expr->kind !== ExprKind::Other) {
            $this->unresolved($env, $expr, 'not a route declaration', $group);
        }
    }

    /** An assignment: a variable bound to a literal is known after it, and a call assigned runs. */
    private function assign(Env $env, Expr $expr, Group $group): void
    {
        $target = $expr->left;
        $value = $expr->right;
        if ($value === null) {
            return;
        }
        if ($target?->kind === ExprKind::Variable) {
            $literal = $this->literal($env, $value);
            if ($literal !== null) {
                $env->variables[(string) $target->value] = $literal;

                return;
            }
            unset($env->variables[(string) $target->value]);
        }
        if ($value->kind === ExprKind::Call) {
            $this->expr($env, $value, $group);
        }
    }

    private function call(Env $env, Chain $calls, Expr $expr, Group $group): void
    {
        $static = $calls->rootKind === RootKind::Static ? ltrim((string) $calls->root, '\\') : null;
        if ($calls->rootKind === RootKind::Static && $env->names->is((string) $calls->root, self::ROUTE)) {
            $this->routeChain($env, $calls, $expr, $group);
        } elseif ($calls->fromVariable('router')) {
            // A route file Laravel includes with `$router` in scope, or a provider's router.
            $this->routeChain($env, $calls, $expr, $group);
        } elseif ($calls->fromVariable('this') && count($calls->links) === 1) {
            $this->thisCall($env, $calls->links[0], $expr, $group);
        } elseif ($static !== null && (strcasecmp($static, 'Auth') === 0 || self::among($static, self::PACKAGES))) {
            $this->unresolved($env, $expr, "adds a package's routes, which aren't expanded", $group);
        } elseif ($static !== null && self::among($static, self::NOT_ROUTES)) {
            // What a provider configures besides routes: rate limiters, gates, views, its parent's boot.
        } else {
            $this->unresolved($env, $expr, 'not a route declaration', $group);
        }
    }

    /** A provider's `$this->...` call: its routes callback, a route file it loads, or a method of its own it runs. */
    private function thisCall(Env $env, \GitHubNext\Projections\Laravel\Php\Link $link, Expr $expr, Group $group): void
    {
        $name = strtolower($link->name);
        $first = $link->args[0]->value ?? null;
        if ($name === 'routes') {
            // A provider's `$this->routes(function () { ... })`.
            if ($first?->kind === ExprKind::Closure && $first->function !== null) {
                $this->body($env, $first->function->body, $group);
            } else {
                $this->unresolved($env, $expr, "the routes callback isn't a closure", $group);
            }
        } elseif ($name === 'loadroutesfrom') {
            $path = $this->string($env, $first);
            if ($path === null) {
                $this->unresolved($env, $expr, "the route file's path is computed", $group);
            } else {
                $this->file($path, $group, true, $env, $expr);
            }
        } elseif ($link->args === [] && $this->method($env, $name, $group)) {
            // A method of the provider's own, run.
        } else {
            $this->unresolved($env, $expr, "calls a method Projections doesn't follow", $group);
        }
    }

    /**
     * Whether `class` is one of `classes`, without case.
     *
     * @param list<string> $classes
     */
    private static function among(string $class, array $classes): bool
    {
        foreach ($classes as $candidate) {
            if (strcasecmp($class, $candidate) === 0) {
                return true;
            }
        }

        return false;
    }

    /**
     * A list attribute's values: `middleware('auth')`, `middleware(['auth', 'verified'])`; listed as unresolved when
     * they're computed.
     *
     * @return list<string>|null
     */
    private function list(Env $env, \GitHubNext\Projections\Laravel\Php\Link $link, Expr $expr, Group $group, string $what): ?array
    {
        $values = $this->strings($env, $link);
        if ($values === null) {
            $this->unresolved($env, $expr, "the {$what} is computed", $group);
        }

        return $values;
    }
}
