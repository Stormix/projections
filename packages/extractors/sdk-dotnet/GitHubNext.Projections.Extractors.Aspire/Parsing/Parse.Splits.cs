namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>Splitting tokens at separators outside brackets.</summary>
internal static partial class Parse
{
    /// <summary>Splits <paramref name="tokens"/> at each <paramref name="separator"/> outside brackets.</summary>
    public static List<Tokens> Split(Tokens tokens, string separator)
    {
        var parts = new List<Tokens>();
        var depth = 0;
        var start = 0;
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
            else if (depth == 0 && token.Is(separator))
            {
                parts.Add(tokens[start..index]);
                start = index + 1;
            }
        }

        parts.Add(tokens[start..]);
        return parts;
    }

    /// <summary>Splits a parameter list at each <c>,</c> outside brackets and generic type arguments (<c>Func&lt;string, string&gt; format</c>).</summary>
    public static List<Tokens> Parameters(Tokens tokens)
    {
        var parts = new List<Tokens>();
        var depth = 0;
        var angles = 0;
        var start = 0;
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
            else if (depth == 0 && token.Is("="))
            {
                // A default value's `<` is a comparison, not a type argument.
                angles = 0;
            }
            else if (depth == 0 && token.Is("<"))
            {
                angles++;
            }
            else if (depth == 0 && token.Is(">"))
            {
                angles = Math.Max(0, angles - 1);
            }
            else if (depth == 0 && angles == 0 && token.Is(","))
            {
                parts.Add(tokens[start..index]);
                start = index + 1;
            }
        }

        parts.Add(tokens[start..]);
        return parts;
    }
}
