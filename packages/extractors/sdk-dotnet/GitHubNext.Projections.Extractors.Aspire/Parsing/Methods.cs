using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>A method declaration: the helpers an AppHost calls, and its <c>Main</c>.</summary>
internal sealed record Method
{
    public required string Name { get; init; }

    /// <summary>Its type parameters (<c>TProject</c> of <c>AddService&lt;TProject&gt;(…)</c>), bound to a call's type arguments.</summary>
    public required List<string> Generics { get; init; }

    public required List<Parameter> Parameters { get; init; }

    public required bool ReturnsVoid { get; init; }

    public required MethodBody Body { get; init; }

    /// <summary>Declared inside another method's body: a local function.</summary>
    public bool Local { get; init; }

    /// <summary>The file declaring it.</summary>
    public string File { get; init; } = "";

    /// <summary>An expression-bodied property (<c>string Name =&gt; service.Entry.Name;</c>), read when its receiver's member is.</summary>
    public bool Property { get; init; }

    /// <summary>The element names of the tuple type it returns (<c>(string Name, bool SendsMail)</c>), which name what it returns.</summary>
    public List<string> Tuple { get; init; } = [];
}

/// <summary>A method's body: a block's items, or an expression body.</summary>
internal abstract record MethodBody
{
    public sealed record Block(List<Item> Items) : MethodBody;

    public sealed record Expression(Expr Value) : MethodBody;
}

/// <summary>A method's parameter.</summary>
/// <param name="Name">Its name.</param>
/// <param name="TypeText">Its type as written (<c>MonolithService</c>, <c>IResourceBuilder&lt;T&gt;</c>); empty when it has none (a lambda's).</param>
/// <param name="Receiver"><c>this</c>: the receiver of an extension method.</param>
/// <param name="Default">Its default value.</param>
internal sealed record Parameter(string Name, string TypeText, bool Receiver, Expr? Default);

/// <summary>Method declarations, properties, extension blocks and primary constructors, read from their heads.</summary>
internal static partial class Methods
{
    private static readonly string[] NotMethods =
    [
        "if", "else", "while", "for", "foreach", "switch", "using", "lock", "catch", "return", "new", "await", "var", "fixed",
        "checked", "unchecked", "when", "throw", "nameof", "typeof", "sizeof", "default",
    ];

    private static readonly string[] Modifiers = ["this", "ref", "in", "out", "params", "scoped", "readonly"];

    /// <summary>The method a block's head or an expression-bodied statement declares, if it declares one.</summary>
    public static Method? Method(Tokens head, List<Item>? body)
    {
        if (head.Count == 0)
        {
            return null;
        }

        var first = head[0];
        if (NotMethods.Any(first.Keyword) || first.Is("("))
        {
            return null;
        }

        var open = IndexOf(head, t => t.Is("("));
        if (open is not { } opened || opened == 0)
        {
            return null;
        }

        // The name, possibly followed by a generic parameter list.
        var nameAt = opened - 1;
        var generics = new List<string>();
        if (head[nameAt].Is(">"))
        {
            var end = nameAt;
            var depth = 0;
            while (true)
            {
                if (head[nameAt].Is(">"))
                {
                    depth++;
                }
                else if (head[nameAt].Is("<"))
                {
                    depth--;
                    if (depth == 0)
                    {
                        break;
                    }
                }

                if (nameAt == 0)
                {
                    return null;
                }

                nameAt--;
            }

            generics = [.. Parse.Split(head[(nameAt + 1)..end], ",").Select(parameter => parameter.Count > 0 ? parameter[^1].Ident() : null).OfType<string>()];
            if (nameAt == 0)
            {
                return null;
            }

            nameAt--;
        }

        if (head[nameAt].Ident() is not { } name || NotMethods.Contains(name) || nameAt == 0)
        {
            return null;
        }

        // A declaration's name follows its return type (or a modifier), never a `.` or an operator.
        var before = head[..nameAt];
        var last = before[^1];
        if (!(last.Kind == TokenKind.Ident || last.Is(">") || last.Is("]") || last.Is("?"))
            || before.Any(t => t.Is("=") || t.Is("=>") || t.Is("(")))
        {
            return null;
        }

        if (Parse.Closing(head, opened) is not { } close)
        {
            return null;
        }

        var parameters = close == opened + 1
            ? []
            : Parse.Parameters(head[(opened + 1)..close]).Select(Parameter).OfType<Parameter>().ToList();
        var returnsVoid = before.Any(t => t.Keyword("void")) || before[^1].Keyword("Task");
        var rest = head[(close + 1)..];
        MethodBody read;
        if (body is not null)
        {
            read = new MethodBody.Block(body);
        }
        else if (IndexOf(rest, t => t.Is("=>")) is { } arrow)
        {
            read = new MethodBody.Expression(Expressions.Expression(rest[(arrow + 1)..]));
        }
        else
        {
            return null;
        }

        return new Method
        {
            Name = name,
            Generics = generics,
            Parameters = parameters,
            ReturnsVoid = returnsVoid,
            Body = read,
        };
    }
}
