namespace GitHubNext.Projections.Extractors.Aspire.Lexing;

/// <summary>What a token is.</summary>
internal enum TokenKind
{
    Ident,

    /// <summary>A string literal: its value (<see cref="Token.Value"/>) when constant, none when interpolated with holes.</summary>
    Str,
    Number,
    Char,
    Punct,
}

/// <summary>A token: its kind, its source text (for a string, as written), the line it starts on and a string's value.</summary>
/// <param name="Kind">What it is.</param>
/// <param name="Text">Its source text.</param>
/// <param name="Line">The line it starts on, from 1.</param>
/// <param name="Value">A string literal's constant value; <see langword="null"/> when it has none, or isn't a string.</param>
internal sealed record Token(TokenKind Kind, string Text, int Line, string? Value = null)
{
    /// <summary>Whether it is the punctuation <paramref name="punct"/>.</summary>
    public bool Is(string punct) => Kind == TokenKind.Punct && Text == punct;

    /// <summary>Its name, when it is an identifier.</summary>
    public string? Ident() => Kind == TokenKind.Ident ? Text : null;

    /// <summary>Whether it is the identifier <paramref name="word"/>.</summary>
    public bool Keyword(string word) => Kind == TokenKind.Ident && Text == word;
}
