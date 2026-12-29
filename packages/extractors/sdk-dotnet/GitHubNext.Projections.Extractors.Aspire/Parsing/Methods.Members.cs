using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>Properties, extension blocks, primary constructors and parameter lists, read from their heads.</summary>
internal static partial class Methods
{
    /// <summary>The expression-bodied property a statement declares (<c>internal string Name =&gt; service.Entry.Name</c>), if it declares one.</summary>
    public static Method? Property(Tokens tokens)
    {
        if (tokens.Count == 0 || NotMethods.Any(tokens[0].Keyword))
        {
            return null;
        }

        if (Parse.Find(tokens, "=>") is not { } arrow || arrow == 0 || tokens[arrow - 1].Ident() is not { } name)
        {
            return null;
        }

        var before = tokens[..(arrow - 1)];
        if (before.Count == 0)
        {
            return null;
        }

        var last = before[^1];
        if (!(last.Kind == TokenKind.Ident || last.Is(">") || last.Is("]") || last.Is("?") || last.Is(")"))
            || before.Any(t => t.Is("=") || t.Is("=>")))
        {
            return null;
        }

        // A tuple type names its elements: `(string Name, bool SendsMail) Entry`.
        var tuple = new List<string>();
        if (IndexOf(before, t => t.Is("(")) is { } open && Parse.Closing(before, open) is { } close)
        {
            tuple = [.. Parse.Parameters(before[(open + 1)..close]).Select(element => element.Count > 0 ? element[^1].Ident() : null).OfType<string>()];
        }

        return new Method
        {
            Name = name,
            Generics = [],
            Parameters = [],
            ReturnsVoid = false,
            Body = new MethodBody.Expression(Expressions.Expression(tokens[(arrow + 1)..])),
            Property = true,
            Tuple = tuple,
        };
    }

    /// <summary>
    /// The receiver a C# 14 extension block's head declares (<c>extension(IDistributedApplicationBuilder builder)</c>),
    /// which each instance member inside it is an extension method of.
    /// </summary>
    public static Parameter? ExtensionReceiver(Tokens head)
    {
        if (IndexOf(head, t => t.Keyword("extension")) is not { } at)
        {
            return null;
        }

        var open = at + 1;
        // `extension<T>(IResourceBuilder<T> resource) where T : IResource`
        if (open >= head.Count)
        {
            return null;
        }

        if (head[open].Is("<"))
        {
            if (AngleEnd(head, open) is not { } end)
            {
                return null;
            }

            open = end + 1;
        }

        if (open >= head.Count || !head[open].Is("("))
        {
            return null;
        }

        if (Parse.Closing(head, open) is not { } close || Parameter(head[(open + 1)..close]) is not { } receiver)
        {
            return null;
        }

        return receiver with { Receiver = true };
    }

    /// <summary>
    /// The type and parameter names of a primary constructor a declaration's head declares
    /// (<c>record Services(IResourceBuilder&lt;ProjectResource&gt; Api, …)</c>): a positional record's properties.
    /// </summary>
    public static (string Name, List<string> Parameters)? PrimaryConstructor(Tokens head)
    {
        if (IndexOf(head, t => t.Keyword("record") || t.Keyword("class") || t.Keyword("struct")) is not { } at)
        {
            return null;
        }

        var index = at + 1;
        // `record class`, `record struct`.
        if (index < head.Count && (head[index].Keyword("class") || head[index].Keyword("struct")))
        {
            index++;
        }

        if (index >= head.Count || head[index].Ident() is not { } name)
        {
            return null;
        }

        index++;
        if (index >= head.Count)
        {
            return null;
        }

        if (head[index].Is("<"))
        {
            if (AngleEnd(head, index) is not { } end)
            {
                return null;
            }

            index = end + 1;
        }

        if (index >= head.Count || !head[index].Is("("))
        {
            return null;
        }

        if (Parse.Closing(head, index) is not { } close)
        {
            return null;
        }

        var parameters = Parse.Parameters(head[(index + 1)..close]).Select(Parameter).OfType<Parameter>().Select(parameter => parameter.Name).ToList();
        return (name, parameters);
    }

    /// <summary>The index of the <c>&gt;</c> closing the <c>&lt;</c> at <paramref name="open"/>.</summary>
    private static int? AngleEnd(Tokens head, int open)
    {
        var depth = 0;
        for (var index = open; index < head.Count; index++)
        {
            if (head[index].Is("<"))
            {
                depth++;
            }
            else if (head[index].Is(">"))
            {
                depth--;
                if (depth == 0)
                {
                    return index;
                }
            }
        }

        return null;
    }

    private static Parameter? Parameter(Tokens tokens)
    {
        Tokens declaration;
        Expr? defaultValue;
        if (Parse.Find(tokens, "=") is { } equals)
        {
            (declaration, defaultValue) = (tokens[..equals], Expressions.Expression(tokens[(equals + 1)..]));
        }
        else
        {
            (declaration, defaultValue) = (tokens, null);
        }

        if (declaration.Count == 0 || declaration[^1].Ident() is not { } name)
        {
            return null;
        }

        var typeTokens = new Tokens([.. declaration[..^1].Where(t => !Modifiers.Any(t.Keyword))]);
        return new Parameter(name, Expressions.Text(typeTokens), declaration[0].Keyword("this"), defaultValue);
    }

    /// <summary>The index of the first token <paramref name="matches"/>.</summary>
    private static int? IndexOf(Tokens tokens, Func<Token, bool> matches)
    {
        for (var index = 0; index < tokens.Count; index++)
        {
            if (matches(tokens[index]))
            {
                return index;
            }
        }

        return null;
    }
}
