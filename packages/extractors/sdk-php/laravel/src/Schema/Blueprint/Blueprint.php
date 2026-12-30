<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Blueprint;

use GitHubNext\Projections\Extractor\ExtractorFailedException;
use GitHubNext\Projections\Laravel\CannotExpandException;
use GitHubNext\Projections\Laravel\Macro;
use GitHubNext\Projections\Laravel\MacroCall;
use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\FunctionNode;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Parser;
use GitHubNext\Projections\Laravel\Php\Stmt;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Php\SyntaxException;
use GitHubNext\Projections\Laravel\Schema\Columns;
use GitHubNext\Projections\Laravel\Schema\Migration\Reader;
use GitHubNext\Projections\Laravel\Schema\Origin;
use GitHubNext\Projections\Laravel\Schema\State;
use GitHubNext\Projections\Laravel\Schema\Table;

/**
 * A Blueprint callback (`function (Blueprint $table) { ... }`) applied to its table: the columns it adds or changes
 * with their modifiers, the indexes and foreign keys it adds, and what it drops and renames.
 *
 * @internal
 */
final class Blueprint
{
    use Commands;
    use Definitions;

    /** The variable a Blueprint macro's PHP calls the Blueprint. */
    private const string MACRO_BLUEPRINT = 'table';

    /** The table commands that set one of its options, with the option's value as their argument. */
    private const array OPTIONS = ['comment', 'engine', 'charset', 'collation'];

    private function __construct() {}

    /** Runs the callback `function`, whose Blueprint is `$variable`, on table `name`: a new one when `create`. */
    public static function apply(Reader $reader, State $state, string $connection, string $name, bool $create, FunctionNode $function, string $variable, Origin $origin): void
    {
        $at = null;
        if ($create) {
            $table = new Table($name, $connection, $origin);
        } else {
            $state->tableForChange($connection, $name, $origin);
            $at = $state->find($connection, $name) ?? 0;
            $table = $state->tables[$at];
            array_splice($state->tables, $at, 1);
        }
        $effects = new Effects($create ? null : clone $table);
        $saved = $reader->variables;
        self::run($reader, $state, $table, $variable, $function->body, $effects);
        $reader->variables = $saved;
        if ($effects->drop) {
            return;
        }
        if ($effects->rename !== null) {
            $from = $table->name;
            $table->name = $effects->rename;
            $state->renameKeys($connection, $from, $effects->rename);
        }
        if ($at === null) {
            $state->create($table);
        } else {
            array_splice($state->tables, min($at, count($state->tables)), 0, [$table]);
        }
    }

    /**
     * Applies the callback's statements to the table, until one returns: a `return` in a branch taken ends the
     * callback. Whether one returned.
     *
     * @param list<Stmt> $body
     */
    private static function run(Reader $reader, State $state, Table $table, string $variable, array $body, Effects $effects): bool
    {
        foreach ($body as $statement) {
            if ($statement->kind === StmtKind::Expr && $statement->expr !== null) {
                self::command($reader, $state, $table, $variable, $statement->expr, $effects);
            } elseif ($statement->kind === StmtKind::If) {
                $branch = self::taken($reader, $state, $effects, $statement);
                if ($branch !== null && self::run($reader, $state, $table, $variable, $branch, $effects)) {
                    return true;
                }
            } elseif ($statement->kind === StmtKind::Block || $statement->kind === StmtKind::Try) {
                if (self::run($reader, $state, $table, $variable, $statement->body ?? [], $effects)) {
                    return true;
                }
            } elseif ($statement->kind === StmtKind::Return) {
                // An arrow function's body is its returned expression: `fn (Blueprint $table) => $table->text('notes')`.
                if ($statement->expr !== null) {
                    self::command($reader, $state, $table, $variable, $statement->expr, $effects);
                }

                return true;
            } elseif ($statement->kind === StmtKind::Loop) {
                $reader->unresolved($state, $statement->header[0] ?? self::statementExpr($statement), "a loop's changes depend on its values");
            } elseif ($statement->kind === StmtKind::Unparsed) {
                $reader->unresolved($state, self::statementExpr($statement), (string) $statement->reason);
            }
        }

        return false;
    }

    /**
     * The branch of an `if` in the callback its conditions take, asked of the table as it was before the callback;
     * none when a condition depends on more than the schema, listed.
     *
     * @return list<Stmt>|null
     */
    private static function taken(Reader $reader, State $state, Effects $effects, Stmt $statement): ?array
    {
        foreach ($statement->branches as [$condition, $branch]) {
            $holds = $reader->condition($state, $effects->before, $condition);
            if ($holds === true) {
                return $branch;
            } elseif ($holds === null) {
                $reader->unresolved($state, $condition, 'the condition depends on more than the schema');

                return null;
            }
        }

        return $statement->otherwise;
    }

    /** A statement as an expression spanning it, to quote. */
    private static function statementExpr(Stmt $statement): Expr
    {
        return new Expr(ExprKind::Other, $statement->line, $statement->start, $statement->end);
    }

    private static function command(Reader $reader, State $state, Table $table, string $variable, Expr $expr, Effects $effects): void
    {
        if ($expr->kind === ExprKind::Assign) {
            self::assignment($reader, $state, $table, $variable, $expr);

            return;
        }
        $calls = Chain::of($expr);
        if ($calls === null || !$calls->fromVariable($variable)) {
            $reader->unresolved($state, $expr, 'not a Blueprint call');

            return;
        }
        $origin = $reader->origin($expr->line);
        $first = $calls->links[0];
        $method = strtolower($first->name);
        $params = Columns::params($method);
        if ($params !== null) {
            self::column($reader, $state, $table, $calls->links, $params, $expr, $origin);

            return;
        }
        $failed = self::tableCommand($reader, $state, $table, $method, $calls->links, $origin, $effects);
        if ($failed === false) {
            $macro = $reader->macros->get($first->name);
            if ($macro !== null && count($calls->links) === 1) {
                self::expandMacro($reader, $state, $table, $macro, $first, $expr, $effects);

                return;
            }
            $failed = $macro === null ? "a Blueprint method Projections doesn't apply" : 'calls a method on what a macro adds';
        }
        if (is_string($failed)) {
            $reader->unresolved($state, $expr, $failed);
        }
    }

    /** An assignment in a callback: a table option (`$table->engine = 'InnoDB'`), or a variable. */
    private static function assignment(Reader $reader, State $state, Table $table, string $variable, Expr $expr): void
    {
        $target = $expr->left;
        $value = $expr->right === null ? null : $reader->literal($expr->right);
        if ($target?->kind === ExprKind::Property && $target->receiver?->kind === ExprKind::Variable && $target->receiver->value === $variable) {
            if ($value === null) {
                $reader->unresolved($state, $expr, 'the table option is computed');
            } else {
                $table->options[(string) $target->value] = self::jsonValue($value);
            }
        } elseif ($target?->kind === ExprKind::Variable) {
            if ($value === null) {
                unset($reader->variables[(string) $target->value]);
            } else {
                $reader->variables[(string) $target->value] = $value;
            }
        } else {
            $reader->unresolved($state, $expr, 'not a Blueprint call');
        }
    }

    /**
     * A command on the table that isn't a column method: null when it applied, why when it couldn't, or false when
     * Laravel has no such method.
     *
     * @param list<Link> $links
     */
    private static function tableCommand(Reader $reader, State $state, Table $table, string $method, array $links, Origin $origin, Effects $effects): string|false|null
    {
        $argument = $links[0]->args[0]->value ?? null;

        return match (true) {
            in_array($method, ['primary', 'unique', 'index', 'fulltext', 'spatialindex', 'rawindex'], true) => self::indexCommand($reader, $table, $method, $links, $origin),
            $method === 'foreign' => self::foreignCommand($reader, $table, $links, $origin),
            in_array($method, ['dropprimary', 'dropunique', 'dropindex', 'dropfulltext', 'dropspatialindex', 'dropforeign'], true) => self::dropIndexCommand($reader, $state, $table, $method, $links, $origin),
            in_array($method, ['dropconstrainedforeignid', 'dropforeignidfor', 'dropconstrainedforeignidfor'], true) => self::dropForeignIdCommand($reader, $state, $table, $method, $links, $origin),
            $method === 'dropcolumn' => self::dropColumnCommand($reader, $state, $table, $links, $origin),
            $method === 'renamecolumn' || $method === 'renameindex' => self::renameCommand($reader, $state, $table, $method, $links, $origin),
            $method === 'dropmorphs' => self::dropMorphsCommand($reader, $state, $table, $links, $origin),
            in_array($method, ['droptimestamps', 'droptimestampstz', 'dropdatetimes'], true) => self::dropColumns($state, $table, ['created_at', 'updated_at'], $origin),
            in_array($method, ['dropsoftdeletes', 'dropsoftdeletestz', 'dropsoftdeletesdatetime'], true) => self::dropColumns($state, $table, [$reader->string($argument) ?? 'deleted_at'], $origin),
            $method === 'dropremembertoken' => self::dropColumns($state, $table, ['remember_token'], $origin),
            $method === 'drop' || $method === 'dropifexists' => $effects->dropped(),
            $method === 'rename' => self::rename($reader->string($argument), $effects),
            in_array($method, self::OPTIONS, true) => self::option($table, $method, $reader->string($argument)),
            $method === 'temporary' => self::option($table, 'temporary', true),
            $method === 'create' => null,
            default => false,
        };
    }

    /** Why a `rename` can't apply: its new name is computed; otherwise null, the rename noted in `effects`. */
    private static function rename(?string $to, Effects $effects): ?string
    {
        if ($to === null) {
            return 'the new name is computed';
        }
        $effects->rename = $to;

        return null;
    }

    /** Sets the table option `name` to `value`; why it can't when `value` is computed. */
    private static function option(Table $table, string $name, string|bool|null $value): ?string
    {
        if ($value === null) {
            return 'the table option is computed';
        }
        $table->options[$name] = $value;

        return null;
    }

    /**
     * A team's `Blueprint::macro` call: what its macro `expand` expands `link`'s call to, applied to the table with the
     * Blueprint as `$table`, at the call's line. What it can't apply is listed as unresolved there.
     */
    private static function expandMacro(Reader $reader, State $state, Table $table, Macro $macro, Link $link, Expr $expr, Effects $effects): void
    {
        foreach ($link->args as $arg) {
            if ($arg->spread) {
                $reader->unresolved($state, $expr, "spreads its arguments, so its macro can't tell which is which");

                return;
            }
        }
        $call = new MacroCall(
            $link->name,
            array_map(static fn ($arg): string => substr($reader->source, $arg->value->start, max(0, $arg->value->end - $arg->value->start)), $link->args),
            array_map(static fn ($arg): ?string => $arg->name, $link->args),
            array_map(static fn ($arg) => $reader->literal($arg->value), $link->args),
        );
        try {
            $source = $macro->expand($call);
        } catch (CannotExpandException $reason) {
            $reader->unresolved($state, $expr, $reason->getMessage());

            return;
        }
        try {
            $statements = Parser::parse($source, $reader->path);
        } catch (SyntaxException | ExtractorFailedException $error) {
            // The macro's PHP is a string or heredoc left open, or ends before a control structure's body.
            $reader->unresolved($state, $expr, "its macro's PHP Projections can't read: {$error->getMessage()}");

            return;
        }
        if ($reader->depth >= Reader::MAX_DEPTH) {
            $reader->unresolved($state, $expr, 'the macro expands to itself');

            return;
        }
        self::run($reader->expanded($source, $expr->line), $state, $table, self::MACRO_BLUEPRINT, $statements, $effects);
    }
}
