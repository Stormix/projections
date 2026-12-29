using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>What an AppHost constructs: objects (<c>new T(args) { A = a }</c>), arrays and collection expressions, read for what they hold.</summary>
internal static class Constructions
{
    /// <summary><c>new T(args) { … }</c>, <c>new T[] { … }</c>, <c>new[] { … }</c> or a target-typed <c>new(args)</c>, and the index after it.</summary>
    public static (Expr Expr, int End)? Construction(Tokens tokens)
    {
        var index = 1;
        string? typeName = null;
        while (index < tokens.Count)
        {
            var token = tokens[index];
            if (token.Kind == TokenKind.Ident || token.Is(".") || token.Is("::") || token.Is("?"))
            {
                if (token.Ident() is { } name)
                {
                    typeName = name;
                }

                index++;
            }
            else if (token.Is("<"))
            {
                if (Expressions.GenericsEnd(tokens, index) is not { } end)
                {
                    return null;
                }

                index = end;
            }
            else if (token.Is("["))
            {
                // An array's rank or size: `new T[]`, `new[]`.
                if (Parse.Closing(tokens, index) is not { } close)
                {
                    return null;
                }

                index = close + 1;
            }
            else
            {
                break;
            }
        }

        var args = new List<Arg>();
        if (index < tokens.Count && tokens[index].Is("("))
        {
            if (Parse.Closing(tokens, index) is not { } close)
            {
                return null;
            }

            var inner = tokens[(index + 1)..close];
            if (inner.Count > 0)
            {
                args = [.. Lambdas.List(inner).Select(Expressions.Argument)];
            }

            index = close + 1;
        }

        var members = new List<(string?, Expr)>();
        if (index < tokens.Count && tokens[index].Is("{"))
        {
            if (Parse.Closing(tokens, index) is not { } close)
            {
                return null;
            }

            members = Elements(tokens[(index + 1)..close]);
            index = close + 1;
        }

        return (new Expr.New(typeName, args, members), index);
    }

    /// <summary>
    /// The elements of an object or collection initializer: <c>Name = value</c> sets a member, <c>[key] = value</c> an
    /// indexer's entry, <c>{ key, value }</c> a dictionary's; anything else is an element.
    /// </summary>
    public static List<(string? Name, Expr Value)> Elements(Tokens tokens)
    {
        var found = new List<(string?, Expr)>();
        foreach (var element in Parse.Split(tokens, ",").Where(element => element.Count > 0))
        {
            if (element.Count > 2 && element[0].Kind == TokenKind.Ident && element[1].Is("="))
            {
                found.Add((element[0].Text, Expressions.Expression(element[2..])));
            }
            else if (element[0].Is("[") && Parse.Find(element, "=") is { } equals)
            {
                found.Add((null, Expressions.Expression(element[(equals + 1)..])));
            }
            else if (element[0].Is("{") && Parse.Closing(element, 0) is { } close)
            {
                found.AddRange(Parse.Split(element[1..close], ",").Select(part => ((string?)null, Expressions.Expression(part))));
            }
            else
            {
                found.Add((null, Expressions.Expression(element)));
            }
        }

        return found;
    }
}
