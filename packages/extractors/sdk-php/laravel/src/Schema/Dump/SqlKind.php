<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Schema\Dump;

/** What a SQL token is. */
enum SqlKind
{
    case Word;

    /** A quoted name: `` `users` `` or `"users"`. */
    case Quoted;

    case String;

    case Number;

    case Punct;
}
