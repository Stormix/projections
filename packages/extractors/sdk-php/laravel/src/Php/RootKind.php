<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What a chain of calls starts from. */
enum RootKind
{
    /** `Class::first(...)`: the class as written. */
    case Static;

    /** `$name->first(...)`: the variable's name. */
    case Variable;

    /** `name(...)`, a function call. */
    case Function;

    /** Anything else the first call is made on. */
    case Other;
}
