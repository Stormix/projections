<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

use GitHubNext\Projections\Laravel\Schema\Columns;
use GitHubNext\Projections\Laravel\Schema\Numbers;

/**
 * SQL types as the Blueprint types that create them, and defaults as values or expressions.
 *
 * @internal
 */
final class Types
{
    /** MySQL's `tinyint(1)`, which Laravel's `boolean` creates. */
    private const string BOOLEAN_TINYINT = '1';

    /** The Blueprint type of each SQL type whose arguments it drops, by its first word, lowercase. */
    private const array PLAIN = [
        'bigint' => 'bigInteger', 'int8' => 'bigInteger', 'bigserial' => 'bigInteger',
        'int' => 'integer', 'integer' => 'integer', 'int4' => 'integer', 'serial' => 'integer',
        'mediumint' => 'mediumInteger',
        'smallint' => 'smallInteger', 'int2' => 'smallInteger', 'smallserial' => 'smallInteger',
        'boolean' => 'boolean', 'bool' => 'boolean',
        'text' => 'text', 'tinytext' => 'tinyText', 'mediumtext' => 'mediumText', 'longtext' => 'longText',
        'date' => 'date', 'year' => 'year',
        'double' => 'double', 'float8' => 'double',
        'json' => 'json', 'jsonb' => 'jsonb', 'uuid' => 'uuid', 'inet' => 'ipAddress', 'macaddr' => 'macAddress',
        'binary' => 'binary', 'varbinary' => 'binary', 'blob' => 'binary', 'bytea' => 'binary', 'longblob' => 'binary',
        'mediumblob' => 'binary', 'tinyblob' => 'binary',
        'geometry' => 'geometry', 'geography' => 'geometry', 'point' => 'geometry', 'polygon' => 'geometry',
        'linestring' => 'geometry',
    ];

    private function __construct() {}

    /**
     * A SQL type's Blueprint type, its arguments, and whether it is a serial integer, from its words and arguments.
     *
     * @param list<string> $words
     * @param list<string> $arguments
     *
     * @return array{string, list<string>, bool}
     */
    public static function blueprint(array $words, array $arguments, bool $unsigned): array
    {
        $joined = strtolower(implode(' ', $words));
        $first = strtolower($words[0] ?? '');
        $timeZone = str_contains($joined, 'with time zone');
        $precision = array_values(array_filter($arguments, static fn (string $argument): bool => $argument !== '0'));
        [$kind, $arguments] = match (true) {
            $first === 'tinyint' && $arguments === [self::BOOLEAN_TINYINT] && !$unsigned => ['boolean', []],
            $first === 'tinyint' => ['tinyInteger', []],
            isset(self::PLAIN[$first]) => [self::PLAIN[$first], []],
            // SQLite's `varchar` has no length; Laravel's `string` has its default one.
            ($first === 'varchar' || $first === 'nvarchar') && $arguments === [] => ['string', [(string) Columns::STRING_LENGTH]],
            $first === 'varchar' || $first === 'nvarchar' => ['string', $arguments],
            $first === 'character' && str_starts_with($joined, 'character varying') => ['string', $arguments],
            in_array($first, ['char', 'character', 'bpchar'], true) => ['char', $arguments],
            $first === 'timestamp' || $first === 'timestamptz' => [$timeZone || $first === 'timestamptz' ? 'timestampTz' : 'timestamp', $precision],
            $first === 'datetime' => ['dateTime', $precision],
            $first === 'time' || $first === 'timetz' => [$timeZone || $first === 'timetz' ? 'timeTz' : 'time', $precision],
            $first === 'decimal' || $first === 'numeric' => ['decimal', $arguments],
            in_array($first, ['float', 'real', 'float4'], true) => ['float', $arguments],
            $first === 'enum' || $first === 'set' => [$first, $arguments],
            default => [null, $arguments],
        };
        if ($kind === null) {
            return [$joined, $arguments, false];
        }
        $integer = str_ends_with($kind, 'Integer') || $kind === 'integer';

        return [$kind, $arguments, $integer && str_ends_with($first, 'serial')];
    }

    /**
     * A default's value: a number or boolean the column's type `kind` reads it as, a string, null, or an expression;
     * and whether it is an expression.
     *
     * @param list<SqlToken> $tokens
     *
     * @return array{mixed, bool}
     */
    public static function default(array $tokens, string $kind): array
    {
        $first = $tokens[0] ?? null;
        if ($first === null) {
            return [null, false];
        }
        $numeric = str_contains(strtolower($kind), 'int') || in_array($kind, ['decimal', 'double', 'float'], true);
        $valued = $first->kind === SqlKind::String || $first->kind === SqlKind::Number;
        if ($first->kind === SqlKind::Word && count($tokens) === 1 && $first->is('NULL')) {
            return [null, false];
        } elseif ($first->kind === SqlKind::Word && count($tokens) === 1 && ($first->is('true') || $first->is('false'))) {
            return [$first->is('true'), false];
        } elseif ($valued && $kind === 'boolean' && ($first->text === '0' || $first->text === '1')) {
            return [$first->text === '1', false];
        } elseif ($valued && $numeric) {
            return [Numbers::json($first->text), false];
        } elseif ($first->kind === SqlKind::String && (count($tokens) === 1 || $tokens[1]->punct('::'))) {
            // pg_dump casts a string default: `'draft'::character varying`.
            return [$first->text, false];
        } elseif ($first->kind === SqlKind::Number && count($tokens) === 1) {
            return [$first->text, false];
        }
        $text = implode(' ', array_map(static fn (SqlToken $token): string => $token->text, $tokens));

        return [str_replace('( ', '(', str_replace(' )', ')', str_replace(' ( ', '(', $text))), true];
    }
}
