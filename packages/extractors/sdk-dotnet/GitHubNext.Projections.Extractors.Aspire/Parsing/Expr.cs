using System.Text;
using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>An expression as an AppHost writes it: fluent call chains, constant strings and what combines them.</summary>
internal abstract record Expr
{
    /// <summary>A string literal: its value when constant.</summary>
    public sealed record Str(string? Value) : Expr;

    public sealed record Ident(string Text) : Expr;

    public sealed record Call(Expr? Target, string Name, List<string> Generics, List<Arg> Args, int Line) : Expr;

    public sealed record Member(Expr Target, string Name) : Expr;

    /// <summary><c>a + b</c>: a constant when every part is.</summary>
    public sealed record Concat(List<Expr> Parts) : Expr;

    /// <summary><c>c ? a : b</c>, <c>a ?? b</c>: either value.</summary>
    public sealed record Either(List<Expr> Options) : Expr;

    /// <summary><c>c ? a : b</c>: its test, read for what it calls, and its value.</summary>
    public sealed record Tested(Expr Test, Expr Value) : Expr;

    /// <summary>
    /// <c>new T(args) { A = a, … }</c>, <c>new[] { a, b }</c> or a collection expression <c>[a, b]</c>: what an object or
    /// collection is made of, each with the member it sets when it names one. <paramref name="TypeName"/> is the type's
    /// own name.
    /// </summary>
    public sealed record New(string? TypeName, List<Arg> Args, List<(string? Name, Expr Value)> Members) : Expr;

    /// <summary><c>x =&gt; body</c>, <c>(x, y) =&gt; { … }</c>: its parameters' names and its body.</summary>
    public sealed record Lambda(List<string> Parameters, LambdaBody Body) : Expr;

    /// <summary><c>subject switch { pattern =&gt; value, … }</c>: each arm's pattern (none for <c>_</c>) and value.</summary>
    public sealed record Switch(Expr Subject, List<Arm> Arms) : Expr;

    /// <summary><c>target[key]</c>.</summary>
    public sealed record Index(Expr Target, Expr Key) : Expr;

    public sealed record Other(string Text) : Expr;
}

/// <summary>A lambda's body: an expression, or a block's items.</summary>
internal abstract record LambdaBody
{
    public sealed record Expression(Expr Value) : LambdaBody;

    public sealed record Block(List<Item> Items) : LambdaBody;
}

/// <summary>A switch expression's arm.</summary>
/// <param name="Pattern">The constant it matches (<c>Service.Api</c>, <c>"api"</c>); none for a discard (<c>_</c>), which matches anything.</param>
/// <param name="Undecided">Whether more than a constant decides it (a <c>when</c> guard, a type, <c>not</c>, <c>or</c>): whether it matches is unknown.</param>
/// <param name="Value">Its value.</param>
internal sealed record Arm(Expr? Pattern, bool Undecided, Expr Value);

/// <summary>A call's argument: its name, when named, its value and its text.</summary>
internal sealed record Arg(string? Name, Expr Value, string Text);

/// <summary>Expressions, read from their tokens.</summary>
internal static class Expressions
{
    /// <summary>Tokens as one line of code: a space only where two words would otherwise join.</summary>
    public static string Text(Tokens tokens)
    {
        var text = new StringBuilder();
        Token? previous = null;
        foreach (var token in tokens)
        {
            if (previous is not null)
            {
                static bool Word(Token token) => token.Kind != TokenKind.Punct;
                if ((Word(previous) && Word(token))
                    || previous.Is(",")
                    || token.Is("=>")
                    || previous.Is("=>")
                    || token.Is("=")
                    || previous.Is("=")
                    || (previous.Is(":") && token.Kind != TokenKind.Punct))
                {
                    text.Append(' ');
                }
            }

            text.Append(token.Text);
            previous = token;
        }

        return text.ToString();
    }

    /// <summary>The index after a generic argument list that opens at <paramref name="open"/> (<c>&lt;</c>), when one does.</summary>
    public static int? GenericsEnd(Tokens tokens, int open)
    {
        if (open >= tokens.Count || !tokens[open].Is("<"))
        {
            return null;
        }

        var depth = 0;
        for (var index = open; index < tokens.Count; index++)
        {
            var token = tokens[index];
            switch (token.Text)
            {
                case "<":
                    depth++;
                    break;
                case ">":
                    depth--;
                    if (depth == 0)
                    {
                        return index + 1;
                    }

                    break;
                case "." or "," or "?" or "[" or "]" or "::":
                    break;
                default:
                    if (token.Kind != TokenKind.Ident)
                    {
                        return null;
                    }

                    break;
            }
        }

        return null;
    }

    public static Expr Expression(Tokens tokens)
    {
        while (tokens.Count > 0 && (tokens[0].Keyword("await") || tokens[0].Keyword("ref") || tokens[0].Keyword("out") || tokens[0].Keyword("in")))
        {
            tokens = tokens[1..];
        }

        if (tokens.Count == 0)
        {
            return new Expr.Other("");
        }

        if (Parse.Find(tokens, "=>") is { } arrow)
        {
            return Lambdas.Lambda(tokens[..arrow], tokens[(arrow + 1)..]);
        }

        if (Lambdas.SwitchExpression(tokens) is { } switched)
        {
            return switched;
        }

        if (Parse.Find(tokens, "?") is { } question)
        {
            var rest = tokens[(question + 1)..];
            if (Parse.Find(rest, ":") is { } colon)
            {
                return new Expr.Tested(
                    Expression(tokens[..question]),
                    new Expr.Either([Expression(rest[..colon]), Expression(rest[(colon + 1)..])]));
            }
        }

        var coalesced = Parse.Split(tokens, "??");
        if (coalesced.Count > 1)
        {
            return new Expr.Either([.. coalesced.Select(Expression)]);
        }

        var parts = Parse.Split(tokens, "+");
        if (parts.Count > 1 && parts.All(part => part.Count > 0))
        {
            return new Expr.Concat([.. parts.Select(Expression)]);
        }

        return Chains.Chain(tokens) ?? new Expr.Other(Text(tokens));
    }

    public static Arg Argument(Tokens tokens)
    {
        var named = tokens.Count > 2 && tokens[0].Kind == TokenKind.Ident && tokens[1].Is(":");
        var (name, value) = named ? (tokens[0].Text, tokens[2..]) : ((string?)null, tokens);
        return new Arg(name, Expression(value), Text(tokens));
    }
}
