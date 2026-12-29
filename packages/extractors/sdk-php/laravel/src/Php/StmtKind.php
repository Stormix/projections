<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What a statement is; `Stmt` holds the parts each kind has. */
enum StmtKind
{
    /** An expression statement, its `expr`. */
    case Expr;

    /** `return`, its `expr` if any. */
    case Return;

    /** `if`, its `elseif`s and its `else`: `branches` and `otherwise`. */
    case If;

    /** `foreach`, `for`, `while`, `do` or `switch`: its `keyword`, its `header`'s expressions and its `body`. */
    case Loop;

    /** `try`: its `body`, `catches` and `finally`. */
    case Try;

    /** `{ … }`, its `body`. */
    case Block;

    /** `namespace`, its `name` and its `body` when it has braces. */
    case NamespaceDeclaration;

    /** `use` imports of classes, its `imports`. `use function` and `use const` imports aren't listed. */
    case Use;

    /** A class, interface, trait or enum, its `class`. */
    case ClassDeclaration;

    /** A function declaration, its `function`. */
    case FunctionDeclaration;

    /** A statement read but not modeled: `declare`, `echo`, `global`, `static`, `unset`, `break`, `const` and the like. */
    case Other;

    /** A statement the reader couldn't read, with why: its `reason`. */
    case Unparsed;
}
