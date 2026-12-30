<?php

declare(strict_types=1);

namespace GitHubNext\Projections\PhpApi\Parse;

/** What a token is. */
enum TokenKind
{
    /** An identifier, keyword or qualified name. */
    case Name;
    /** A variable, without its `$`. */
    case Variable;
    /** A string literal, heredoc or nowdoc, as written. */
    case Text;
    case Number;
    /** An operator or punctuation, the longest that matches. */
    case Symbol;
}
