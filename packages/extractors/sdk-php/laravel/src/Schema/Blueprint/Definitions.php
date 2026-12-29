<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Blueprint;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Schema\Added;
use GitHubNext\Projections\Laravel\Schema\Column;
use GitHubNext\Projections\Laravel\Schema\Columns;
use GitHubNext\Projections\Laravel\Schema\ForeignKey;
use GitHubNext\Projections\Laravel\Schema\Index;
use GitHubNext\Projections\Laravel\Schema\Migration\Reader;
use GitHubNext\Projections\Laravel\Schema\Numbers;
use GitHubNext\Projections\Laravel\Schema\Origin;
use GitHubNext\Projections\Laravel\Schema\State;
use GitHubNext\Projections\Laravel\Schema\Table;
use GitHubNext\Projections\Laravel\Str;

/**
 * Column definitions: a column method's arguments, the modifiers chained after it, and the indexes and foreign key they
 * add.
 *
 * @internal
 */
trait Definitions
{
    /** The kind of index each index modifier makes, by lowercase name. */
    private const array MODIFIER_INDEXES = ['spatialindex' => 'spatial', 'primary' => 'primary', 'unique' => 'unique', 'fulltext' => 'fulltext', 'index' => 'index'];

    /** The option each modifier that records one sets, by lowercase name. */
    private const array MODIFIER_OPTIONS = [
        'comment' => 'comment', 'charset' => 'charset', 'collation' => 'collation', 'virtualas' => 'virtualAs',
        'storedas' => 'storedAs', 'generatedas' => 'generatedAs', 'from' => 'from', 'startingvalue' => 'from', 'srid' => 'srid',
    ];

    /** Each foreign key modifier that sets an action, by lowercase name: whether it is the delete action, and which. */
    private const array ACTIONS = [
        'cascadeondelete' => [true, 'cascade'], 'restrictondelete' => [true, 'restrict'], 'nullondelete' => [true, 'set null'],
        'noactionondelete' => [true, 'no action'], 'cascadeonupdate' => [false, 'cascade'], 'restrictonupdate' => [false, 'restrict'],
        'nullonupdate' => [false, 'set null'], 'noactiononupdate' => [false, 'no action'],
    ];

    /**
     * A column method's columns, with the modifiers chained after it, added to `table`.
     *
     * @param list<Link> $links
     * @param list<string> $params
     */
    private static function column(Reader $reader, State $state, Table $table, array $links, array $params, Expr $expr, Origin $origin): void
    {
        $bound = Chain::bind($links[0]->args, $params);
        if ($bound === null) {
            $reader->unresolved($state, $expr, 'its arguments are spread or misnamed');

            return;
        }
        $args = [];
        foreach ($bound as $value) {
            if (!self::argument($reader, $value, $arg)) {
                $reader->unresolved($state, $expr, 'an argument is computed');

                return;
            }
            $args[] = $arg;
        }
        $added = Columns::added(strtolower($links[0]->name), $args, $state->stringLength ?? Columns::STRING_LENGTH, $origin);
        if (is_string($added)) {
            $reader->unresolved($state, $expr, $added);

            return;
        }
        $modified = new Modified($added, $table->name);
        foreach (array_slice($links, 1) as $link) {
            self::modify($reader, $state, $table, $link, $modified, $origin);
        }
        self::place($state, $table, $modified, $origin);
    }

    /** Applies the modifier `link` to what a column method adds. */
    private static function modify(Reader $reader, State $state, Table $table, Link $link, Modified $modified, Origin $origin): void
    {
        $modifier = strtolower($link->name);
        $value = $link->args[0]->value ?? null;
        $flag = static fn (): bool => $value === null || !($reader->literal($value)?->isFalse() ?? false);
        $each = static function (callable $change) use ($modified): void {
            foreach ($modified->columns as $column) {
                $change($column);
            }
        };
        // A foreign key's own modifiers follow the call that made it.
        if ($modified->key !== null && self::keyModifiers($reader, $modified->key, [$link]) === null) {
            return;
        }
        if ($modifier === 'nullable') {
            $nullable = $flag();
            $each(static fn (Column $column) => $column->nullable = $nullable);
        } elseif ($modifier === 'default') {
            if ($value !== null) {
                [$default, $expression] = self::defaultValue($reader, $value);
                $each(static function (Column $column) use ($default, $expression): void {
                    [$column->hasDefault, $column->default] = [true, $default];
                    if ($expression) {
                        $column->options['defaultExpression'] = true;
                    }
                });
            }
        } elseif ($modifier === 'unsigned') {
            $each(static fn (Column $column) => $column->unsigned = true);
        } elseif ($modifier === 'autoincrement') {
            $each(static fn (Column $column) => $column->autoIncrement = true);
        } elseif ($modifier === 'usecurrent') {
            $each(static function (Column $column): void {
                [$column->hasDefault, $column->default] = [true, 'CURRENT_TIMESTAMP'];
                $column->options['defaultExpression'] = true;
            });
        } elseif ($modifier === 'usecurrentonupdate') {
            $each(static fn (Column $column) => $column->options['onUpdate'] = 'CURRENT_TIMESTAMP');
        } elseif ($modifier === 'change') {
            $modified->change = true;
        } elseif ($modifier === 'after') {
            $modified->after = $reader->string($value);
        } elseif ($modifier === 'first') {
            $modified->first = true;
        } elseif (isset(self::MODIFIER_INDEXES[$modifier])) {
            if ($flag()) {
                $name = $value === null ? null : $reader->literal($value);
                $modified->indexes[] = [self::MODIFIER_INDEXES[$modifier], $name?->kind === LiteralKind::String ? $name->asString() : null];
            }
        } elseif (isset(self::MODIFIER_OPTIONS[$modifier])) {
            $shown = $value === null ? null : $reader->string($value) ?? $reader->text($value);
            $each(static fn (Column $column) => $column->options[self::MODIFIER_OPTIONS[$modifier]] = $shown);
        } elseif (in_array($modifier, ['invisible', 'always', 'persisted'], true)) {
            $each(static fn (Column $column) => $column->options[$modifier] = true);
        } elseif ($modifier === 'type') {
            $kind = $reader->string($value);
            if ($kind === null) {
                $reader->unresolved($state, $link->expr, 'the column type is computed');
            } else {
                $each(static function (Column $column) use ($kind): void {
                    [$column->kind, $column->arguments] = [$kind, []];
                });
            }
        } elseif ($modifier === 'constrained' && $modified->added->foreignId) {
            self::constrained($reader, $state, $table, $link, $modified, $origin);
        } elseif ($modifier === 'references' && $modified->added->foreignId) {
            $made = new ForeignKey(State::indexName($modified->tableName, [$modified->name], 'foreign'), [$modified->name], null, [], $origin);
            $failed = self::keyModifiers($reader, $made, [$link]);
            if ($failed === null) {
                $modified->key = $made;
            } else {
                $reader->unresolved($state, $link->expr, $failed);
            }
        } else {
            $reader->unresolved($state, $link->expr, "a column modifier Projections doesn't apply");
        }
    }

    /** `constrained()`: the foreign key a foreign ID's column makes, to the table it names or its column implies. */
    private static function constrained(Reader $reader, State $state, Table $table, Link $link, Modified $modified, Origin $origin): void
    {
        $args = Chain::bind($link->args, ['table', 'column', 'indexName']) ?? [];
        $references = $reader->string($args[1] ?? null) ?? 'id';
        if (($args[0] ?? null) !== null) {
            $on = $reader->string($args[0]);
            if ($on === null) {
                $reader->unresolved($state, $link->expr, 'the referenced table is computed');

                return;
            }
        } else {
            $on = $modified->added->modelTable ?? self::constrainedTable($modified->name, $references);
        }
        $name = $reader->string($args[2] ?? null) ?? State::indexName($modified->tableName, [$modified->name], 'foreign');
        $modified->key = new ForeignKey($name, [$modified->name], $on, [$references], $origin);
    }

    /** Adds what a column method made, as its modifiers say: its columns, placed or changed, its indexes and its key. */
    private static function place(State $state, Table $table, Modified $modified, Origin $origin): void
    {
        $after = $modified->after;
        foreach ($modified->columns as $column) {
            if (!$modified->change) {
                $table->addColumn(clone $column, $after, $modified->first);
                // Columns added together stay in order after the first.
                if ($after !== null) {
                    $after = $column->name;
                }
                continue;
            }
            $replaced = false;
            foreach ($table->columns as $position => $existing) {
                if (strcasecmp($existing->name, $column->name) === 0) {
                    $table->columns[$position] = $column;
                    $replaced = true;
                    break;
                }
            }
            if (!$replaced) {
                $state->notes[] = "{$origin->source}:{$origin->line} changes column {$column->name} of {$table->name}, which doesn't have it";
                $table->addColumn($column, $after, $modified->first);
            }
        }
        $index = $modified->added->index;
        if ($index !== null) {
            [$columns, $name] = $index;
            $table->addIndex(new Index('index', $name ?? State::indexName($table->name, $columns, 'index'), $columns, [], $origin));
        }
        $columns = $index === null ? [$modified->name] : $index[0];
        foreach ($modified->indexes as [$kind, $name]) {
            $suffix = $kind === 'spatial' ? 'spatialindex' : $kind;
            $table->addIndex(new Index($kind, $name ?? State::indexName($table->name, $columns, $suffix), $columns, [], $origin));
        }
        if ($modified->key !== null) {
            $table->addForeignKey($modified->key);
        }
    }

    /**
     * Applies a foreign key's chained calls: `references`, `on`, `onDelete`, `cascadeOnDelete` and the like; why one
     * can't apply, or null.
     *
     * @param list<Link> $links
     */
    private static function keyModifiers(Reader $reader, ForeignKey $key, array $links): ?string
    {
        foreach ($links as $link) {
            $name = strtolower($link->name);
            $value = $link->args[0]->value ?? null;
            if ($name === 'references') {
                $references = $reader->strings($value);
                if ($references === null) {
                    return 'the referenced columns are computed';
                }
                $key->references = $references;
            } elseif ($name === 'on' || $name === 'ondelete' || $name === 'onupdate') {
                $text = $reader->string($value);
                if ($text === null) {
                    return match ($name) {
                        'on' => 'the referenced table is computed',
                        'ondelete' => 'the delete action is computed',
                        default => 'the update action is computed',
                    };
                }
                match ($name) {
                    'on' => $key->on = $text,
                    'ondelete' => $key->onDelete = $text,
                    default => $key->onUpdate = $text,
                };
            } elseif (isset(self::ACTIONS[$name])) {
                [$delete, $action] = self::ACTIONS[$name];
                if ($delete) {
                    $key->onDelete = $action;
                } else {
                    $key->onUpdate = $action;
                }
            } elseif (!in_array($name, ['deferrable', 'initiallyimmediate', 'notinitiallyimmediate', 'lock'], true)) {
                return "{$name} isn't a foreign key modifier Projections applies";
            }
        }

        return null;
    }

    /**
     * The table a foreign ID's `constrained()` references by default: the column's name before `_<column>`,
     * pluralized (`user_id` references `users`).
     */
    private static function constrainedTable(string $column, string $references): string
    {
        $suffix = "_{$references}";

        return Str::plural(str_ends_with($column, $suffix) ? substr($column, 0, strlen($column) - strlen($suffix)) : $column);
    }

    /**
     * Reads an argument as a column method does, into `value`: a string, a list of strings, a boolean, or null when it
     * isn't given. False when it is computed.
     *
     * @param-out string|list<string>|bool|null $value
     */
    private static function argument(Reader $reader, ?Expr $expr, mixed &$value): bool
    {
        $value = null;
        if ($expr === null) {
            return true;
        }
        $literal = $reader->literal($expr);
        $value = match ($literal?->kind) {
            null => null,
            LiteralKind::Bool => (bool) $literal->value,
            LiteralKind::Null => null,
            LiteralKind::Array => $literal->strings(),
            default => $literal->toText(),
        };

        return $literal !== null && ($value !== null || $literal->kind === LiteralKind::Null);
    }

    /**
     * A column default: a literal value, or a raw expression's SQL (`DB::raw('CURRENT_TIMESTAMP')`), or the expression
     * as written (an enum case); and whether it is an expression.
     *
     * @return array{mixed, bool}
     */
    private static function defaultValue(Reader $reader, Expr $expr): array
    {
        $literal = $reader->literal($expr);
        if ($literal !== null) {
            return [self::jsonValue($literal), false];
        }
        $raw = null;
        $text = $reader->text($expr);
        if (($expr->kind === ExprKind::Call || $expr->kind === ExprKind::New) && (str_starts_with($text, 'DB::raw') || str_starts_with($text, 'new Expression'))) {
            $raw = $reader->string($expr->args[0]->value ?? null);
        }

        return [$raw ?? $text, true];
    }

    /** A literal as the JSON a column's default or a table's option holds: an array as PHP writes it. */
    private static function jsonValue(Literal $literal): mixed
    {
        return match ($literal->kind) {
            LiteralKind::String => $literal->value,
            LiteralKind::Number => Numbers::json((string) $literal->value),
            LiteralKind::Bool => $literal->value,
            LiteralKind::Null => null,
            LiteralKind::Array => $literal->display(),
        };
    }
}
