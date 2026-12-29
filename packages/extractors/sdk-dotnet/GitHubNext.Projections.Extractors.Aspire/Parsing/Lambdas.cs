using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>Lambdas (<c>x =&gt; …</c>) and <c>switch</c> expressions: the expressions whose parts are written with <c>=&gt;</c>.</summary>
internal static class Lambdas
{
    /// <summary>A lambda: its parameters (<c>x</c>, <c>(x, y)</c>, <c>(Type x)</c>, <c>static x</c>, <c>async x</c>) and its body.</summary>
    public static Expr Lambda(Tokens head, Tokens body)
    {
        var kept = head.Where(t => !t.Keyword("static") && !t.Keyword("async")).ToList();
        List<string> parameters;
        if (kept.Count == 1)
        {
            parameters = kept[0].Ident() is { } name ? [name] : [];
        }
        else
        {
            var open = kept.FindIndex(t => t.Is("("));
            var tokens = new Tokens(open < 0 ? [] : [.. kept.Skip(open)]);
            parameters = Parse.Closing(tokens, 0) is { } close && close > 1
                ? [.. Parse.Parameters(tokens[1..close]).Select(parameter => parameter.Count > 0 ? parameter[^1].Ident() : null).OfType<string>()]
                : [];
        }

        LambdaBody read = body.Count >= 2 && body[0].Is("{") && Parse.Closing(body, 0) == body.Count - 1
            ? new LambdaBody.Block(Parse.Items(body[1..^1]))
            : new LambdaBody.Expression(Expressions.Expression(body));
        return new Expr.Lambda(parameters, read);
    }

    /// <summary><c>subject switch { pattern =&gt; value, … }</c>, when <paramref name="tokens"/> are one.</summary>
    public static Expr? SwitchExpression(Tokens tokens)
    {
        var depth = 0;
        int? found = null;
        for (var index = 0; index < tokens.Count; index++)
        {
            var token = tokens[index];
            if (Parse.Opens(token))
            {
                depth++;
            }
            else if (Parse.Closes(token))
            {
                depth = Math.Max(0, depth - 1);
            }
            else if (depth == 0 && token.Keyword("switch"))
            {
                found = index;
                break;
            }
        }

        if (found is not { } at)
        {
            return null;
        }

        var open = at + 1;
        if (at == 0 || open >= tokens.Count || !tokens[open].Is("{") || Parse.Closing(tokens, open) is not { } close || close != tokens.Count - 1)
        {
            return null;
        }

        var arms = new List<Arm>();
        foreach (var arm in List(tokens[(open + 1)..^1]).Where(arm => arm.Count > 0))
        {
            if (Parse.Find(arm, "=>") is not { } arrow)
            {
                continue;
            }

            var pattern = arm[..arrow];
            var discard = pattern.Count == 1 && pattern[0].Keyword("_");
            var undecided = !discard && pattern.Any(t => t.Keyword("when") || IsPatternWord(t));
            arms.Add(new Arm(discard ? null : Expressions.Expression(pattern), undecided, Expressions.Expression(arm[(arrow + 1)..])));
        }

        return new Expr.Switch(Expressions.Expression(tokens[..at]), arms);
    }

    /// <summary>
    /// A list of expressions (a switch expression's arms, a call's arguments, a tuple's elements): <paramref name="tokens"/>
    /// split at each <c>,</c> outside brackets and a generic call's type arguments (<c>AddService&lt;Projects.Api, Settings&gt;(…)</c>).
    /// </summary>
    public static List<Tokens> List(Tokens tokens)
    {
        var parts = new List<Tokens>();
        var depth = 0;
        var start = 0;
        var index = 0;
        while (index < tokens.Count)
        {
            var token = tokens[index];
            if (Parse.Opens(token))
            {
                depth++;
            }
            else if (Parse.Closes(token))
            {
                depth = Math.Max(0, depth - 1);
            }
            else if (token.Is("<")
                && Expressions.GenericsEnd(tokens, index) is { } end
                && end < tokens.Count
                && tokens[end].Is("("))
            {
                index = end;
                continue;
            }
            else if (depth == 0 && token.Is(","))
            {
                parts.Add(tokens[start..index]);
                start = index + 1;
            }

            index++;
        }

        parts.Add(tokens[start..]);
        return parts;
    }

    /// <summary>A word that makes a switch arm's pattern more than a constant: <c>not</c>, <c>or</c>, <c>and</c>, <c>var</c>, <c>is</c>, <c>null</c>, <c>_</c>.</summary>
    private static bool IsPatternWord(Token token) =>
        token.Keyword("not") || token.Keyword("or") || token.Keyword("and") || token.Keyword("var") || token.Keyword("is") || token.Keyword("null") || token.Keyword("_");
}
