<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What an expression is; `Expr` holds the parts each kind has. */
enum ExprKind
{
    /** A string's `value`, and whether it is `interpolated`. */
    case String;

    /** A number as written, its `value`. */
    case Number;

    /** A constant or function name as written (`true`, `null`, `PHP_EOL`, `__DIR__`, `App\Models\User`), its `value`. */
    case Name;

    /** A variable's name without its `$`, its `value`. */
    case Variable;

    /** An array's `items`. */
    case Array;

    /** A call: its `callee` and `args`. */
    case Call;

    /** `$receiver->name`: its `receiver`, `value` (the name) and whether it is `nullsafe`. */
    case Property;

    /** `Class::NAME` or `Class::class`: its `class` and `value` (the name). */
    case ClassConstant;

    /** `Class::$name`: its `class` and `value` (the name). */
    case StaticProperty;

    /** `$target[index]`: its `target` and `index`, if any. */
    case Index;

    /** `new`: its `class` (null for an anonymous class), `args`, and an anonymous class's `body`. */
    case New;

    /** A closure or arrow function, its `function`. */
    case Closure;

    /** A prefix operator `op` (`!`, `-`, a cast) and its `operand`. */
    case Unary;

    /** A binary operator `op`, lowercase, and its `left` and `right`. */
    case Binary;

    /** `condition ? then : otherwise`, `then` null for `?:`. */
    case Ternary;

    /** An assignment `op` of `value` to `target`. */
    case Assign;

    /** Anything else (`match`, variable variables, `list()` targets), kept only as its span. */
    case Other;
}
