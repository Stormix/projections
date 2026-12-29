<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

use GitHubNext\Projections\Laravel\Unicode;

/**
 * The tables a Laravel application's database has after its migrations: each change a migration makes, applied in
 * order as Laravel's schema builder makes it, and what wasn't applied.
 */
final class State
{
    /** @var list<Table> */
    public array $tables = [];

    /** @var list<Unresolved> Statements that may change the schema but weren't applied. */
    public array $unresolved = [];

    /**
     * @var list<Unresolved> Statements that change rows, not the schema (`DB::table(...)->insert(...)`, seeding), listed
     *     so none goes unseen.
     */
    public array $skipped = [];

    /** @var list<string> What applying left in doubt: a table created twice, a column dropped that doesn't exist. */
    public array $notes = [];

    /** `Schema::defaultStringLength()`, when a migration sets it. */
    public ?int $stringLength = null;

    /** Where the table `name` of `connection` is in `tables`. */
    public function find(string $connection, string $name): ?int
    {
        foreach ($this->tables as $index => $table) {
            if ($table->connection === $connection && strcasecmp($table->name, $name) === 0) {
                return $index;
            }
        }

        return null;
    }

    public function table(string $connection, string $name): ?Table
    {
        $index = $this->find($connection, $name);

        return $index === null ? null : $this->tables[$index];
    }

    /** The table a change is made to, or a new external one when no migration read created it. */
    public function tableForChange(string $connection, string $name, Origin $origin): Table
    {
        $index = $this->find($connection, $name);
        if ($index !== null) {
            return $this->tables[$index];
        }
        $this->notes[] = "{$origin->source}:{$origin->line} changes table {$name}, which no migration read creates; it is shown with only the changes read";
        $table = new Table($name, $connection, $origin);
        $table->external = true;
        $this->tables[] = $table;

        return $table;
    }

    public function create(Table $table): void
    {
        $index = $this->find($table->connection, $table->name);
        if ($index !== null) {
            $this->notes[] = "{$table->origin->source}:{$table->origin->line} creates table {$table->name}, which already exists; the new definition replaces it";
            array_splice($this->tables, $index, 1);
        }
        $this->tables[] = $table;
    }

    public function drop(string $connection, string $name, bool $ifExists, Origin $origin): void
    {
        $index = $this->find($connection, $name);
        if ($index !== null) {
            array_splice($this->tables, $index, 1);
        } elseif (!$ifExists) {
            $this->notes[] = "{$origin->source}:{$origin->line} drops table {$name}, which no migration read creates";
        }
    }

    /**
     * Renames the column `from` of `table`, which a Blueprint callback is changing, to `to` in the keys that reference
     * it: its own, and those of the other tables of its connection.
     */
    public function renameReferenced(Table $table, string $from, string $to): void
    {
        $table->renameReference($table->name, $from, $to);
        foreach ($this->tables as $other) {
            if ($other->connection === $table->connection) {
                $other->renameReference($table->name, $from, $to);
            }
        }
    }

    /** Renames a table, and the keys that reference it, which the database keeps pointing at it. */
    public function rename(string $connection, string $from, string $to, Origin $origin): void
    {
        $this->tableForChange($connection, $from, $origin)->name = $to;
        $this->renameKeys($connection, $from, $to);
    }

    /** Points the keys of the tables of `connection` that reference the table `from` at `to`, as it is renamed. */
    public function renameKeys(string $connection, string $from, string $to): void
    {
        foreach ($this->tables as $table) {
            if ($table->connection !== $connection) {
                continue;
            }
            foreach ($table->foreignKeys as $key) {
                if ($key->on !== null && strcasecmp($key->on, $from) === 0) {
                    $key->on = $to;
                }
            }
        }
    }

    /**
     * Laravel's default name for an index or key: `users_email_unique`, `posts_user_id_foreign`
     * (`Blueprint::createIndexName`).
     *
     * @param list<string> $columns
     */
    public static function indexName(string $table, array $columns, string $kind): string
    {
        return Unicode::lower(str_replace(['-', '.'], '_', "{$table}_" . implode('_', $columns) . "_{$kind}"));
    }
}
