<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

/**
 * The `database/v0` extraction of the tables migrations build: one entity per table, column, index and foreign key,
 * linked as the database renderer draws them.
 *
 * @internal
 */
final class Builder
{
    /** @var list<array<string, mixed>> */
    private array $entities = [];

    /** @var list<array<string, mixed>> */
    private array $relationships = [];

    /** @var array<string, true> The IDs given so far, entities' and relationships'. */
    private array $ids = [];

    private function __construct() {}

    /**
     * What a table's ID is made of: its application's directory (`''` at the repository root), its connection (`''` for
     * the default one) and its name. `table:users`, `table:api/users`, `table:@analytics/events`.
     */
    public static function tableId(string $application, string $connection, string $name): string
    {
        $parts = [];
        if ($application !== '') {
            $parts[] = self::percent(rtrim($application, '/'));
        }
        if ($connection !== '') {
            $parts[] = '@' . self::percent($connection);
        }
        $parts[] = self::percent($name);

        return 'table:' . implode('/', $parts);
    }

    /** `value` percent-encoded, as IDs encode their parts: every byte but ASCII letters, digits and `-_.!~*'()`. */
    public static function percent(string $value): string
    {
        return (string) preg_replace_callback("/[^A-Za-z0-9\\-_.!~*'()]/", static fn (array $match): string => sprintf('%%%02X', ord($match[0])), $value);
    }

    /**
     * The entities and relationships of each application's state, by its directory.
     *
     * @param list<array{string, State}> $applications
     *
     * @return array{list<array<string, mixed>>, list<array<string, mixed>>}
     */
    public static function extraction(array $applications): array
    {
        $builder = new self();
        foreach ($applications as [$application, $state]) {
            foreach ($state->tables as $table) {
                $builder->table($state, $application, $table);
            }
        }

        return [$builder->entities, $builder->relationships];
    }

    private function table(State $state, string $application, Table $table): void
    {
        $data = $table->options;
        $data['database'] = $table->connection === '' ? null : $table->connection;
        if ($application !== '') {
            $data['application'] = rtrim($application, '/');
        }
        if ($table->external) {
            $data['external'] = true;
        }
        $tableId = $this->entity('table', self::tableId($application, $table->connection, $table->name), $table->name, $data, $table->origin);
        $primary = $table->primaryKey();
        foreach ($table->columns as $column) {
            $this->column($tableId, $primary, $column);
        }
        foreach ($table->indexes as $index) {
            // A one-column key shows on its column; a composite one is a row of its own.
            if ($index->kind === 'primary' && count($index->columns) < 2) {
                continue;
            }
            $this->index($table, $tableId, $index);
        }
        foreach ($table->foreignKeys as $key) {
            $this->foreignKey($state, $application, $table, $tableId, $key);
        }
    }

    /** @param list<string> $parts */
    private static function child(string $kind, string $parent, array $parts): string
    {
        $colon = strpos($parent, ':');
        $id = $colon === false ? $parent : substr($parent, $colon + 1);

        return "{$kind}:{$id}/" . implode('/', array_map(self::percent(...), $parts));
    }

    /** @return list<array<string, mixed>> */
    private static function evidence(Origin $origin): array
    {
        return [['kind' => 'laravel-schema', 'source' => $origin->source, 'location' => (object) ['line' => $origin->line]]];
    }

    /**
     * Adds an entity; one whose ID is taken (two indexes of one name) is numbered.
     *
     * @param array<string, mixed> $data
     */
    private function entity(string $kind, string $identity, string $label, array $data, Origin $origin): string
    {
        $unique = $identity;
        for ($count = 2; isset($this->ids[$unique]); $count++) {
            $unique = "{$identity} #{$count}";
        }
        $this->ids[$unique] = true;
        $this->entities[] = [
            'id' => $unique,
            'kind' => $kind,
            'label' => $label,
            'data' => (object) $data,
            'confidence' => 'authoritative',
            'evidence' => self::evidence($origin),
        ];

        return $unique;
    }

    private function relationship(string $kind, string $from, string $to, Origin $origin): void
    {
        $identity = "{$kind}:{$from}->{$to}";
        if (isset($this->ids[$identity])) {
            return;
        }
        $this->ids[$identity] = true;
        $this->relationships[] = [
            'id' => $identity,
            'kind' => $kind,
            'from' => $from,
            'to' => $to,
            'confidence' => 'authoritative',
            'evidence' => self::evidence($origin),
        ];
    }

    /** @param list<string> $primary */
    private function column(string $tableId, array $primary, Column $column): void
    {
        $data = [
            'table' => $tableId,
            'type' => Columns::shownType($column),
            'blueprintType' => $column->kind,
            'nullable' => $column->nullable,
            'primaryKey' => array_filter($primary, static fn (string $name): bool => strcasecmp($name, $column->name) === 0) !== [],
            'autoIncrement' => $column->autoIncrement,
            'unsigned' => $column->unsigned,
            'hasDefault' => $column->hasDefault,
            'default' => $column->hasDefault ? $column->default : null,
        ];
        foreach ($column->options as $key => $value) {
            $data[$key] = $value;
        }
        $id = $this->entity('column', self::child('column', $tableId, [$column->name]), $column->name, $data, $column->origin);
        $this->relationship('contains', $tableId, $id, $column->origin);
    }

    private function index(Table $table, string $tableId, Index $index): void
    {
        // An index's constraint type, as the database renderer names it; a table has one primary key, whatever the
        // database names it.
        $kind = $index->kind === 'primary' ? 'primary-key' : $index->kind;
        $discriminator = $kind === 'primary-key' ? 'primary' : $index->name;
        $data = ['table' => $tableId, 'type' => $kind, 'columns' => $index->columns, 'databaseName' => $index->name];
        foreach ($index->options as $key => $value) {
            $data[$key] = $value;
        }
        $id = $this->entity('constraint', self::child('constraint', $tableId, [$kind, $discriminator]), $index->name, $data, $index->origin);
        $this->relationship('contains', $tableId, $id, $index->origin);
        foreach ($index->columns as $name) {
            $column = $table->column($name);
            if ($column !== null) {
                $this->relationship('constrains', $id, self::child('column', $tableId, [$column->name]), $index->origin);
            }
        }
    }

    private function foreignKey(State $state, string $application, Table $table, string $fromId, ForeignKey $key): void
    {
        $target = $key->on === null ? null : $state->table($table->connection, $key->on);
        $targetId = $key->on === null ? null : self::tableId($application, $table->connection, $target === null ? $key->on : $target->name);
        $data = [
            'table' => $fromId,
            'type' => 'foreign-key',
            'columns' => $key->columns,
            'databaseName' => $key->name,
            'target' => $targetId,
            'references' => $key->references,
            'onDelete' => $key->onDelete,
            'onUpdate' => $key->onUpdate,
        ];
        $id = $this->entity('constraint', self::child('constraint', $fromId, ['foreign-key', $key->name]), $key->name, $data, $key->origin);
        $this->relationship('contains', $fromId, $id, $key->origin);
        if ($target === null || $targetId === null) {
            return;
        }
        $this->relationship('references', $id, $targetId, $key->origin);
        foreach (array_slice($key->columns, 0, count($key->references)) as $position => $name) {
            $column = $table->column($name);
            if ($column === null) {
                continue;
            }
            $columnId = self::child('column', $fromId, [$column->name]);
            $this->relationship('constrains', $id, $columnId, $key->origin);
            $reference = $target->column($key->references[$position]);
            if ($reference !== null) {
                $this->relationship('foreign-key', $columnId, self::child('column', $targetId, [$reference->name]), $key->origin);
            }
        }
    }
}
