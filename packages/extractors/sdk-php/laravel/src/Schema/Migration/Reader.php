<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Migration;

use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Php\Chain;
use GitHubNext\Projections\Laravel\Php\ClassNode;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\FunctionNode;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\MemberKind;
use GitHubNext\Projections\Laravel\Php\Names;
use GitHubNext\Projections\Laravel\Php\Parser;
use GitHubNext\Projections\Laravel\Php\RootKind;
use GitHubNext\Projections\Laravel\Php\Scope;
use GitHubNext\Projections\Laravel\Php\Stmt;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Php\SyntaxException;
use GitHubNext\Projections\Laravel\Schema\Origin;
use GitHubNext\Projections\Laravel\Schema\State;
use GitHubNext\Projections\Laravel\Schema\Unresolved;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * A migration file's `up()`, applied to the schema: the `Schema` facade's calls (`create`, `table`, `drop`,
 * `dropIfExists`, `rename`, `dropColumns`), conditions on what exists (`Schema::hasTable`, `hasColumn`), and calls to
 * the migration's own methods. What it can't follow is listed, never guessed. A statement that returns ends the method
 * or callback it is in, however deeply nested: `run` says whether one did.
 *
 * @internal
 */
final class Reader
{
    use Facade;
    use Conditions;

    public const string SCHEMA = 'Illuminate\\Support\\Facades\\Schema';

    public const string DB = 'Illuminate\\Support\\Facades\\DB';

    /** How deeply a migration's methods may call each other before the reader stops following them. */
    public const int MAX_DEPTH = 8;

    /** The longest an unresolved statement is quoted, in characters. */
    private const int QUOTE_LENGTH = 400;

    /** The static classes whose calls change no schema the reader reads. */
    private const array UNRELATED = ['Artisan', 'Log', 'Cache', 'Config'];

    /** @var array<string, Literal> The migration's properties with literal defaults (`$this->table`). */
    public array $properties = [];

    /** @var array<string, FunctionNode> The migration's methods, by lowercase name. */
    public array $methods = [];

    /** The migration's `$connection`, or `''`. */
    public string $connection = '';

    public int $depth = 0;

    /**
     * @param array<string, Literal> $variables the variables bound to literals
     * @param Macros $macros the team's `Blueprint::macro`s: a Blueprint method Laravel doesn't have applies what its
     *     macro does
     * @param ?int $at the line of the macro call being read, which what it expands to is at; null outside a macro
     */
    public function __construct(
        public readonly string $path,
        public readonly string $source,
        public readonly Names $names,
        public readonly Macros $macros,
        public array $variables = [],
        public readonly ?int $at = null,
    ) {}

    /**
     * Applies the migration at `path`, whose contents are `source`, to `state`, with the team's Blueprint `macros`.
     *
     * @throws SyntaxException PHP's lexer can't read the file
     */
    public static function apply(State $state, string $path, string $source, Macros $macros): void
    {
        $statements = Parser::parse($source, $path);
        $class = self::migrationClass($statements);
        if ($class === null) {
            $slash = strrpos($path, '/');
            $file = $slash === false ? $path : substr($path, $slash + 1);
            $state->unresolved[] = new Unresolved($file, 'the file declares no migration class with an up() method', new Origin($path, 1));

            return;
        }
        $reader = new self($path, $source, Names::of($statements), $macros);
        foreach ($class->members as $member) {
            if ($member->kind === MemberKind::Property && $member->default !== null && $member->name !== null) {
                $value = $reader->literal($member->default);
                if ($value !== null) {
                    $reader->properties[$member->name] = $value;
                }
            } elseif ($member->kind === MemberKind::Method && $member->function?->name !== null) {
                $reader->methods[strtolower($member->function->name)] = $member->function;
            }
        }
        $connection = isset($reader->properties['connection']) ? $reader->properties['connection']->toText() : null;
        if ($connection !== null) {
            $reader->connection = $connection;
        }
        $reader->run($state, $reader->methods['up']->body);
    }

    /**
     * The class a migration file returns or declares, with the `up()` it runs.
     *
     * @param list<Stmt> $statements
     */
    private static function migrationClass(array $statements): ?ClassNode
    {
        foreach ($statements as $statement) {
            $class = null;
            if ($statement->kind === StmtKind::Return && $statement->expr?->kind === ExprKind::New) {
                $class = $statement->expr->body;
            } elseif ($statement->kind === StmtKind::ClassDeclaration) {
                $class = $statement->class;
            } elseif ($statement->kind === StmtKind::NamespaceDeclaration && $statement->body !== null) {
                $class = self::migrationClass($statement->body);
            }
            foreach ($class === null ? [] : $class->members as $member) {
                if ($member->kind === MemberKind::Method && $member->function?->name !== null && strcasecmp($member->function->name, 'up') === 0) {
                    return $class;
                }
            }
        }

        return null;
    }

    /** A reader for what a macro called at `line` expands to, `source`, one level deeper. */
    public function expanded(string $source, int $line): self
    {
        $reader = new self($this->path, $source, $this->names, $this->macros, $this->variables, $this->at ?? $line);
        $reader->properties = $this->properties;
        $reader->methods = $this->methods;
        $reader->connection = $this->connection;
        $reader->depth = $this->depth + 1;

        return $reader;
    }

    public function origin(int $line): Origin
    {
        return new Origin($this->path, $this->at ?? $line);
    }

    /** An expression's source, with its whitespace collapsed, cut short when long. */
    public function text(Expr $expr): string
    {
        $collapsed = implode(' ', Unicode::words(substr($this->source, $expr->start, max(0, $expr->end - $expr->start))));
        $chars = Unicode::chars($collapsed);

        return count($chars) > self::QUOTE_LENGTH ? implode('', array_slice($chars, 0, self::QUOTE_LENGTH - 1)) . '…' : $collapsed;
    }

    public function literal(Expr $expr): ?Literal
    {
        if ($expr->kind === ExprKind::Property && $expr->receiver?->kind === ExprKind::Variable && $expr->receiver->value === 'this') {
            return $this->properties[(string) $expr->value] ?? null;
        }
        $slash = strrpos($this->path, '/');

        return (new Scope($this->names, $this->variables, $slash === false ? '' : substr($this->path, 0, $slash)))->literal($expr);
    }

    public function string(?Expr $expr): ?string
    {
        return $expr === null ? null : $this->literal($expr)?->toText();
    }

    /**
     * A string or a list of strings: `'email'`, `['first', 'last']`.
     *
     * @return list<string>|null
     */
    public function strings(?Expr $expr): ?array
    {
        return $expr === null ? null : $this->literal($expr)?->strings();
    }

    public function unresolved(State $state, Expr $expr, string $reason): void
    {
        $state->unresolved[] = new Unresolved($this->text($expr), $reason, $this->origin($expr->line));
    }

    private function unresolvedStatement(State $state, Stmt $statement, string $reason): void
    {
        $text = substr($this->source, $statement->start, max(0, $statement->end - $statement->start));
        $first = explode("\n", $text, 2)[0];
        $first = str_ends_with($first, "\r") ? substr($first, 0, -1) : $first;
        $state->unresolved[] = new Unresolved(Unicode::trim($first), $reason, $this->origin($statement->line));
    }

    /**
     * Applies statements to the schema, until one returns: a `return` in a branch taken ends the method it is in.
     * Whether one returned.
     *
     * @param list<Stmt> $statements
     */
    public function run(State $state, array $statements): bool
    {
        foreach ($statements as $statement) {
            $returned = match ($statement->kind) {
                StmtKind::Expr => $this->expr($state, $statement->expr),
                StmtKind::If => $this->branch($state, $statement),
                StmtKind::Block, StmtKind::Try => $this->run($state, $statement->body ?? []),
                StmtKind::Return => true,
                StmtKind::Loop => $this->unresolvedStatement($state, $statement, "a loop's changes depend on its values"),
                StmtKind::Unparsed => $this->unresolvedStatement($state, $statement, (string) $statement->reason),
                default => false,
            };
            if ($returned === true) {
                return true;
            }
        }

        return false;
    }

    /** An `if`: the branch its conditions on the schema take, or, when a condition depends on more, none, listed. */
    private function branch(State $state, Stmt $statement): bool
    {
        $taken = null;
        foreach ($statement->branches as [$condition, $body]) {
            $holds = $this->condition($state, null, $condition);
            if ($holds === true) {
                $taken = $body;
                break;
            } elseif ($holds === null) {
                $this->unresolvedStatement($state, $statement, 'the condition depends on more than the schema');

                return false;
            }
        }
        $taken ??= $statement->otherwise;

        return $taken !== null && $this->run($state, $taken);
    }

    private function expr(State $state, ?Expr $expr): bool
    {
        if ($expr === null) {
            return false;
        } elseif ($expr->kind === ExprKind::Assign) {
            if ($expr->left?->kind === ExprKind::Variable) {
                $value = $expr->op === '=' && $expr->right !== null ? $this->literal($expr->right) : null;
                if ($value === null) {
                    unset($this->variables[(string) $expr->left->value]);
                } else {
                    $this->variables[(string) $expr->left->value] = $value;
                }
            }
            // An assignment changes no schema, unless its value does.
            if ($expr->right?->kind === ExprKind::Call) {
                $this->expr($state, $expr->right);
            }

            return false;
        }
        $calls = Chain::of($expr);
        if ($calls === null) {
            $this->unresolved($state, $expr, 'not a schema builder call');

            return false;
        }
        $schema = $this->schemaCall($calls);
        if ($schema !== null) {
            $this->schema($state, $schema[0], $schema[1], $expr);
        } elseif ($calls->rootKind === RootKind::Static && $this->names->is((string) $calls->root, self::DB)) {
            if (in_array(strtolower($calls->links[0]->name), ['table', 'insert', 'update', 'delete', 'query'], true)) {
                $this->skip($state, $expr, 'changes rows, not the schema');
            } else {
                $this->unresolved($state, $expr, "runs SQL, which Projections doesn't interpret");
            }
        } elseif ($calls->fromVariable('this') && count($calls->links) === 1) {
            $this->own($state, $calls, $expr);
        } elseif ($calls->rootKind === RootKind::Static && (in_array(ltrim((string) $calls->root, '\\'), self::UNRELATED, true) || str_ends_with((string) $calls->root, 'Seeder'))) {
            $this->skip($state, $expr, 'changes no schema Projections reads');
        } else {
            $this->unresolved($state, $expr, 'not a schema builder call');
        }

        return false;
    }

    /** A call to one of the migration's own methods, `$this->createIndexes()`: its body, when it takes no arguments. */
    private function own(State $state, Chain $calls, Expr $expr): void
    {
        $link = $calls->links[0];
        $function = $this->methods[strtolower($link->name)] ?? null;
        if ($function === null || $link->args !== [] || $function->params !== [] || $this->depth >= self::MAX_DEPTH) {
            $this->unresolved($state, $expr, 'calls a method with arguments');

            return;
        }
        $saved = $this->variables;
        $this->variables = [];
        $this->depth++;
        $this->run($state, $function->body);
        $this->depth--;
        $this->variables = $saved;
    }

    private function skip(State $state, Expr $expr, string $reason): void
    {
        $state->skipped[] = new Unresolved($this->text($expr), $reason, $this->origin($expr->line));
    }

    /**
     * The body of a closure passed as a callback, and its first parameter's name.
     *
     * @return array{FunctionNode, ?string}|null
     */
    public static function callback(?Expr $expr): ?array
    {
        if ($expr?->kind !== ExprKind::Closure || $expr->function === null) {
            return null;
        }

        return [$expr->function, $expr->function->params[0]->name ?? null];
    }
}
