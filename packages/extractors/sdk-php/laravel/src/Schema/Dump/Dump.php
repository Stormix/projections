<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

use GitHubNext\Projections\Laravel\Schema\Index;
use GitHubNext\Projections\Laravel\Schema\Origin;
use GitHubNext\Projections\Laravel\Schema\State;
use GitHubNext\Projections\Laravel\Schema\Table;
use GitHubNext\Projections\Laravel\Schema\Unresolved;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * The schema a `php artisan schema:dump` file (`database/schema/<connection>-schema.sql`) declares, and the migrations
 * it already holds.
 *
 * Laravel writes the dump with the database's own tool (mysqldump, pg_dump or sqlite3's `.schema`), then appends the
 * rows of its `migrations` table: a new database loads the dump and runs only the migrations not listed there. This
 * reads the dump's `CREATE TABLE`, `CREATE INDEX` and `ALTER TABLE ... ADD` statements into the tables the migrations
 * would have built, with SQL types mapped back to Blueprint types, and the migration rows from their `INSERT`
 * statements or pg_dump's `COPY` block. Session settings, sequences and the like are the dump tool's boilerplate; any
 * other statement is listed as unresolved.
 *
 * @internal
 */
final class Dump
{
    /** Laravel's own table of the migrations run, which the dump holds but no migration creates. */
    private const string MIGRATIONS_TABLE = 'migrations';

    /** PostgreSQL's default schema, which a dump's tables are in unless it says otherwise. */
    private const string PUBLIC_SCHEMA = 'public';

    /**
     * Why a statement about a table in another schema than the dump's default isn't read: its tables would share their
     * IDs with the default schema's of the same names.
     */
    private const string OTHER_SCHEMA = "a table in a schema other than the dump's default, which Projections doesn't show";

    private State $state;

    /** @var array<string, true> The migrations the dump holds. */
    private array $migrations = [];

    private function __construct(private readonly string $path, private readonly ?string $default)
    {
        $this->state = new State();
    }

    /**
     * Reads a schema dump into a state of its tables, and the migrations it holds.
     *
     * @return array{State, array<string, true>}
     */
    public static function read(string $source, string $path): array
    {
        $migrations = [];
        $statements = Sql::statements(Sql::tokenize(self::withoutCopyBlocks($source, $migrations)));
        $dump = new self($path, self::defaultSchema($statements));
        $dump->migrations = $migrations;
        foreach ($statements as $statement) {
            $dump->statement($statement);
        }

        return [$dump->state, $dump->migrations];
    }

    /**
     * `source` without pg_dump's `COPY ... migrations ... FROM stdin;` blocks, each line an empty one so the lines keep
     * their numbers, and the migration names in them.
     *
     * @param array<string, true> $migrations
     */
    private static function withoutCopyBlocks(string $source, array &$migrations): string
    {
        $kept = '';
        $copying = false;
        foreach (preg_split('/(?<=\n)/', $source, -1, PREG_SPLIT_NO_EMPTY) ?: [] as $line) {
            $trimmed = Unicode::trim($line);
            if ($copying) {
                if ($trimmed === '\\.') {
                    $copying = false;
                } else {
                    $fields = explode("\t", $trimmed);
                    if (isset($fields[1])) {
                        $migrations[$fields[1]] = true;
                    }
                }
                $kept .= "\n";
                continue;
            }
            $upper = strtoupper($trimmed);
            if (str_starts_with($upper, 'COPY ') && str_ends_with($upper, 'FROM STDIN;')) {
                $copying = true;
                $kept .= "\n";
                continue;
            }
            $kept .= $line;
        }

        return $kept;
    }

    /**
     * The table a `CREATE TABLE` creates, as written, and where its definition starts.
     *
     * @param list<SqlToken> $tokens
     *
     * @return array{SqlObject, int}|null
     */
    private static function created(array $tokens): ?array
    {
        if (!(($tokens[0] ?? null)?->is('CREATE') ?? false) || !(($tokens[1] ?? null)?->is('TABLE') ?? false)) {
            return null;
        }
        $at = 2;
        if (($tokens[$at] ?? null)?->is('IF') ?? false) {
            $at += 3;
        }
        $name = Sql::object($tokens, $at);

        return $name === null ? null : [$name, $at];
    }

    /**
     * The schema whose tables a dump shows, which Laravel's own schema dump has them in: PostgreSQL's `public` when a
     * table is there, else the only schema every table is qualified with. Another schema's tables are listed as not
     * applied rather than conflated with the default schema's of the same names.
     *
     * @param list<list<SqlToken>> $statements
     */
    private static function defaultSchema(array $statements): ?string
    {
        $schemas = [];
        $unqualified = false;
        foreach ($statements as $statement) {
            $created = self::created($statement);
            if ($created === null) {
                continue;
            } elseif ($created[0]->schema === null) {
                $unqualified = true;
            } else {
                $schemas[strtolower($created[0]->schema)] = true;
            }
        }
        if (isset($schemas[self::PUBLIC_SCHEMA])) {
            return self::PUBLIC_SCHEMA;
        } elseif (!$unqualified && count($schemas) === 1) {
            return (string) array_key_first($schemas);
        }

        return null;
    }

    /**
     * The dump tool's own statements: session settings, sequences, locks and the `DROP` before each `CREATE`.
     *
     * @param list<SqlToken> $tokens
     */
    private static function boilerplate(array $tokens): bool
    {
        $word = static fn (int $at): ?string => ($tokens[$at] ?? null)?->kind === SqlKind::Word ? strtoupper($tokens[$at]->text) : null;
        [$first, $second] = [$word(0), $word(1)];

        return in_array($first, ['SET', 'SELECT', 'LOCK', 'UNLOCK', 'USE', 'BEGIN', 'COMMIT', 'PRAGMA', 'START', 'DELIMITER'], true)
            || (in_array($first, ['CREATE', 'ALTER'], true) && in_array($second, ['SEQUENCE', 'SCHEMA', 'EXTENSION'], true))
            || ($first === 'DROP' && in_array($second, ['TABLE', 'VIEW', 'SEQUENCE', 'INDEX'], true))
            || ($first === 'COMMENT' && $second === 'ON');
    }

    private function origin(int $line): Origin
    {
        return new Origin($this->path, $line);
    }

    /** @param list<SqlToken> $tokens */
    private function unresolved(array $tokens, string $reason): void
    {
        $text = implode(' ', array_map(static fn (SqlToken $token): string => $token->text, array_slice($tokens, 0, 12)));
        $this->state->unresolved[] = new Unresolved($text, $reason, $this->origin($tokens[0]->line ?? 1));
    }

    /**
     * A table's name, when it is in the default schema; otherwise the statement is listed, and null.
     *
     * @param list<SqlToken> $tokens
     */
    private function local(array $tokens, SqlObject $object): ?string
    {
        $name = $object->local($this->default);
        if ($name === null) {
            $this->unresolved($tokens, self::OTHER_SCHEMA);
        }

        return $name;
    }

    /** @param list<SqlToken> $tokens */
    private function statement(array $tokens): void
    {
        if (self::boilerplate($tokens)) {
            return;
        }
        $read = match (strtoupper($tokens[0]->text)) {
            'CREATE' => $this->create($tokens),
            'ALTER' => $this->alter($tokens),
            'INSERT' => $this->insert($tokens),
            default => false,
        };
        if (!$read) {
            $this->unresolved($tokens, "a statement of the schema dump Projections doesn't read");
        }
    }

    /** @param list<SqlToken> $tokens */
    private function create(array $tokens): bool
    {
        $at = 1;
        $unique = ($tokens[$at] ?? null)?->is('UNIQUE') ?? false;
        if ($unique) {
            $at++;
        }
        if (($tokens[$at] ?? null)?->is('INDEX') ?? false) {
            return $this->createIndex($tokens, $at + 1, $unique);
        }
        $created = self::created($tokens);
        if ($created === null) {
            return false;
        }
        [$object, $at] = $created;
        $name = $this->local($tokens, $object);
        if ($name === null) {
            return true;
        }
        $origin = $this->origin($tokens[0]->line);
        $items = Sql::group($tokens, $at);
        if ($items === null) {
            return false;
        } elseif (strcasecmp($name, self::MIGRATIONS_TABLE) === 0) {
            return true;
        }
        $table = new Table($name, '', $origin);
        $keyed = [];
        foreach ($items as $item) {
            $origin = $this->origin($item[0]->line);
            $constraint = Keys::constraint($table, $item, $origin, $this->default);
            if ($constraint === true) {
                continue;
            } elseif (is_string($constraint)) {
                $this->unresolved($item, $constraint);
                continue;
            }
            $column = Definitions::column($item, $origin);
            if ($column === null) {
                $this->unresolved($item, "a column definition Projections doesn't read");
                continue;
            }
            [$column, $primary, $unique] = $column;
            if ($primary) {
                $keyed[] = $column->name;
            }
            if ($unique) {
                $columns = [$column->name];
                $table->addIndex(new Index('unique', State::indexName($name, $columns, 'unique'), $columns, [], $origin));
            }
            $table->columns[] = $column;
        }
        if ($keyed !== []) {
            $table->addIndex(new Index('primary', State::indexName($name, $keyed, 'primary'), $keyed, [], $table->origin));
        }
        // MySQL indexes each foreign key under its name; Laravel adds no index of its own.
        $keys = array_map(static fn ($key): string => Unicode::lower($key->name), $table->foreignKeys);
        $table->indexes = array_values(array_filter($table->indexes, static fn (Index $index): bool => $index->kind !== 'index' || !in_array(Unicode::lower($index->name), $keys, true)));
        $comment = self::tailComment($tokens, $at);
        if ($comment !== null) {
            $table->options['comment'] = $comment;
        }
        $this->state->tables[] = $table;

        return true;
    }

    /** @param list<SqlToken> $tokens */
    private function createIndex(array $tokens, int $at, bool $unique): bool
    {
        if (($tokens[$at] ?? null)?->is('IF') ?? false) {
            $at += 3;
        }
        $name = Sql::object($tokens, $at)?->name;
        if ($name === null || !(($tokens[$at] ?? null)?->is('ON') ?? false)) {
            return false;
        }
        $at++;
        while (($tokens[$at] ?? null)?->is('ONLY') ?? false) {
            $at++;
        }
        $object = Sql::object($tokens, $at);
        if ($object === null) {
            return false;
        }
        $tableName = $this->local($tokens, $object);
        if ($tableName === null) {
            return true;
        }
        $algorithm = null;
        if (($tokens[$at] ?? null)?->is('USING') ?? false) {
            $algorithm = isset($tokens[$at + 1]) ? strtolower($tokens[$at + 1]->text) : null;
            $at += 2;
        }
        $columns = Sql::names($tokens, $at);
        if ($columns === null) {
            return false;
        }
        $origin = $this->origin($tokens[0]->line);
        $index = $this->state->find('', $tableName);
        if ($index === null) {
            return false;
        }
        $options = $algorithm !== null && $algorithm !== 'btree' ? ['algorithm' => $algorithm] : [];
        $this->state->tables[$index]->addIndex(new Index($unique ? 'unique' : 'index', $name, $columns, $options, $origin));

        return true;
    }

    /** @param list<SqlToken> $tokens */
    private function alter(array $tokens): bool
    {
        if (!(($tokens[1] ?? null)?->is('TABLE') ?? false)) {
            return false;
        }
        $at = 2;
        while (($token = $tokens[$at] ?? null) !== null && ($token->is('ONLY') || $token->is('IF') || $token->is('EXISTS'))) {
            $at++;
        }
        $object = Sql::object($tokens, $at);
        if ($object === null) {
            return false;
        }
        $name = $this->local($tokens, $object);
        if ($name === null) {
            return true;
        }
        $origin = $this->origin($tokens[0]->line);
        $index = $this->state->find('', $name);
        if ($index === null) {
            return strcasecmp($name, self::MIGRATIONS_TABLE) === 0;
        }
        $table = $this->state->tables[$index];
        $rest = array_slice($tokens, $at);
        $first = $rest[0] ?? null;
        $has = static fn (string $word): bool => array_filter($rest, static fn (SqlToken $token): bool => $token->is($word)) !== [];
        // pg_dump: `ALTER TABLE ONLY users ALTER COLUMN id SET DEFAULT nextval(...)` makes it auto-increment.
        if ($first?->is('ALTER') ?? false) {
            $column = null;
            foreach ($rest as $position => $token) {
                if ($token->is('COLUMN')) {
                    $column = ($rest[$position + 1] ?? null)?->name();
                    break;
                }
            }
            if ($column !== null && $has('nextval')) {
                $altered = $table->column($column);
                if ($altered !== null) {
                    $altered->autoIncrement = true;
                }

                return true;
            }

            return $has('OWNER');
        } elseif ($first?->is('OWNER') ?? false) {
            return true;
        } elseif (!($first?->is('ADD') ?? false)) {
            return false;
        }
        $constraint = Keys::constraint($table, array_slice($rest, 1), $origin, $this->default);
        if (is_string($constraint)) {
            $this->unresolved($tokens, $constraint);

            return true;
        }

        return $constraint;
    }

    /**
     * `INSERT INTO migrations ...`: the names of the migrations the dump holds.
     *
     * @param list<SqlToken> $tokens
     */
    private function insert(array $tokens): bool
    {
        $at = 2;
        $into = Sql::object($tokens, $at);
        if ($into === null || strcasecmp($into->name, self::MIGRATIONS_TABLE) !== 0) {
            return false;
        }
        foreach (array_slice($tokens, $at) as $token) {
            if ($token->kind === SqlKind::String) {
                $this->migrations[$token->text] = true;
            }
        }

        return true;
    }

    /**
     * A MySQL table's comment after its definition (`ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='...'`), which a
     * migration writes; its engine and character set are the server's defaults.
     *
     * @param list<SqlToken> $tokens
     */
    private static function tailComment(array $tokens, int $at): ?string
    {
        $rest = array_slice($tokens, min($at, count($tokens)));
        foreach ($rest as $position => $token) {
            if ($token->is('COMMENT')) {
                $comment = $rest[$position + 2] ?? $rest[$position + 1] ?? null;

                return $comment?->kind === SqlKind::String ? $comment->text : null;
            }
        }

        return null;
    }
}
