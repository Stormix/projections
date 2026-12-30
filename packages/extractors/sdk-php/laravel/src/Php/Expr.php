<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/**
 * An expression: its kind, where it is (its line and byte span), and the parts its kind has (`ExprKind` says which).
 * Nothing is evaluated.
 */
final class Expr
{
    /** A string's, number's, name's or variable's text; a property's or constant's name. */
    public ?string $value = null;

    /** Whether a string interpolates variables. */
    public bool $interpolated = false;

    /** @var list<Item> An array's items. */
    public array $items = [];

    public ?Callee $callee = null;

    /** @var list<Arg> A call's or `new`'s arguments. */
    public array $args = [];

    /** A property access's receiver. */
    public ?Expr $receiver = null;

    /** Whether a property access is `?->`. */
    public bool $nullsafe = false;

    /** A class constant's, static property's or `new`'s class. */
    public ?Expr $class = null;

    /** An index's target. */
    public ?Expr $target = null;

    /** An index's index, if written. */
    public ?Expr $index = null;

    /** An anonymous class's declaration. */
    public ?ClassNode $body = null;

    /** A closure's function. */
    public ?FunctionNode $function = null;

    /** An operator, as written (a binary one in lowercase). */
    public ?string $op = null;

    /** A unary operator's operand. */
    public ?Expr $operand = null;

    /** A binary operator's left side, or an assignment's target. */
    public ?Expr $left = null;

    /** A binary operator's right side, or an assignment's value. */
    public ?Expr $right = null;

    /** A ternary's condition. */
    public ?Expr $condition = null;

    /** A ternary's value when the condition holds; null for `?:`. */
    public ?Expr $then = null;

    /** A ternary's value when it doesn't. */
    public ?Expr $otherwise = null;

    public function __construct(
        public ExprKind $kind,
        /** The line it starts on. */
        public int $line,
        /** Its first byte's offset in the source. */
        public int $start,
        /** The offset just past its last byte. */
        public int $end,
    ) {}
}
