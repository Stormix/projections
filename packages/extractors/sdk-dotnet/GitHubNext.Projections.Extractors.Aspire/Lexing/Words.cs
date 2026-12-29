namespace GitHubNext.Projections.Extractors.Aspire.Lexing;

/// <summary>Everything but strings: comments, character literals, identifiers, numbers and operators.</summary>
internal static class Words
{
    private static readonly string[] Operators =
    [
        "??=", "=>", "==", "!=", "<=", ">=", "&&", "||", "??", "?.", "::", "+=", "-=", "*=", "/=", "++", "--",
    ];

    /// <summary>The index of the newline ending the line <paramref name="index"/> is on, or the end.</summary>
    public static int LineEnd(int[] chars, int index)
    {
        for (var at = index; at < chars.Length; at++)
        {
            if (chars[at] == '\n')
            {
                return at;
            }
        }

        return chars.Length;
    }

    /// <summary>When a comment starts at <paramref name="index"/>: the index after it and the newlines it spans.</summary>
    public static (int End, int Lines)? Comment(int[] chars, int index)
    {
        if (chars[index] != '/' || index + 1 >= chars.Length)
        {
            return null;
        }

        if (chars[index + 1] == '/')
        {
            return (LineEnd(chars, index), 0);
        }
        else if (chars[index + 1] == '*')
        {
            var end = chars.Length;
            for (var at = index + 2; at < chars.Length; at++)
            {
                if (chars[at] == '*' && at + 1 < chars.Length && chars[at + 1] == '/')
                {
                    end = at + 2;
                    break;
                }
            }

            var lines = 0;
            for (var at = index; at < end; at++)
            {
                lines += chars[at] == '\n' ? 1 : 0;
            }

            return (end, lines);
        }
        else
        {
            return null;
        }
    }

    /// <summary>When a string starts at <paramref name="index"/>: its opening quote, how many <c>$</c> and whether <c>@</c> precede it.</summary>
    public static (int Quote, int Interpolated, bool Verbatim)? StringPrefix(int[] chars, int index)
    {
        var quote = index;
        while (quote < chars.Length && (chars[quote] == '$' || chars[quote] == '@'))
        {
            quote++;
        }

        if (quote >= chars.Length || chars[quote] != '"')
        {
            return null;
        }

        var dollars = 0;
        var at = false;
        for (var mark = index; mark < quote; mark++)
        {
            dollars += chars[mark] == '$' ? 1 : 0;
            at |= chars[mark] == '@';
        }

        return (quote, dollars, at);
    }

    /// <summary>The character literal, identifier, number or operator at <paramref name="index"/>: its kind, text and the index after it.</summary>
    public static (TokenKind Kind, string Text, int End) Word(int[] chars, int index)
    {
        var character = chars[index];
        if (character == '\'')
        {
            var end = index + 1;
            while (end < chars.Length && chars[end] != '\'' && chars[end] != '\n')
            {
                end += chars[end] == '\\' ? 2 : 1;
            }

            end = Math.Min(end + 1, chars.Length);
            return (TokenKind.Char, Characters.Text(chars, index, end), end);
        }

        var verbatim = character == '@' && index + 1 < chars.Length && (Characters.IsAlphabetic(chars[index + 1]) || chars[index + 1] == '_');
        if (Characters.IsAlphabetic(character) || character == '_' || verbatim)
        {
            var begin = index + (verbatim ? 1 : 0);
            var end = begin;
            while (end < chars.Length && Identifier(chars[end]))
            {
                end++;
            }

            return (TokenKind.Ident, Characters.Text(chars, begin, end), end);
        }

        if (Characters.IsAsciiDigit(character))
        {
            var end = index;
            while (end < chars.Length
                && (Identifier(chars[end]) || (chars[end] == '.' && end + 1 < chars.Length && Characters.IsAsciiDigit(chars[end + 1]))))
            {
                end++;
            }

            return (TokenKind.Number, Characters.Text(chars, index, end), end);
        }

        foreach (var candidate in Operators)
        {
            if (index + candidate.Length <= chars.Length && Matches(chars, index, candidate))
            {
                var end = index + candidate.Length;
                return (TokenKind.Punct, Characters.Text(chars, index, end), end);
            }
        }

        return (TokenKind.Punct, Characters.Text(chars, index, index + 1), index + 1);
    }

    /// <summary>A character an identifier continues with.</summary>
    private static bool Identifier(int character) => Characters.IsAlphanumeric(character) || character == '_';

    /// <summary>Whether the ASCII <paramref name="text"/> is at <paramref name="index"/>.</summary>
    private static bool Matches(int[] chars, int index, string text)
    {
        for (var offset = 0; offset < text.Length; offset++)
        {
            if (chars[index + offset] != text[offset])
            {
                return false;
            }
        }

        return true;
    }
}
