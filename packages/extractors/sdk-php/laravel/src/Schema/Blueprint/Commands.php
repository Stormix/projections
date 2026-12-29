<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Blueprint;

use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Schema\ForeignKey;
use GitHubNext\Projections\Laravel\Schema\Index;
use GitHubNext\Projections\Laravel\Schema\Migration\Reader;
use GitHubNext\Projections\Laravel\Schema\Origin;
use GitHubNext\Projections\Laravel\Schema\State;
use GitHubNext\Projections\Laravel\Schema\Table;
use GitHubNext\Projections\Laravel\Str;

/**
 * Blueprint commands other than columns: indexes and keys, foreign keys, and the drops and renames of columns, indexes
 * and keys. Each gives why it can't apply, or null when it did.
 *
 * @internal
 */
trait Commands
{
    /** The kind of index each index command makes, by lowercase name. */
    private const array INDEX_KINDS = ['fulltext' => 'fulltext', 'spatialindex' => 'spatial', 'rawindex' => 'index', 'primary' => 'primary', 'unique' => 'unique', 'index' => 'index'];

    /** The kind of index each drop command names, as Laravel names its index after it, by lowercase name. */
    private const array DROP_KINDS = ['dropprimary' => 'primary', 'dropunique' => 'unique', 'dropfulltext' => 'fulltext', 'dropspatialindex' => 'spatialindex', 'dropforeign' => 'foreign', 'dropindex' => 'index'];

    /**
     * An index or key command: `primary`, `unique`, `index`, `fullText`, `spatialIndex` or `rawIndex`, with its columns,
     * name and algorithm.
     *
     * @param list<Link> $links
     */
    private static function indexCommand(Reader $reader, Table $table, string $method, array $links, Origin $origin): ?string
    {
        $raw = $method === 'rawindex';
        $args = Chain::bind($links[0]->args, $raw ? ['expression', 'name'] : ['columns', 'name', 'algorithm']);
        if ($args === null) {
            return 'its arguments are spread';
        }
        $kind = self::INDEX_KINDS[$method];
        $options = [];
        if ($raw) {
            $expression = $reader->string($args[0]);
            if ($expression === null) {
                return 'the index expression is computed';
            }
            $options['expression'] = $expression;
            $columns = [];
        } else {
            $columns = $reader->strings($args[0]);
            if ($columns === null) {
                return 'the indexed columns are computed';
            }
        }
        if (($args[2] ?? null) !== null) {
            $algorithm = $reader->string($args[2]);
            if ($algorithm === null) {
                return 'the index algorithm is computed';
            }
            $options['algorithm'] = $algorithm;
        }
        if ($args[1] !== null) {
            $name = $reader->string($args[1]);
            if ($name === null) {
                return 'the index name is computed';
            }
        } elseif ($raw) {
            return 'a raw index needs a name';
        } else {
            $name = State::indexName($table->name, $columns, $kind === 'spatial' ? 'spatialindex' : $kind);
        }
        foreach (array_slice($links, 1) as $link) {
            $language = $link->name === 'language' ? $reader->string($link->args[0]->value ?? null) : null;
            if ($language !== null) {
                $options['language'] = $language;
            }
        }
        $table->addIndex(new Index($kind, $name, $columns, $options, $origin));

        return null;
    }

    /**
     * `$table->foreign(...)` and the reference, table and actions chained after it.
     *
     * @param list<Link> $links
     */
    private static function foreignCommand(Reader $reader, Table $table, array $links, Origin $origin): ?string
    {
        $args = Chain::bind($links[0]->args, ['columns', 'name']);
        if ($args === null) {
            return 'its arguments are spread';
        }
        $columns = $reader->strings($args[0]);
        if ($columns === null) {
            return "the key's columns are computed";
        }
        if ($args[1] !== null) {
            $name = $reader->string($args[1]);
            if ($name === null) {
                return "the key's name is computed";
            }
        } else {
            $name = State::indexName($table->name, $columns, 'foreign');
        }
        $key = new ForeignKey($name, $columns, null, [], $origin);
        $failed = self::keyModifiers($reader, $key, array_slice($links, 1));
        if ($failed !== null) {
            return $failed;
        }
        $table->addForeignKey($key);

        return null;
    }

    /**
     * A drop of an index or key, by name or by the columns Laravel names it after.
     *
     * @param list<Link> $links
     */
    private static function dropIndexCommand(Reader $reader, State $state, Table $table, string $method, array $links, Origin $origin): ?string
    {
        $kind = self::DROP_KINDS[$method];
        $index = $links[0]->args[0]->value ?? null;
        if ($index === null && $kind === 'primary') {
            $table->dropPrimary();

            return null;
        }
        $literal = $index === null ? null : $reader->literal($index);
        if ($literal?->kind === LiteralKind::Array) {
            $name = State::indexName($table->name, $literal->strings() ?? [], $kind);
        } else {
            $name = $literal?->toText();
            if ($name === null) {
                return 'the index name is computed';
            }
        }
        $dropped = match ($kind) {
            'foreign' => $table->dropForeignKey($name),
            'primary' => $table->dropPrimary(),
            default => $table->dropIndex($name),
        };
        if (!$dropped) {
            $state->notes[] = "{$origin->source}:{$origin->line} drops {$name} from {$table->name}, which doesn't have it";
        }

        return null;
    }

    /**
     * `dropConstrainedForeignId`, `dropForeignIdFor` and `dropConstrainedForeignIdFor`: the column, and its key unless
     * only the column goes.
     *
     * @param list<Link> $links
     */
    private static function dropForeignIdCommand(Reader $reader, State $state, Table $table, string $method, array $links, Origin $origin): ?string
    {
        $first = $links[0];
        if ($method === 'dropconstrainedforeignid') {
            $column = $reader->string($first->args[0]->value ?? null);
        } else {
            $args = Chain::bind($first->args, ['model', 'column']) ?? [];
            if (($args[1] ?? null) !== null) {
                $column = $reader->string($args[1]);
            } else {
                $model = $reader->string($args[0] ?? null);
                $column = $model === null ? null : Str::modelForeignKey($model);
            }
        }
        if ($column === null) {
            return 'the column name is computed';
        }
        if ($method !== 'dropforeignidfor') {
            $table->dropForeignKey(State::indexName($table->name, [$column], 'foreign'));
        }

        return self::dropColumns($state, $table, [$column], $origin);
    }

    /**
     * `dropColumn` with names or lists of them.
     *
     * @param list<Link> $links
     */
    private static function dropColumnCommand(Reader $reader, State $state, Table $table, array $links, Origin $origin): ?string
    {
        $names = [];
        foreach ($links[0]->args as $arg) {
            $more = $reader->strings($arg->value);
            if ($more === null || $arg->spread) {
                return 'the column names are computed';
            }
            array_push($names, ...$more);
        }

        return self::dropColumns($state, $table, $names, $origin);
    }

    /**
     * `renameColumn`, and the keys that reference the column, on its table or another of its connection; and
     * `renameIndex`.
     *
     * @param list<Link> $links
     */
    private static function renameCommand(Reader $reader, State $state, Table $table, string $method, array $links, Origin $origin): ?string
    {
        $args = Chain::bind($links[0]->args, ['from', 'to']) ?? [];
        [$from, $to] = [$reader->string($args[0] ?? null), $reader->string($args[1] ?? null)];
        if ($from === null || $to === null) {
            return 'the names are computed';
        }
        $renamed = false;
        if ($method === 'renamecolumn') {
            $renamed = $table->renameColumn($from, $to);
            // An external table's columns aren't all known; keys to it still follow the rename.
            if ($renamed || $table->external) {
                $state->renameReferenced($table, $from, $to);
            }
        } else {
            foreach ($table->indexes as $index) {
                if (strcasecmp($index->name, $from) === 0) {
                    $index->name = $to;
                    $renamed = true;
                    break;
                }
            }
        }
        if (!$renamed) {
            $state->notes[] = "{$origin->source}:{$origin->line} renames {$from} in {$table->name}, which doesn't have it";
        }

        return null;
    }

    /**
     * `dropMorphs`: the relation's two columns and their index.
     *
     * @param list<Link> $links
     */
    private static function dropMorphsCommand(Reader $reader, State $state, Table $table, array $links, Origin $origin): ?string
    {
        $args = Chain::bind($links[0]->args, ['name', 'indexName']) ?? [];
        $name = $reader->string($args[0] ?? null);
        if ($name === null) {
            return 'the relation name is computed';
        }
        $columns = ["{$name}_type", "{$name}_id"];
        $table->dropIndex($reader->string($args[1] ?? null) ?? State::indexName($table->name, $columns, 'index'));

        return self::dropColumns($state, $table, $columns, $origin);
    }

    /** @param list<string> $names */
    private static function dropColumns(State $state, Table $table, array $names, Origin $origin): null
    {
        foreach ($names as $name) {
            if (!$table->dropColumn($name) && !$table->external) {
                $state->notes[] = "{$origin->source}:{$origin->line} drops column {$name} from {$table->name}, which doesn't have it";
            }
        }

        return null;
    }
}
