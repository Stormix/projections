using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>
/// Primary expressions and what follows them: member accesses, calls, indexers, tuples and parenthesized expressions
/// (<c>builder.AddRedis("cache").WithDataVolume()</c>).
/// </summary>
internal static class Chains
{
    /// <summary>A primary expression and its member accesses and calls.</summary>
    public static Expr? Chain(Tokens tokens)
    {
        // `global::Aspire.Hosting.DistributedApplication` names what `Aspire.Hosting.DistributedApplication` does.
        // The first name keeps its `global::`, so a constant it names is only the one in that namespace.
        if (tokens.Count > 1 && tokens[0].Keyword("global") && tokens[1].Is("::"))
        {
            return Chain(tokens[2..]) is { } qualified ? Global(qualified) : null;
        }

        if (tokens.Count == 0)
        {
            return null;
        }

        var first = tokens[0];
        Expr expr;
        int index;
        if (first.Kind == TokenKind.Str)
        {
            (expr, index) = (new Expr.Str(first.Value), 1);
        }
        else if (first.Keyword("new"))
        {
            if (Constructions.Construction(tokens) is not { } constructed)
            {
                return null;
            }

            (expr, index) = constructed;
        }
        else if (first.Kind == TokenKind.Ident)
        {
            if (Member(null, tokens, 0) is not { } named)
            {
                return null;
            }

            (expr, index) = named;
        }
        else if (first.Is("("))
        {
            if (Parse.Closing(tokens, 0) is not { } close)
            {
                return null;
            }

            var inner = tokens[1..close];
            var parts = Lambdas.List(inner);
            if (parts.Count > 1)
            {
                // A tuple: `("api", true)`, `(Name: "api", Mail: true)`.
                var members = parts.Select(part =>
                    part.Count > 2 && part[0].Kind == TokenKind.Ident && part[1].Is(":")
                        ? (part[0].Text, Expressions.Expression(part[2..]))
                        : ((string?)null, Expressions.Expression(part))).ToList();
                (expr, index) = (new Expr.New(null, [], members), close + 1);
            }
            else
            {
                (expr, index) = (Expressions.Expression(inner), close + 1);
            }
        }
        else if (first.Is("["))
        {
            if (Parse.Closing(tokens, 0) is not { } close)
            {
                return null;
            }

            (expr, index) = (new Expr.New(null, [], Constructions.Elements(tokens[1..close])), close + 1);
        }
        else
        {
            return null;
        }

        while (index < tokens.Count)
        {
            var token = tokens[index];
            if (token.Is("!"))
            {
                index++;
            }
            else if (Parse.MemberAccess(tokens, index) is { } name)
            {
                if (Member(expr, tokens, name) is not { } next)
                {
                    return null;
                }

                (expr, index) = next;
            }
            else if (token.Is("[") || (token.Is("?") && index + 1 < tokens.Count && tokens[index + 1].Is("[")))
            {
                var open = token.Is("?") ? index + 1 : index;
                if (Parse.Closing(tokens, open) is not { } close)
                {
                    return null;
                }

                expr = new Expr.Index(expr, Expressions.Expression(tokens[(open + 1)..close]));
                index = close + 1;
            }
            else
            {
                return null;
            }
        }

        return expr;
    }

    /// <summary><paramref name="expr"/> with its first name qualified from the global namespace (<c>global::Shop</c>).</summary>
    private static Expr Global(Expr expr) => expr switch
    {
        Expr.Ident name => new Expr.Ident("global::" + name.Text),
        Expr.Member member => member with { Target = Global(member.Target) },
        Expr.Call { Target: { } target } call => call with { Target = Global(target) },
        _ => expr,
    };

    /// <summary>The member access or call whose name is at <paramref name="at"/>, on <paramref name="target"/>, and the index after it.</summary>
    private static (Expr Expr, int End)? Member(Expr? target, Tokens tokens, int at)
    {
        if (at >= tokens.Count || tokens[at].Ident() is not { } name)
        {
            return null;
        }

        var line = tokens[at].Line;
        var index = at + 1;
        var generics = new List<string>();
        if (Expressions.GenericsEnd(tokens, index) is { } end && end < tokens.Count && tokens[end].Is("("))
        {
            generics = [.. Parse.Split(tokens[(index + 1)..(end - 1)], ",").Select(Expressions.Text)];
            index = end;
        }

        if (index < tokens.Count && tokens[index].Is("("))
        {
            if (Parse.Closing(tokens, index) is not { } close)
            {
                return null;
            }

            var inner = tokens[(index + 1)..close];
            var args = inner.Count == 0 ? [] : Lambdas.List(inner).Select(Expressions.Argument).ToList();
            if (target is null && name == "nameof")
            {
                var named = inner.Count > 0 ? inner[^1].Text : null;
                return (new Expr.Str(named), close + 1);
            }

            return (new Expr.Call(target, name, generics, args, line), close + 1);
        }

        Expr expr = target is null ? new Expr.Ident(name) : new Expr.Member(target, name);
        return (expr, index);
    }
}
