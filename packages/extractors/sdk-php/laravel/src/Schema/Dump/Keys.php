<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

use GitHubNext\Projections\Laravel\Schema\ForeignKey;
use GitHubNext\Projections\Laravel\Schema\Index;
use GitHubNext\Projections\Laravel\Schema\Origin;
use GitHubNext\Projections\Laravel\Schema\State;
use GitHubNext\Projections\Laravel\Schema\Table;

/**
 * Table constraints and MySQL's index items: primary keys, unique keys, indexes and foreign keys.
 *
 * @internal
 */
final class Keys
{
    /** Why a table constraint isn't read: a `CHECK`, an `EXCLUDE` or one Projections can't parse. */
    public const string UNREAD_CONSTRAINT = "a table constraint Projections doesn't read";

    /** Why a foreign key isn't read: the table it references is another schema's, which isn't shown. */
    private const string OTHER_SCHEMA_REFERENCE = "a foreign key to a table in a schema other than the dump's default, which Projections doesn't show";

    /** The kind of index or key a table constraint or MySQL index item's first word makes. */
    private const array KINDS = ['PRIMARY' => 'primary', 'UNIQUE' => 'unique', 'KEY' => 'index', 'INDEX' => 'index', 'FULLTEXT' => 'fulltext', 'SPATIAL' => 'spatial'];

    private function __construct() {}

    /**
     * A table constraint or MySQL index item of `CREATE TABLE`, or `ALTER TABLE ... ADD`'s, in a dump whose default
     * schema is `default`: true when it is added to `table`, why when it is a constraint not read, or false for a
     * column.
     *
     * @param list<SqlToken> $item
     */
    public static function constraint(Table $table, array $item, Origin $origin, ?string $default): bool|string
    {
        $at = 0;
        $name = null;
        $named = ($item[0] ?? null)?->is('CONSTRAINT') ?? false;
        if ($named) {
            $name = ($item[1] ?? null)?->name();
            $at = 2;
        }
        $unread = self::reserved($item, $at, $named) ? self::UNREAD_CONSTRAINT : false;
        $first = $item[$at] ?? null;
        if ($first === null) {
            return $unread;
        } elseif ($first->is('FOREIGN')) {
            $key = self::foreignKey($item, $at, $name, $table->name, $origin, $default);
            if (is_string($key)) {
                return $key;
            }
            $table->addForeignKey($key);

            return true;
        }
        $kind = self::kind($first);
        if ($kind === null) {
            return $unread;
        }
        $at++;
        while (($token = $item[$at] ?? null) !== null && ($token->is('KEY') || $token->is('INDEX'))) {
            $at++;
        }
        if (isset($item[$at]) && !$item[$at]->punct('(')) {
            $name = $item[$at]->name();
            $at++;
        }
        $columns = Sql::names($item, $at);
        if ($columns === null) {
            return $unread;
        }
        $table->addIndex(new Index($kind, $name ?? State::indexName($table->name, $columns, $kind), $columns, [], $origin));

        return true;
    }

    private static function kind(SqlToken $first): ?string
    {
        foreach (self::KINDS as $word => $kind) {
            if ($first->is($word)) {
                return $kind;
            }
        }

        return null;
    }

    /**
     * Whether an item that isn't read is a constraint, not a column: it is named (`CONSTRAINT x ...`) or begins with a
     * word SQL reserves for one. MySQL's `KEY` and `INDEX` items (and `FULLTEXT` and `SPATIAL`) begin with words a
     * PostgreSQL column may be named, unquoted.
     *
     * @param list<SqlToken> $item
     */
    private static function reserved(array $item, int $at, bool $named): bool
    {
        $first = $item[$at] ?? null;
        if ($first === null) {
            return $named;
        }
        $next = $item[$at + 1] ?? null;
        $exclude = $first->is('EXCLUDE') && $next !== null && ($next->is('USING') || $next->punct('('));

        return $named || $exclude || $first->is('PRIMARY') || $first->is('UNIQUE') || $first->is('FOREIGN') || $first->is('CHECK');
    }

    /**
     * Reads a `FOREIGN KEY (...) REFERENCES t (...) ON DELETE ...` clause from `at`, in a dump whose default schema is
     * `default`; why it isn't read when it isn't.
     *
     * @param list<SqlToken> $item
     */
    private static function foreignKey(array $item, int $at, ?string $name, string $table, Origin $origin, ?string $default): ForeignKey|string
    {
        while (($token = $item[$at] ?? null) !== null && ($token->is('FOREIGN') || $token->is('KEY'))) {
            $at++;
        }
        // MySQL's `FOREIGN KEY name (...)`.
        if (isset($item[$at]) && !$item[$at]->punct('(')) {
            $at++;
        }
        $columns = Sql::names($item, $at);
        if ($columns === null || !(($item[$at] ?? null)?->is('REFERENCES') ?? false)) {
            return self::UNREAD_CONSTRAINT;
        }
        $at++;
        $object = Sql::object($item, $at);
        if ($object === null) {
            return self::UNREAD_CONSTRAINT;
        }
        $on = $object->local($default);
        if ($on === null) {
            return self::OTHER_SCHEMA_REFERENCE;
        }
        $references = ['id'];
        if (($item[$at] ?? null)?->punct('(') ?? false) {
            $references = Sql::names($item, $at);
            if ($references === null) {
                return self::UNREAD_CONSTRAINT;
            }
        }
        $key = new ForeignKey($name ?? State::indexName($table, $columns, 'foreign'), $columns, $on, $references, $origin);

        return self::actions($item, $at, $key) ? $key : self::UNREAD_CONSTRAINT;
    }

    /**
     * A foreign key's `ON DELETE` and `ON UPDATE` actions, from `at`; false when one is cut short.
     *
     * @param list<SqlToken> $item
     */
    private static function actions(array $item, int $at, ForeignKey $key): bool
    {
        while (($token = $item[$at] ?? null) !== null) {
            $at++;
            if (!$token->is('ON')) {
                continue;
            }
            $event = $item[$at++] ?? null;
            $action = $item[$at++] ?? null;
            if ($event === null || $action === null) {
                return false;
            }
            $action = strtolower($action->text);
            if ($action === 'set' || $action === 'no') {
                $more = $item[$at++] ?? null;
                if ($more === null) {
                    return false;
                }
                $action .= ' ' . strtolower($more->text);
            }
            match (strtolower($event->text)) {
                'delete' => $key->onDelete = $action,
                'update' => $key->onUpdate = $action,
                default => null,
            };
        }

        return true;
    }
}
