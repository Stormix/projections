<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Migration;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Php\RootKind;
use GitHubNext\Projections\Laravel\Schema\Index;
use GitHubNext\Projections\Laravel\Schema\State;
use GitHubNext\Projections\Laravel\Schema\Table;

/**
 * Conditions on what the schema has, and which `Schema` facade calls a chain is.
 *
 * @internal
 */
trait Conditions
{
    /** The parameters of each `Schema` condition, as Laravel's schema builder names them, for binding named arguments. */
    private const array CONDITION_PARAMS = [
        'hastable' => ['table'],
        'hascolumn' => ['table', 'column'],
        'hascolumns' => ['table', 'columns'],
        'hasindex' => ['table', 'index', 'type'],
    ];

    /**
     * Whether a condition holds, when it only asks what the schema has: `Schema::hasTable`, `hasColumn`, `hasColumns`
     * and `hasIndex`, negated and combined with `!`, `&&` and `||`, and `true` and `false`; null when it asks more. In a
     * Blueprint callback that changes a table, `current` is that table as it was before the callback.
     */
    public function condition(State $state, ?Table $current, Expr $expr): ?bool
    {
        if ($expr->kind === ExprKind::Unary && $expr->op === '!' && $expr->operand !== null) {
            $operand = $this->condition($state, $current, $expr->operand);

            return $operand === null ? null : !$operand;
        } elseif ($expr->kind === ExprKind::Binary && $expr->left !== null && $expr->right !== null) {
            [$left, $right] = [$this->condition($state, $current, $expr->left), $this->condition($state, $current, $expr->right)];

            return match (strtolower((string) $expr->op)) {
                '&&', 'and' => $left === false || $right === false ? false : ($left === true && $right === true ? true : null),
                '||', 'or' => $left === true || $right === true ? true : ($left === false && $right === false ? false : null),
                default => null,
            };
        } elseif ($expr->kind === ExprKind::Name) {
            $literal = $this->literal($expr);

            return $literal?->kind === LiteralKind::Bool ? (bool) $literal->value : null;
        } elseif ($expr->kind !== ExprKind::Call) {
            return null;
        }
        $chain = Chain::of($expr);
        $call = $chain === null ? null : $this->schemaCall($chain);
        if ($call === null) {
            return null;
        }
        [$connection, $link] = $call;
        $method = strtolower($link->name);
        $params = self::CONDITION_PARAMS[$method] ?? null;
        $args = $params === null ? null : Chain::bind($link->args, $params);
        $name = $args === null ? null : $this->string($args[0]);
        if ($name === null) {
            return null;
        }
        $table = $current !== null && $current->connection === $connection && strcasecmp($current->name, $name) === 0 ? $current : $state->table($connection, $name);

        return $this->asks($method, $args, $table);
    }

    /**
     * What the condition `method`, with its bound `args`, says of `table` (null when it doesn't exist).
     *
     * @param list<?Expr> $args
     */
    private function asks(string $method, array $args, ?Table $table): ?bool
    {
        if ($method === 'hastable') {
            return $table !== null;
        } elseif ($method === 'hascolumn') {
            $column = $this->string($args[1]);

            return $column === null ? null : $table?->column($column) !== null;
        } elseif ($method === 'hascolumns') {
            $columns = $this->strings($args[1]);
            if ($columns === null) {
                return null;
            }

            return $table !== null && array_filter($columns, static fn (string $column): bool => $table->column($column) === null) === [];
        }
        $index = $args[1] === null ? null : $this->literal($args[1]);
        if ($index === null) {
            return null;
        }
        $kind = null;
        if ($args[2] !== null) {
            $kind = $this->string($args[2]);
            if ($kind === null) {
                return null;
            }
            $kind = strtolower($kind);
        }

        return $table === null ? false : self::hasIndex($table, $index, $kind);
    }

    /**
     * `Schema::hasIndex`: whether the table has an index of the name, or over exactly the columns, `index` gives, of
     * the type `kind` names when it names one; null when only the database knows the type.
     */
    private static function hasIndex(Table $table, Literal $index, ?string $kind): ?bool
    {
        $candidates = [];
        $type = static fn (Index $found): ?bool => $kind === null ? true : self::ofType($found, $kind);
        if ($index->kind === LiteralKind::Array) {
            $columns = $index->strings();
            if ($columns === null) {
                return null;
            }
            foreach ($table->indexes as $found) {
                if ($found->columns === $columns) {
                    $candidates[] = $type($found);
                }
            }
            // A key Laravel makes of an auto-incrementing column is the table's primary key, as the database lists it.
            $explicit = array_filter($table->indexes, static fn (Index $found): bool => $found->kind === 'primary') !== [];
            if (!$explicit && $table->primaryKey() === $columns && $columns !== []) {
                $candidates[] = $kind === null ? true : in_array($kind, ['primary', 'unique'], true);
            }
        } else {
            $name = $index->toText();
            if ($name === null) {
                return null;
            }
            foreach ($table->indexes as $found) {
                if (strcasecmp($found->name, $name) === 0) {
                    $candidates[] = $type($found);
                }
            }
        }
        if (in_array(true, $candidates, true)) {
            return true;
        }

        return in_array(null, $candidates, true) ? null : false;
    }

    /**
     * Whether an index is of the type `hasIndex`'s third argument names, as Laravel compares them: `primary` and
     * `unique` by what the key is (a primary key is unique), any other by the index's type: `fulltext`, `spatial`, or
     * the algorithm it was created with. Null for an algorithm the migration leaves to the database.
     */
    private static function ofType(Index $index, string $kind): ?bool
    {
        if ($kind === 'primary') {
            return $index->kind === 'primary';
        } elseif ($kind === 'unique') {
            return $index->kind === 'primary' || $index->kind === 'unique';
        } elseif ($kind === 'fulltext' || $kind === 'spatial') {
            return $index->kind === $kind;
        }
        $created = $index->options['algorithm'] ?? null;

        return is_string($created) ? strcasecmp($created, $kind) === 0 : null;
    }

    /**
     * The connection a `Schema` facade call is made on and its operation: `Schema::create(...)` or
     * `Schema::connection('analytics')->create(...)`.
     *
     * @return array{string, Link}|null
     */
    private function schemaCall(Chain $chain): ?array
    {
        if ($chain->rootKind !== RootKind::Static || !$this->names->is((string) $chain->root, self::SCHEMA)) {
            return null;
        } elseif (count($chain->links) === 1) {
            return [$this->connection, $chain->links[0]];
        } elseif (count($chain->links) === 2 && strcasecmp($chain->links[0]->name, 'connection') === 0) {
            $args = Chain::bind($chain->links[0]->args, ['name']);
            $name = $args === null ? null : $this->string($args[0]);

            return $name === null ? null : [$name, $chain->links[1]];
        }

        return null;
    }
}
