using System.Globalization;
using GitHubNext.Projections.Extractors.Aspire.Lexing;
using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>Recording relationships and unresolved calls, and reading arguments' values.</summary>
internal sealed partial class Evaluator
{
    private void AddEdge(string kind, string from, string to, string via)
    {
        if (from == to)
        {
            return;
        }

        var conditional = _conditional > 0;
        if (!_app.Edges.TryGetValue((kind, from, to), out var edge))
        {
            edge = new Edge { Conditional = conditional };
            _app.Edges[(kind, from, to)] = edge;
        }

        edge.Via.Add(via);
        edge.Conditional &= conditional;
    }

    /// <summary>
    /// Relationships of <paramref name="kind"/> from <paramref name="from"/> to the resource <paramref name="value"/> is,
    /// or to each a condition chooses between (made conditional), named by <paramref name="via"/> with the endpoint the
    /// value names. Whether there is any.
    /// </summary>
    private bool Link(string kind, string from, Value value, Func<string?, string> via)
    {
        var found = Targets(value);
        var alternatives = value is Value.Either ? 1 : 0;
        _conditional += alternatives;
        foreach (var (to, endpoint) in found)
        {
            AddEdge(kind, from, to, via(endpoint));
        }

        _conditional -= alternatives;
        return found.Count > 0;
    }

    /// <summary>
    /// An expression the reader doesn't follow (<c>x is T t</c>, an operator): a call it makes on a builder to add a
    /// resource (<c>.AddRedis(…)</c>) is listed as unresolved rather than skipped.
    /// </summary>
    private void Unread(string text)
    {
        if (!text.Contains(".Add", StringComparison.Ordinal))
        {
            return;
        }

        var tokens = new Tokens([.. Lexer.Lex(text)]);
        var at = 0;
        while (at < tokens.Count)
        {
            if (Parse.MemberAccess(tokens, at) is not { } member)
            {
                at++;
                continue;
            }

            // On from the name: `?` and `.` written apart are one access.
            at = member;
            var called = member + 1 < tokens.Count && (tokens[member + 1].Is("(") || tokens[member + 1].Is("<"));
            if (called && member < tokens.Count && tokens[member].Ident() is { } name && Kinds.Adds(name))
            {
                Unresolved(_line, $"{name}: called in an expression that isn't read statically, so what it adds isn't drawn");
            }
        }
    }

    private void Unresolved(int line, string message) => _app.Unresolved.Add(new Aspire.Unresolved(_file, line, message));

    /// <summary>A path an AppHost names, relative to its directory, as a repository path.</summary>
    private string PathOf(string path) => Join(_app.Directory, path);

    /// <summary>The relationship a call makes from the resource it is called on.</summary>
    private static string? RelationshipOf(string method) => method switch
    {
        "WithReference" => "references",
        "WaitFor" or "WaitForStart" or "WaitForCompletion" => "waits-for",
        "WithParentRelationship" => "parent",
        _ => null,
    };

    /// <summary>The resources a value is, or is part of (each, for what a condition chooses between), with the endpoint it names.</summary>
    private static List<(string Resource, string? Endpoint)> Targets(Value value) => value switch
    {
        Value.Resource resource => [(resource.Key, null)],
        Value.Part part => [(part.Key, part.Endpoint)],
        Value.Either either => [.. either.Options.SelectMany(Targets)],
        _ => [],
    };

    private static string? StringOf(Value value) => value is Value.Str text ? text.Text : null;

    private static long? Integer(Arg arg)
    {
        if (arg.Value is not Expr.Other other)
        {
            return null;
        }

        var digits = other.Text.Replace("_", "", StringComparison.Ordinal);
        return long.TryParse(digits, NumberStyles.AllowLeadingSign, CultureInfo.InvariantCulture, out var value) ? value : null;
    }

    /// <summary>
    /// The index of the argument for parameter <paramref name="name"/>, the <paramref name="position"/>th: named, else the
    /// unnamed argument in that position (C# allows an unnamed argument after named ones only when those are in their own positions).
    /// </summary>
    private static int? Argument(List<Arg> args, string name, int position)
    {
        var named = args.FindIndex(arg => arg.Name == name);
        if (named >= 0)
        {
            return named;
        }

        return position < args.Count && args[position].Name is null ? position : null;
    }

    /// <summary>
    /// <paramref name="path"/>, as a project file or AppHost names it, relative to the repository directory
    /// <paramref name="directory"/>, normalized. MSBuild separates a path's segments with <c>\</c> or <c>/</c> on every
    /// operating system.
    /// </summary>
    public static string Join(string directory, string path)
    {
        var rooted = path.StartsWith('/') || path.StartsWith('\\');
        var parts = rooted || directory == "." ? [] : directory.Split('/').ToList();
        foreach (var part in path.Split('/', '\\'))
        {
            if (part is "" or ".")
            {
                continue;
            }
            else if (part == "..")
            {
                if (parts.Count == 0)
                {
                    // Outside the repository: as written.
                    return path;
                }

                parts.RemoveAt(parts.Count - 1);
            }
            else
            {
                parts.Add(part);
            }
        }

        return parts.Count == 0 ? "." : string.Join("/", parts);
    }

    private static bool IsTrue(Expr expr) => expr is Expr.Ident { Text: "true" };
}
