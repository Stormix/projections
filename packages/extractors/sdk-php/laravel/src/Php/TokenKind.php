<?php

declare(strict_types=1);

namespace GitHubNext\Projections\Laravel\Php;

/** What a token of PHP source is. */
enum TokenKind
{
    /** An identifier, keyword or qualified name, as one token: `Route`, `\Foo\Bar`, `namespace\x`. */
    case Name;

    /** `$name`, its text including the `$`. */
    case Variable;

    case Number;

    /** `'…'`, `"…"`, a heredoc or nowdoc, or a backtick command. */
    case String;

    /** `/** … *\/`. */
    case DocComment;

    /** `#[`. */
    case AttributeOpen;

    /** An operator or punctuation, the longest that matches. */
    case Punct;
}
