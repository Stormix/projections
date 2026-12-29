<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Migration;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Schema\Blueprint\Blueprint;
use GitHubNext\Projections\Laravel\Schema\Numbers;
use GitHubNext\Projections\Laravel\Schema\State;

/**
 * The `Schema` facade's operations: creating, changing, dropping and renaming tables.
 *
 * @internal
 */
trait Facade
{
    /** The schema builder's methods that ask what the schema has, or change no table. */
    private const array QUIET = [
        'disableforeignkeyconstraints', 'enableforeignkeyconstraints', 'hastable', 'hascolumn', 'hascolumns', 'hasindex',
        'getcolumns', 'getcolumnlisting', 'getindexes', 'gettables',
    ];

    /** The largest `Schema::defaultStringLength()` Projections reads, an unsigned 32-bit integer's. */
    private const int MAX_STRING_LENGTH = 4294967295;

    /** Applies the `Schema` facade's call `link`, made on `connection`, which `expr` is. */
    private function schema(State $state, string $connection, Link $link, Expr $expr): void
    {
        $origin = $this->origin($expr->line);
        $method = strtolower($link->name);
        if ($method === 'create' || $method === 'table') {
            $args = Chain::bind($link->args, ['table', 'callback']);
            if ($args === null) {
                $this->unresolved($state, $expr, 'its arguments are spread');

                return;
            }
            $name = $this->string($args[0]);
            if ($name === null) {
                $this->unresolved($state, $expr, 'the table name is computed');

                return;
            }
            $callback = self::callback($args[1]);
            if ($callback === null || $callback[1] === null) {
                $this->unresolved($state, $expr, "the Blueprint callback isn't a closure");

                return;
            }
            Blueprint::apply($this, $state, $connection, $name, $method === 'create', $callback[0], $callback[1], $origin);
        } elseif ($method === 'drop' || $method === 'dropifexists') {
            $name = $this->string(Chain::bind($link->args, ['table'])[0] ?? null);
            if ($name === null) {
                $this->unresolved($state, $expr, 'the table name is computed');
            } else {
                $state->drop($connection, $name, $method === 'dropifexists', $origin);
            }
        } elseif ($method === 'rename') {
            $args = Chain::bind($link->args, ['from', 'to']) ?? [];
            [$from, $to] = [$this->string($args[0] ?? null), $this->string($args[1] ?? null)];
            if ($from === null || $to === null) {
                $this->unresolved($state, $expr, 'the table name is computed');
            } else {
                $state->rename($connection, $from, $to, $origin);
            }
        } elseif ($method === 'dropcolumns') {
            $args = Chain::bind($link->args, ['table', 'columns']) ?? [];
            [$name, $columns] = [$this->string($args[0] ?? null), $this->strings($args[1] ?? null)];
            if ($name === null || $columns === null) {
                $this->unresolved($state, $expr, 'the table or column names are computed');

                return;
            }
            $table = $state->tableForChange($connection, $name, $origin);
            foreach ($columns as $column) {
                $table->dropColumn($column);
            }
        } elseif ($method === 'withoutforeignkeyconstraints') {
            $callback = self::callback($link->args[0]->value ?? null);
            if ($callback === null) {
                $this->unresolved($state, $expr, "the callback isn't a closure");
            } else {
                // A `return` in the callback ends only the callback.
                $this->run($state, $callback[0]->body);
            }
        } elseif ($method === 'defaultstringlength') {
            $length = self::length($this->string($link->args[0]->value ?? null));
            if ($length === null) {
                $this->unresolved($state, $expr, 'the length is computed');
            } else {
                $state->stringLength = $length;
            }
        } elseif (!in_array($method, self::QUIET, true)) {
            $this->unresolved($state, $expr, "a Schema builder method Projections doesn't apply");
        }
    }

    /** `text` as `Schema::defaultStringLength()`'s length: an unsigned 32-bit integer, as Rust reads one. */
    private static function length(?string $text): ?int
    {
        if ($text === null || preg_match('/^\+?[0-9]+$/D', $text) !== 1) {
            return null;
        }
        $length = Numbers::integer($text);

        return $length !== null && $length <= self::MAX_STRING_LENGTH ? $length : null;
    }
}
