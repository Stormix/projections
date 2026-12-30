<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** A statement: its kind, where it is (its line and byte span), and the parts its kind has (`StmtKind` says which). */
final class Stmt
{
    /** An expression statement's expression, or what a `return` returns. */
    public ?Expr $expr = null;

    /** @var list<array{Expr, list<Stmt>}> An `if`'s conditions and the statements each takes. */
    public array $branches = [];

    /** @var list<Stmt>|null An `if`'s `else`. */
    public ?array $otherwise = null;

    /** A loop's keyword. */
    public ?string $keyword = null;

    /** @var list<Expr> A loop's header. */
    public array $header = [];

    /** @var list<Stmt>|null A loop's, `try`'s or block's statements; a namespace's, when it has braces. */
    public ?array $body = null;

    /** @var list<list<Stmt>> A `try`'s catches. */
    public array $catches = [];

    /** @var list<Stmt>|null A `try`'s `finally`. */
    public ?array $finally = null;

    /** A namespace's name. */
    public ?string $name = null;

    /** @var list<array{string, string}> Each class a `use` imports, and its alias. */
    public array $imports = [];

    public ?ClassNode $class = null;

    public ?FunctionNode $function = null;

    /** Why an unparsed statement couldn't be read. */
    public ?string $reason = null;

    public function __construct(
        public StmtKind $kind,
        public int $line,
        public int $start,
        public int $end,
    ) {}
}
