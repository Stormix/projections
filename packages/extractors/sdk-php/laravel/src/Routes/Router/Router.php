<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Routes\Router;

use GitHubNext\Projections\Laravel\Macros;
use GitHubNext\Projections\Laravel\Php\CalleeKind;
use GitHubNext\Projections\Laravel\Php\Expr;
use GitHubNext\Projections\Laravel\Php\ExprKind;
use GitHubNext\Projections\Laravel\Php\FunctionNode;
use GitHubNext\Projections\Laravel\Php\Link;
use GitHubNext\Projections\Laravel\Php\Literal;
use GitHubNext\Projections\Laravel\Php\Parser;
use GitHubNext\Projections\Laravel\Php\LiteralKind;
use GitHubNext\Projections\Laravel\Php\MemberKind;
use GitHubNext\Projections\Laravel\Php\Names;
use GitHubNext\Projections\Laravel\Php\Scope;
use GitHubNext\Projections\Laravel\Php\Stmt;
use GitHubNext\Projections\Laravel\Php\StmtKind;
use GitHubNext\Projections\Laravel\Php\SyntaxException;
use GitHubNext\Projections\Laravel\Php\ClassNode;
use GitHubNext\Projections\Laravel\Routes\Group;
use GitHubNext\Projections\Laravel\Routes\ResourceNames;
use GitHubNext\Projections\Laravel\Routes\Unresolved;
use GitHubNext\Projections\Laravel\Unicode;

/**
 * Route files evaluated as Laravel's router evaluates them: the `Route` facade's verbs, groups and resources, with the
 * attributes chained before them and the modifiers chained after, closures and included files run in their group,
 * conditions recorded as written, and loops over literal lists expanded. What needs the running application is listed
 * as unresolved, never guessed.
 *
 * @internal
 */
final class Router
{
    use Chains;
    use Constants;
    use Declarations;
    use Expansion;
    use Groups;
    use Modifiers;
    use ResourceModifiers;
    use Statements;

    private const string ROUTE = 'Illuminate\\Support\\Facades\\Route';

    /** Facades a provider calls that declare no routes. */
    private const array NOT_ROUTES = ['parent', 'RateLimiter', 'Gate', 'View', 'Blade', 'Vite', 'Event', 'URL', 'Model'];

    /** Facades whose calls add a package's routes, which aren't expanded. */
    private const array PACKAGES = ['Broadcast', 'Volt', 'Folio', 'Livewire', 'Fortify', 'Passport', 'Sanctum'];

    /** How deeply included files and called methods may nest before the reader stops following them. */
    private const int MAX_DEPTH = 12;

    /** The longest a declaration is quoted, in characters. */
    private const int QUOTE_LENGTH = 300;

    /** `Route::redirect`'s default status, and `permanentRedirect`'s. */
    private const string REDIRECT_STATUS = '302';
    private const string PERMANENT_REDIRECT_STATUS = '301';

    /** `whereUuid`'s and `whereUlid`'s patterns, as Laravel's `RouteRegexConstraints` writes them. */
    private const string UUID_PATTERN = '[\\da-fA-F]{8}-[\\da-fA-F]{4}-[\\da-fA-F]{4}-[\\da-fA-F]{4}-[\\da-fA-F]{12}';
    private const string ULID_PATTERN = '[0-7][0-9a-hjkmnp-tv-zA-HJKMNP-TV-Z]{25}';

    public Read $out;

    /** @var list<string> The files being read, innermost last. */
    private array $stack = [];

    /** Whether a `return` was reached unconditionally in the body being run, which ends it. */
    private bool $returned = false;

    /** @var array<array-key, string> `Route::pattern()`'s global parameter patterns. */
    private array $patterns = [];

    private int $depth = 0;

    /** @var \Closure(string): ?string */
    private \Closure $read;

    /**
     * @param string $root the application's directory: `''` or ending in `/`
     * @param callable(string): ?string $read a repository-relative file's contents, or null when it can't be read
     * @param Macros $macros the team's `Route::macro`s: a `Route::` method Laravel doesn't have expands to what its
     *     macro does
     */
    public function __construct(public readonly string $root, callable $read, private readonly Macros $macros)
    {
        $this->read = $read(...);
        $this->out = new Read();
    }

    public function source(string $path): ?string
    {
        return ($this->read)($path);
    }

    /** Whether a route file has been read. */
    public function visited(string $path): bool
    {
        foreach ($this->out->files as [$file]) {
            if ($file === $path) {
                return true;
            }
        }

        return false;
    }

    /** `text` with its whitespace collapsed, cut short when long, for display. */
    public static function quote(string $text): string
    {
        $words = [];
        $word = '';
        foreach (Unicode::chars($text) as $c) {
            if (Unicode::isWhitespace($c)) {
                if ($word !== '') {
                    $words[] = $word;
                    $word = '';
                }
            } else {
                $word .= $c;
            }
        }
        if ($word !== '') {
            $words[] = $word;
        }

        return self::shortened(implode(' ', $words), self::QUOTE_LENGTH);
    }

    /** `text`, or its first `length - 1` characters and `…` when it has more than `length`. */
    public static function shortened(string $text, int $length): string
    {
        $chars = Unicode::chars($text);

        return count($chars) > $length ? implode('', array_slice($chars, 0, $length - 1)) . '…' : $text;
    }

    /** `path` with its `.` and empty segments dropped and each `..` climbing one; null when it climbs out. */
    public static function normalize(string $path): ?string
    {
        $parts = [];
        foreach (explode('/', $path) as $part) {
            if ($part === '' || $part === '.') {
                continue;
            } elseif ($part === '..') {
                if ($parts === []) {
                    return null;
                }
                array_pop($parts);
            } else {
                $parts[] = $part;
            }
        }

        return implode('/', $parts);
    }

    /**
     * The literal value of `expr`: a literal, `$this->property`, a class constant its class's file declares as a
     * literal, or a path `base_path()`, `app_path()` or `__DIR__` builds, as a repository-relative path.
     */
    public function literal(Env $env, Expr $expr): ?Literal
    {
        if ($expr->kind === ExprKind::Property && $expr->receiver?->kind === ExprKind::Variable && $expr->receiver->value === 'this') {
            return $env->properties[(string) $expr->value] ?? null;
        } elseif ($expr->kind === ExprKind::Call && $expr->callee?->kind === CalleeKind::Function && in_array($expr->callee->name, ['base_path', 'app_path', 'database_path'], true)) {
            return $this->path($env, (string) $expr->callee->name, $expr->args[0]->value ?? null);
        } elseif ($expr->kind === ExprKind::Binary && $expr->op === '.' && $expr->left !== null && $expr->right !== null) {
            $left = $this->literal($env, $expr->left)?->toText();
            $right = $left === null ? null : $this->literal($env, $expr->right)?->toText();

            return $right === null ? null : Literal::string($left . $right);
        } elseif ($expr->kind === ExprKind::ClassConstant && strcasecmp((string) $expr->value, 'class') !== 0) {
            return $expr->class?->kind === ExprKind::Name ? $this->classConstant($env, (string) $expr->class->value, (string) $expr->value) : null;
        } elseif ($expr->kind === ExprKind::Array) {
            // Each item read as this reads it, so an array can hold class constants and properties.
            $items = [];
            foreach ($expr->items as $item) {
                if ($item->spread) {
                    return null;
                }
                $key = null;
                if ($item->key !== null) {
                    $key = $this->literal($env, $item->key);
                    if ($key === null) {
                        return null;
                    }
                }
                $value = $this->literal($env, $item->value);
                if ($value === null) {
                    return null;
                }
                $items[] = [$key, $value];
            }

            return Literal::array($items);
        }

        return (new Scope($env->names, $env->variables, $env->directory()))->literal($expr);
    }

    /** The path `function` (`base_path`, `app_path` or `database_path`) gives for `relative`, repository-relative. */
    private function path(Env $env, string $function, ?Expr $relative): ?Literal
    {
        $text = '';
        if ($relative !== null) {
            $text = $this->literal($env, $relative)?->toText();
            if ($text === null) {
                return null;
            }
        }
        $base = match ($function) {
            'app_path' => "{$this->root}app",
            'database_path' => "{$this->root}database",
            default => rtrim($this->root, '/'),
        };

        return Literal::string(Group::joinPaths($base, $text));
    }

    public function string(Env $env, ?Expr $expr): ?string
    {
        return $expr === null ? null : $this->literal($env, $expr)?->toText();
    }

    /**
     * The strings of every argument: `middleware('auth', 'verified')` or `middleware(['auth', 'verified'])`.
     *
     * @return list<string>|null
     */
    public function strings(Env $env, Link $link): ?array
    {
        $all = [];
        foreach ($link->args as $arg) {
            if ($arg->spread) {
                return null;
            }
            $strings = $this->literal($env, $arg->value)?->strings();
            if ($strings === null) {
                return null;
            }
            array_push($all, ...$strings);
        }

        return $all;
    }

    public function unresolved(Env $env, Expr $expr, string $reason, Group $group): void
    {
        $this->out->unresolved[] = new Unresolved($env->text($expr), $reason, $group->conditions, $env->path, $expr->line);
    }

    private function unresolvedStatement(Env $env, Stmt $statement, string $reason, Group $group): void
    {
        $text = substr($env->source, $statement->start, max(0, $statement->end - $statement->start));
        $this->out->unresolved[] = new Unresolved(self::quote(self::firstLine($text)), $reason, $group->conditions, $env->path, $statement->line);
    }

    /** `text`'s first line, without its line ending, as Rust's `lines` gives it. */
    public static function firstLine(string $text): string
    {
        $line = explode("\n", $text, 2)[0];

        return str_ends_with($line, "\r") ? substr($line, 0, -1) : $line;
    }

    /**
     * Reads the route file at `path` (repository-relative) in `group`. `registered` when the application's routing
     * registration (or a file it reads) includes it; `env` and `expr` are where it is included from, if anywhere.
     */
    public function file(string $path, Group $group, bool $registered, ?Env $env = null, ?Expr $expr = null): void
    {
        $normalized = self::normalize($path);
        if ($normalized === null) {
            if ($env !== null && $expr !== null) {
                $this->unresolved($env, $expr, 'the file is outside the repository', $group);
            }

            return;
        }
        $path = $normalized;
        $fail = function (string $reason) use ($env, $expr, $group, $path): void {
            if ($env !== null && $expr !== null) {
                $this->unresolved($env, $expr, $reason, $group);
            } else {
                $this->out->unresolved[] = new Unresolved($path, $reason, $group->conditions, $path, 1);
            }
        };
        if (in_array($path, $this->stack, true) || $this->depth >= self::MAX_DEPTH) {
            $fail('the file includes itself');

            return;
        }
        $source = $this->source($path);
        if ($source === null) {
            $fail("{$path} isn't in the repository");

            return;
        }
        try {
            $statements = Parser::parse($source, $path);
        } catch (SyntaxException $error) {
            $fail("PHP Projections can't read: {$error->getMessage()}");

            return;
        }
        if (!$this->visited($path)) {
            $this->out->files[] = [$path, $registered];
        }
        $file = new Env($path, $source, Names::of($statements));
        $this->stack[] = $path;
        $this->depth++;
        $this->body($file, $statements, $group);
        $this->depth--;
        array_pop($this->stack);
    }

    /** Runs a class's method by name, if it has one that takes nothing. Whether it did. */
    public function method(Env $env, string $name, Group $group): bool
    {
        $function = $env->methods[strtolower($name)] ?? null;
        if ($function === null || $this->depth >= self::MAX_DEPTH || $function->params !== []) {
            return false;
        }
        $this->depth++;
        $this->body($env, $function->body, $group);
        $this->depth--;

        return true;
    }

    /** What was read, the application's global patterns applied to the parameters of routes that don't constrain them. */
    public function finish(): Read
    {
        foreach ($this->out->routes as $route) {
            foreach ($route->parameters() as $parameter) {
                if (array_key_exists($parameter, $this->patterns) && !array_key_exists($parameter, $route->wheres)) {
                    $route->wheres[$parameter] = $this->patterns[$parameter];
                }
            }
        }

        return $this->out;
    }

    /** A resource's `names`: one base name, or a name per action. */
    private static function namesOf(Literal $names): ResourceNames
    {
        if ($names->kind === LiteralKind::Array) {
            $each = [];
            foreach ($names->items as [$key, $value]) {
                $action = $key?->toText();
                $name = $value->toText();
                if ($action !== null && $name !== null) {
                    $each[$action] = $name;
                }
            }

            return ResourceNames::each($each);
        }
        $base = $names->toText();

        return $base === null ? ResourceNames::default() : ResourceNames::base($base);
    }

    /**
     * The class a provider or bootstrap file declares: the first at the top level or in a namespace block.
     *
     * @param list<Stmt> $statements
     */
    public static function declaredClass(array $statements): ?ClassNode
    {
        foreach ($statements as $statement) {
            if ($statement->kind === StmtKind::ClassDeclaration) {
                return $statement->class;
            } elseif ($statement->kind === StmtKind::NamespaceDeclaration && $statement->body !== null) {
                foreach ($statement->body as $inner) {
                    if ($inner->kind === StmtKind::ClassDeclaration) {
                        return $inner->class;
                    }
                }
            }
        }

        return null;
    }

    /**
     * The class a provider or bootstrap file declares: its properties with literal defaults, and its methods by
     * lowercase name.
     *
     * @param list<Stmt> $statements
     *
     * @return array{array<string, Literal>, array<string, FunctionNode>}|null
     */
    public function classMembers(array $statements, Env $env): ?array
    {
        $class = self::declaredClass($statements);
        if ($class === null) {
            return null;
        }
        $properties = [];
        $methods = [];
        foreach ($class->members as $member) {
            if ($member->kind === MemberKind::Property && $member->default !== null && $member->name !== null) {
                $value = $this->literal($env, $member->default);
                if ($value !== null) {
                    $properties[$member->name] = $value;
                }
            } elseif ($member->kind === MemberKind::Method && $member->function?->name !== null) {
                $methods[strtolower($member->function->name)] = $member->function;
            }
        }

        return [$properties, $methods];
    }
}
