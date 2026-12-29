using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>Brackets: where they close, and what is outside them.</summary>
internal static partial class Parse
{
    /// <summary>The index of the first <paramref name="punct"/> outside brackets.</summary>
    public static int? Find(Tokens tokens, string punct)
    {
        var depth = 0;
        for (var index = 0; index < tokens.Count; index++)
        {
            var token = tokens[index];
            if (Opens(token))
            {
                depth++;
            }
            else if (Closes(token))
            {
                depth = Math.Max(0, depth - 1);
            }
            else if (depth == 0 && token.Is(punct))
            {
                return index;
            }
        }

        return null;
    }

    /// <summary>The index of the bracket closing the one at <paramref name="open"/>.</summary>
    public static int? Closing(Tokens tokens, int open)
    {
        var depth = 0;
        for (var index = open; index < tokens.Count; index++)
        {
            var token = tokens[index];
            if (Opens(token))
            {
                depth++;
            }
            else if (Closes(token))
            {
                if (depth == 0)
                {
                    return null;
                }

                depth--;
                if (depth == 0)
                {
                    return index;
                }
            }
        }

        return null;
    }

    /// <summary>
    /// When a member access starts at <paramref name="at"/> (<c>.</c>, <c>?.</c>, or <c>?</c> and then <c>.</c>), the index
    /// of the member's name after it. A <c>?</c> only starts one when a <c>.</c> and then a name follow, so a
    /// conditional's <c>?</c> (<c>c ? .5 : 1</c>) doesn't. <c>?.</c> makes the same call <c>.</c> does on a receiver that
    /// isn't <c>null</c>, so the two are read alike.
    /// </summary>
    public static int? MemberAccess(Tokens tokens, int at)
    {
        if (at < 0 || at >= tokens.Count)
        {
            return null;
        }

        var token = tokens[at];
        if (token.Is(".") || token.Is("?."))
        {
            return at + 1;
        }

        var apart = token.Is("?")
            && at + 1 < tokens.Count && tokens[at + 1].Is(".")
            && at + 2 < tokens.Count && tokens[at + 2].Kind == TokenKind.Ident;
        return apart ? at + 2 : null;
    }

    /// <summary>A bracket that opens: <c>(</c>, <c>[</c> or <c>{</c>.</summary>
    public static bool Opens(Token token) => token.Is("(") || token.Is("[") || token.Is("{");

    /// <summary>A bracket that closes: <c>)</c>, <c>]</c> or <c>}</c>.</summary>
    public static bool Closes(Token token) => token.Is(")") || token.Is("]") || token.Is("}");
}
