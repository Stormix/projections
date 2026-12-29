<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

use GitHubNext\Projections\Laravel\Schema\Column;
use GitHubNext\Projections\Laravel\Schema\Origin;

/**
 * Column definitions: a column's name, type, nullability, default and constraints.
 *
 * @internal
 */
final class Definitions
{
    /** Words that end a column's type and start its constraints. */
    private const array COLUMN_KEYWORDS = [
        'NOT', 'NULL', 'DEFAULT', 'PRIMARY', 'UNIQUE', 'AUTO_INCREMENT', 'AUTOINCREMENT', 'COMMENT', 'CHARACTER', 'CHARSET',
        'COLLATE', 'GENERATED', 'REFERENCES', 'CHECK', 'CONSTRAINT', 'ON', 'AS',
    ];

    private function __construct() {}

    /**
     * The column `item` defines, and whether it is its table's primary key and unique; null when it can't be read.
     *
     * @param list<SqlToken> $item
     *
     * @return array{Column, bool, bool}|null
     */
    public static function column(array $item, Origin $origin): ?array
    {
        $name = ($item[0] ?? null)?->name();
        if ($name === null) {
            return null;
        }
        $at = 1;
        [$words, $arguments, $unsigned] = [[], [], false];
        while (($token = $item[$at] ?? null) !== null) {
            // PostgreSQL's `character varying` is a type; `CHARACTER SET` a column's character set.
            $characterType = $token->is('CHARACTER') && !(($item[$at + 1] ?? null)?->is('SET') ?? false);
            if (self::keyword($token) && !$characterType) {
                break;
            } elseif ($token->punct('(')) {
                $group = Sql::group($item, $at);
                if ($group === null) {
                    return null;
                }
                $arguments = array_map(static function (array $argument): string {
                    if (count($argument) === 1 && $argument[0]->kind === SqlKind::String) {
                        return "'" . str_replace("'", "''", $argument[0]->text) . "'";
                    }

                    return implode(' ', array_map(static fn (SqlToken $token): string => $token->text, $argument));
                }, $group);
                continue;
            }
            if ($token->is('unsigned')) {
                $unsigned = true;
            } elseif (!$token->is('zerofill') && !$token->punct('[') && !$token->punct(']')) {
                $words[] = $token->text;
            }
            $at++;
        }
        [$kind, $arguments, $serial] = Types::blueprint($words, $arguments, $unsigned);
        $column = new Column($name, $kind, $arguments, $origin, unsigned: $unsigned, autoIncrement: $serial, nullable: true);
        [$primary, $unique] = [false, false];
        while (($token = $item[$at] ?? null) !== null) {
            $at++;
            if ($token->is('NOT') && (($item[$at] ?? null)?->is('NULL') ?? false)) {
                $column->nullable = false;
                $at++;
            } elseif ($token->is('NULL')) {
                $column->nullable = true;
            } elseif ($token->is('DEFAULT')) {
                $at = self::default($item, $at, $column);
            } elseif ($token->is('PRIMARY')) {
                $primary = true;
                $at++;
            } elseif ($token->is('UNIQUE')) {
                $unique = true;
            } elseif ($token->is('AUTO_INCREMENT') || $token->is('AUTOINCREMENT')) {
                $column->autoIncrement = true;
            } elseif ($token->is('COMMENT')) {
                if (isset($item[$at])) {
                    $column->options['comment'] = $item[$at]->text;
                    $at++;
                }
            } elseif ($token->is('ON') && (($item[$at] ?? null)?->is('UPDATE') ?? false)) {
                if (isset($item[$at + 1])) {
                    $column->options['onUpdate'] = $item[$at + 1]->text;
                    $at += 2;
                }
            } elseif ($token->is('CHARACTER') || $token->is('CHARSET') || $token->is('COLLATE')) {
                // The table's or database's character set; Laravel only writes one the migration names.
                $at += $token->is('CHARACTER') ? 2 : 1;
            }
        }

        return [$column, $primary, $unique];
    }

    private static function keyword(SqlToken $token): bool
    {
        if ($token->kind !== SqlKind::Word) {
            return false;
        }
        foreach (self::COLUMN_KEYWORDS as $keyword) {
            if ($token->is($keyword)) {
                return true;
            }
        }

        return false;
    }

    /**
     * The default from `at`, up to the next keyword outside parentheses, given to `column`; where it ends. `DEFAULT
     * NULL` is what a nullable column without a default dumps as, and pg_dump's `nextval(...)` makes it auto-increment.
     *
     * @param list<SqlToken> $item
     */
    private static function default(array $item, int $at, Column $column): int
    {
        $start = $at;
        $depth = 0;
        while (($token = $item[$at] ?? null) !== null) {
            if ($depth === 0 && self::keyword($token) && $at > $start) {
                break;
            } elseif ($token->punct('(')) {
                $depth++;
            } elseif ($token->punct(')')) {
                $depth--;
            }
            $at++;
        }
        [$value, $expression] = Types::default(array_slice($item, $start, $at - $start), $column->kind);
        if ($expression && is_string($value) && str_starts_with($value, 'nextval')) {
            $column->autoIncrement = true;
        } elseif ($value !== null) {
            $column->hasDefault = true;
            $column->default = $value;
            if ($expression) {
                $column->options['defaultExpression'] = true;
            }
        }

        return $at;
    }
}
