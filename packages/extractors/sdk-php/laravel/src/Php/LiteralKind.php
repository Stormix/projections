<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What a literal value is. */
enum LiteralKind
{
    case String;

    /** A number as written. */
    case Number;

    case Bool;

    case Null;

    /** An array's items: each one's key, if written, and its value. */
    case Array;
}
