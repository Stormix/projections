<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/** A table, as the migrations applied so far build it. Names compare without ASCII case, as the database does. */
final class Table
{
    /** @var list<Column> */
    public array $columns = [];

    /** @var list<Index> */
    public array $indexes = [];

    /** @var list<ForeignKey> */
    public array $foreignKeys = [];

    /** @var array<string, mixed> `comment`, `engine`, `charset`, `collation` and `temporary`. */
    public array $options = [];

    /**
     * Whether no migration read created it: a package's migration or one outside the paths read did, and only the
     * changes migrations read make to it are known.
     */
    public bool $external = false;

    /**
     * @param string $connection the database connection a migration names (`Schema::connection('analytics')`, a
     *     migration's `$connection`), or `''` for the default one
     */
    public function __construct(public string $name, public string $connection, public Origin $origin) {}

    /** A copy whose columns, indexes and keys are its own. */
    public function __clone()
    {
        $this->columns = array_map(static fn (Column $column): Column => clone $column, $this->columns);
        $this->indexes = array_map(static fn (Index $index): Index => clone $index, $this->indexes);
        $this->foreignKeys = array_map(static fn (ForeignKey $key): ForeignKey => clone $key, $this->foreignKeys);
    }

    public function column(string $name): ?Column
    {
        foreach ($this->columns as $column) {
            if (strcasecmp($column->name, $name) === 0) {
                return $column;
            }
        }

        return null;
    }

    /** Adds `column`, after the column `after` names or first, as `->after()` and `->first()` place it. */
    public function addColumn(Column $column, ?string $after, bool $first): void
    {
        $at = null;
        if ($first) {
            $at = 0;
        } elseif ($after !== null) {
            foreach ($this->columns as $index => $existing) {
                if (strcasecmp($existing->name, $after) === 0) {
                    $at = $index + 1;
                    break;
                }
            }
        }
        if ($at === null) {
            $this->columns[] = $column;
        } else {
            array_splice($this->columns, $at, 0, [$column]);
        }
    }

    /** Drops a column and its place in indexes and keys: an index left with no columns goes, as the database drops it. */
    public function dropColumn(string $name): bool
    {
        $before = count($this->columns);
        $this->columns = array_values(array_filter($this->columns, static fn (Column $column): bool => strcasecmp($column->name, $name) !== 0));
        foreach ($this->indexes as $index) {
            $index->columns = array_values(array_filter($index->columns, static fn (string $column): bool => strcasecmp($column, $name) !== 0));
        }
        $this->indexes = array_values(array_filter($this->indexes, static fn (Index $index): bool => $index->columns !== [] || array_key_exists('expression', $index->options)));
        $this->foreignKeys = array_values(array_filter($this->foreignKeys, static function (ForeignKey $key) use ($name): bool {
            foreach ($key->columns as $column) {
                if (strcasecmp($column, $name) === 0) {
                    return false;
                }
            }

            return true;
        }));

        return count($this->columns) !== $before;
    }

    public function renameColumn(string $from, string $to): bool
    {
        $column = $this->column($from);
        if ($column === null) {
            return false;
        }
        $column->name = $to;
        $rename = static fn (array $columns): array => array_map(static fn (string $column): string => strcasecmp($column, $from) === 0 ? $to : $column, $columns);
        foreach ($this->indexes as $index) {
            $index->columns = $rename($index->columns);
        }
        foreach ($this->foreignKeys as $key) {
            $key->columns = $rename($key->columns);
        }

        return true;
    }

    /**
     * Renames the column `from` of the table `on` to `to` in this table's keys that reference it, as the database keeps
     * them pointing at the column.
     */
    public function renameReference(string $on, string $from, string $to): void
    {
        foreach ($this->foreignKeys as $key) {
            if ($key->on !== null && strcasecmp($key->on, $on) === 0) {
                $key->references = array_map(static fn (string $reference): string => strcasecmp($reference, $from) === 0 ? $to : $reference, $key->references);
            }
        }
    }

    /** Adds an index, replacing one of the same name. */
    public function addIndex(Index $index): void
    {
        $this->indexes = array_values(array_filter($this->indexes, static fn (Index $existing): bool => strcasecmp($existing->name, $index->name) !== 0));
        $this->indexes[] = $index;
    }

    public function dropIndex(string $name): bool
    {
        $before = count($this->indexes);
        $this->indexes = array_values(array_filter($this->indexes, static fn (Index $index): bool => strcasecmp($index->name, $name) !== 0));

        return count($this->indexes) !== $before;
    }

    /** Drops the table's primary key, whatever it is named. */
    public function dropPrimary(): bool
    {
        $before = count($this->indexes);
        $this->indexes = array_values(array_filter($this->indexes, static fn (Index $index): bool => $index->kind !== 'primary'));
        $dropped = count($this->indexes) !== $before;
        foreach ($this->columns as $column) {
            if ($column->autoIncrement) {
                $column->autoIncrement = false;
                $dropped = true;
            }
        }

        return $dropped;
    }

    public function addForeignKey(ForeignKey $key): void
    {
        $this->foreignKeys = array_values(array_filter($this->foreignKeys, static fn (ForeignKey $existing): bool => strcasecmp($existing->name, $key->name) !== 0));
        $this->foreignKeys[] = $key;
    }

    public function dropForeignKey(string $name): bool
    {
        $before = count($this->foreignKeys);
        $this->foreignKeys = array_values(array_filter($this->foreignKeys, static fn (ForeignKey $key): bool => strcasecmp($key->name, $name) !== 0));

        return count($this->foreignKeys) !== $before;
    }

    /**
     * The columns of its primary key: an explicit one's, else its auto-incrementing column, which Laravel makes the
     * primary key.
     *
     * @return list<string>
     */
    public function primaryKey(): array
    {
        foreach ($this->indexes as $index) {
            if ($index->kind === 'primary') {
                return $index->columns;
            }
        }
        foreach ($this->columns as $column) {
            if ($column->autoIncrement) {
                return [$column->name];
            }
        }

        return [];
    }
}
