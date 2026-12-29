<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema;

use GitHubNext\Projections\Laravel\Str;

/**
 * The columns each Blueprint column method adds, as Laravel 11's `Blueprint` defines them: their types, default
 * arguments and names, and the index `morphs` adds with its two columns. A method's argument is a string, a list of
 * strings, a boolean, or null when it isn't given.
 *
 * @internal
 */
final class Columns
{
    /** The default length of `string` and `char` columns (`Builder::$defaultStringLength`). */
    public const int STRING_LENGTH = 255;

    /** The length of a ULID column (`Blueprint::ulid`). */
    private const string ULID_LENGTH = '26';

    /** The length of `rememberToken()`'s column. */
    private const string REMEMBER_TOKEN_LENGTH = '100';

    /** `decimal()`'s default total digits and places. */
    private const array DECIMAL_DEFAULT = ['8', '2'];

    /** The parameters of each column method Laravel defines, by lowercase name. */
    private const array PARAMS = [
        'id' => ['column'], 'uuid' => ['column'], 'ipaddress' => ['column'], 'macaddress' => ['column'],
        'foreignid' => ['column'], 'foreignuuid' => ['column'], 'boolean' => ['column'], 'json' => ['column'],
        'jsonb' => ['column'], 'date' => ['column'], 'year' => ['column'], 'tinytext' => ['column'], 'text' => ['column'],
        'mediumtext' => ['column'], 'longtext' => ['column'], 'increments' => ['column'], 'integerincrements' => ['column'],
        'tinyincrements' => ['column'], 'smallincrements' => ['column'], 'mediumincrements' => ['column'],
        'bigincrements' => ['column'], 'double' => ['column'],
        'char' => ['column', 'length'], 'string' => ['column', 'length'],
        'integer' => ['column', 'autoIncrement', 'unsigned'], 'tinyinteger' => ['column', 'autoIncrement', 'unsigned'],
        'smallinteger' => ['column', 'autoIncrement', 'unsigned'], 'mediuminteger' => ['column', 'autoIncrement', 'unsigned'],
        'biginteger' => ['column', 'autoIncrement', 'unsigned'],
        'unsignedinteger' => ['column', 'autoIncrement'], 'unsignedtinyinteger' => ['column', 'autoIncrement'],
        'unsignedsmallinteger' => ['column', 'autoIncrement'], 'unsignedmediuminteger' => ['column', 'autoIncrement'],
        'unsignedbiginteger' => ['column', 'autoIncrement'],
        'foreignidfor' => ['model', 'column'],
        'foreignulid' => ['column', 'length'], 'ulid' => ['column', 'length'],
        'float' => ['column', 'precision'],
        'decimal' => ['column', 'total', 'places'],
        'enum' => ['column', 'allowed'], 'set' => ['column', 'allowed'],
        'datetime' => ['column', 'precision'], 'datetimetz' => ['column', 'precision'], 'time' => ['column', 'precision'],
        'timetz' => ['column', 'precision'], 'timestamp' => ['column', 'precision'], 'timestamptz' => ['column', 'precision'],
        'timestamps' => ['precision'], 'nullabletimestamps' => ['precision'], 'timestampstz' => ['precision'],
        'datetimes' => ['precision'],
        'softdeletes' => ['column', 'precision'], 'softdeletestz' => ['column', 'precision'],
        'softdeletesdatetime' => ['column', 'precision'],
        'binary' => ['column', 'length', 'fixed'],
        'geometry' => ['column', 'subtype', 'srid'], 'geography' => ['column', 'subtype', 'srid'],
        'computed' => ['column', 'expression'],
        'vector' => ['column', 'dimensions'],
        'morphs' => ['name', 'indexName'], 'nullablemorphs' => ['name', 'indexName'], 'uuidmorphs' => ['name', 'indexName'],
        'nullableuuidmorphs' => ['name', 'indexName'], 'ulidmorphs' => ['name', 'indexName'],
        'nullableulidmorphs' => ['name', 'indexName'], 'numericmorphs' => ['name', 'indexName'],
        'nullablenumericmorphs' => ['name', 'indexName'],
        'remembertoken' => [],
    ];

    /** The Blueprint type each text method names, by lowercase name. */
    private const array TEXT_TYPES = ['tinytext' => 'tinyText', 'mediumtext' => 'mediumText', 'longtext' => 'longText', 'text' => 'text'];

    /** The Blueprint type each date or time method names, by lowercase name. */
    private const array TIME_TYPES = [
        'datetime' => 'dateTime', 'datetimetz' => 'dateTimeTz', 'time' => 'time', 'timetz' => 'timeTz', 'timestamp' => 'timestamp',
        'timestamptz' => 'timestampTz',
    ];

    /** The integer type each `*Increments`, `*Integer` and `unsigned*` method names, by lowercase name without `unsigned`. */
    private const array INTEGER_TYPES = [
        'tinyincrements' => 'tinyInteger', 'tinyinteger' => 'tinyInteger', 'smallincrements' => 'smallInteger',
        'smallinteger' => 'smallInteger', 'mediumincrements' => 'mediumInteger', 'mediuminteger' => 'mediumInteger',
        'bigincrements' => 'bigInteger', 'biginteger' => 'bigInteger',
    ];

    private function __construct() {}

    /**
     * The parameters of the column method `method` (lowercase), or null when it isn't one.
     *
     * @return list<string>|null
     */
    public static function params(string $method): ?array
    {
        return self::PARAMS[$method] ?? null;
    }

    /**
     * The columns `method` (lowercase) adds with `args` (bound to its `params`), or why it can't tell: a required
     * argument that isn't a literal. `stringLength` is `Schema::defaultStringLength()`'s, if a migration set it.
     *
     * @param list<string|list<string>|bool|null> $args
     *
     * @return Added|string what it adds, or why it can't tell
     */
    public static function added(string $method, array $args, int $stringLength, Origin $origin): Added|string
    {
        $arg = static fn (int $index): mixed => $args[$index] ?? null;
        $text = static fn (int $index): ?string => is_string($args[$index] ?? null) ? $args[$index] : null;
        $flag = static fn (int $index): bool => ($args[$index] ?? null) === true;
        $name = static fn (int $index, ?string $default = null): ?string => $text($index) ?? $default;
        $length = (string) $stringLength;
        $column = static fn (?string $column, string $kind, array $arguments = []): Column|string => $column === null
            ? 'the column name is computed'
            : new Column($column, $kind, array_values(array_filter($arguments, static fn (?string $argument): bool => $argument !== null)), $origin);
        $integer = static function (?string $column, string $kind, bool $unsigned, bool $autoIncrement) use ($origin): Column|string {
            if ($column === null) {
                return 'the column name is computed';
            }

            return new Column($column, $kind, [], $origin, unsigned: $unsigned, autoIncrement: $autoIncrement);
        };
        $plain = str_starts_with($method, 'unsigned') ? substr($method, strlen('unsigned')) : $method;
        $integerKind = self::INTEGER_TYPES[$plain] ?? 'integer';
        $made = match (true) {
            $method === 'id' => $integer($name(0, 'id'), 'bigInteger', true, true),
            in_array($method, ['increments', 'integerincrements', 'tinyincrements', 'smallincrements', 'mediumincrements', 'bigincrements'], true) => $integer($name(0), $integerKind, true, true),
            in_array($method, ['integer', 'tinyinteger', 'smallinteger', 'mediuminteger', 'biginteger'], true) => $integer($name(0), $integerKind, $flag(2), $flag(1)),
            str_starts_with($method, 'unsigned') => $integer($name(0), $integerKind, true, $flag(1)),
            $method === 'foreignid' => new Added([$integer($name(0), 'bigInteger', true, false)], foreignId: true),
            $method === 'foreignidfor' => self::foreignIdFor($text(0), $text(1), $origin),
            $method === 'foreignuuid' => new Added([$column($name(0), 'uuid')], foreignId: true),
            $method === 'foreignulid' => new Added([$column($name(0), 'char', [$text(1) ?? self::ULID_LENGTH])], foreignId: true),
            $method === 'char', $method === 'string' => $column($name(0), $method, [$text(1) ?? $length]),
            isset(self::TEXT_TYPES[$method]) => $column($name(0), self::TEXT_TYPES[$method]),
            $method === 'float' => $column($name(0), 'float', [$text(1)]),
            $method === 'double' => $column($name(0), 'double'),
            $method === 'decimal' => $column($name(0), 'decimal', [$text(1) ?? self::DECIMAL_DEFAULT[0], $text(2) ?? self::DECIMAL_DEFAULT[1]]),
            $method === 'enum', $method === 'set' => self::allowed($method, $arg(1), $name(0), $origin),
            in_array($method, ['boolean', 'json', 'jsonb', 'date', 'year', 'uuid'], true) => $column($name(0, $method === 'uuid' ? 'uuid' : null), $method),
            $method === 'ulid' => $column($name(0, 'ulid'), 'char', [$text(1) ?? self::ULID_LENGTH]),
            $method === 'ipaddress' => $column($name(0, 'ip_address'), 'ipAddress'),
            $method === 'macaddress' => $column($name(0, 'mac_address'), 'macAddress'),
            isset(self::TIME_TYPES[$method]) => $column($name(0), self::TIME_TYPES[$method], [self::precision($text(1))]),
            in_array($method, ['timestamps', 'nullabletimestamps', 'timestampstz', 'datetimes'], true) => self::timestamps($method, $text(0), $origin),
            in_array($method, ['softdeletes', 'softdeletestz', 'softdeletesdatetime'], true) => self::softDeletes($method, $name(0, 'deleted_at'), $text(1), $origin),
            $method === 'binary' => $column($name(0), 'binary', [$text(1), $flag(2) ? 'fixed' : null]),
            $method === 'geometry', $method === 'geography' => $column($name(0), $method, [$text(1), $text(2)]),
            $method === 'computed' => self::computed($name(0), $text(1), $origin),
            $method === 'vector' => $column($name(0), 'vector', [$text(1)]),
            str_ends_with($method, 'morphs') => self::morphs($method, $text(0), $text(1), $length, $origin),
            $method === 'remembertoken' => new Added([new Column('remember_token', 'string', [self::REMEMBER_TOKEN_LENGTH], $origin, nullable: true)]),
            default => "{$method} isn't a Blueprint column method",
        };
        if ($made instanceof Column) {
            return new Added([$made]);
        } elseif ($made instanceof Added) {
            foreach ($made->columns as $column) {
                if (is_string($column)) {
                    return $column;
                }
            }
        }

        return $made;
    }

    /** `foreignIdFor`'s column, named after the model unless `column` names it, which references the model's table. */
    private static function foreignIdFor(?string $model, ?string $column, Origin $origin): Added|string
    {
        if ($model === null) {
            return 'the model is computed';
        }

        return new Added(
            [new Column($column ?? Str::modelForeignKey($model), 'bigInteger', [], $origin, unsigned: true)],
            modelTable: Str::modelTable($model),
            foreignId: true,
        );
    }

    /** `enum`'s and `set`'s column, its allowed values quoted as SQL quotes them. */
    private static function allowed(string $method, mixed $allowed, ?string $name, Origin $origin): Added|string
    {
        if (!is_array($allowed)) {
            return 'the allowed values are computed';
        } elseif ($name === null) {
            return 'the column name is computed';
        }
        $quoted = array_map(static fn (string $value): string => "'" . str_replace("'", "''", $value) . "'", $allowed);

        return new Added([new Column($name, $method, $quoted, $origin)]);
    }

    /** A precision argument, shown unless it is the database's default (`0` or absent). */
    private static function precision(?string $precision): ?string
    {
        return $precision === '0' ? null : $precision;
    }

    /** `timestamps()` and its kin: `created_at` and `updated_at`, nullable. */
    private static function timestamps(string $method, ?string $precision, Origin $origin): Added
    {
        $kind = match ($method) {
            'timestampstz' => 'timestampTz',
            'datetimes' => 'dateTime',
            default => 'timestamp',
        };
        $arguments = array_values(array_filter([self::precision($precision)], static fn (?string $argument): bool => $argument !== null));

        return new Added(array_map(
            static fn (string $name): Column => new Column($name, $kind, $arguments, $origin, nullable: true),
            ['created_at', 'updated_at'],
        ));
    }

    /** `softDeletes()` and its kin: one nullable column, `deleted_at` unless named. */
    private static function softDeletes(string $method, ?string $name, ?string $precision, Origin $origin): Added|string
    {
        if ($name === null) {
            return 'the column name is computed';
        }
        $kind = match ($method) {
            'softdeletestz' => 'timestampTz',
            'softdeletesdatetime' => 'dateTime',
            default => 'timestamp',
        };
        $arguments = array_values(array_filter([self::precision($precision)], static fn (?string $argument): bool => $argument !== null));

        return new Added([new Column($name, $kind, $arguments, $origin, nullable: true)]);
    }

    /** `computed()`'s column, with its expression. */
    private static function computed(?string $name, ?string $expression, Origin $origin): Added|string
    {
        if ($name === null) {
            return 'the column name is computed';
        }
        $column = new Column($name, 'computed', [], $origin);
        if ($expression !== null) {
            $column->options['expression'] = $expression;
        }

        return new Added([$column]);
    }

    /** `morphs()` and its kin: a relation's `_type` and `_id` columns, and the index over them. */
    private static function morphs(string $method, ?string $base, ?string $indexName, string $length, Origin $origin): Added|string
    {
        if ($base === null) {
            return 'the relation name is computed';
        }
        $nullable = str_starts_with($method, 'nullable');
        $type = new Column("{$base}_type", 'string', [$length], $origin, nullable: $nullable);
        $id = match (str_starts_with($method, 'nullable') ? substr($method, strlen('nullable')) : $method) {
            'uuidmorphs' => new Column("{$base}_id", 'uuid', [], $origin),
            'ulidmorphs' => new Column("{$base}_id", 'char', [self::ULID_LENGTH], $origin),
            default => new Column("{$base}_id", 'bigInteger', [], $origin, unsigned: true),
        };
        $id->nullable = $nullable;

        return new Added([$type, $id], index: [[$type->name, $id->name], $indexName]);
    }

    /**
     * The type a column shows: its Blueprint type, `unsigned` integers as their `unsigned*` method names them, with its
     * arguments: `string(255)`, `unsignedBigInteger`, `decimal(8, 2)`, `enum('draft', 'published')`.
     */
    public static function shownType(Column $column): string
    {
        $integer = str_ends_with(strtolower($column->kind), 'integer');
        $base = $column->unsigned && $integer ? 'unsigned' . ucfirst($column->kind) : $column->kind;

        return $column->arguments === [] ? $base : $base . '(' . implode(', ', $column->arguments) . ')';
    }
}
