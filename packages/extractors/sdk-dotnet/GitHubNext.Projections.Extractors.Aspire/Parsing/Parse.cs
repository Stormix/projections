using GitHubNext.Projections.Extractors.Aspire.Lexing;

namespace GitHubNext.Projections.Extractors.Aspire.Parsing;

/// <summary>A statement, or a block with the tokens before its <c>{</c> (<c>if (x)</c>, a method's signature, <c>namespace N</c>).</summary>
internal abstract record Item
{
    public sealed record Statement(Tokens Tokens) : Item;

    public sealed record Block(Tokens Head, List<Item> Body) : Item;

    /// <summary>Its first token: a statement's, or a block's head's.</summary>
    public Token? First() => this switch
    {
        Statement statement => statement.Tokens.Count > 0 ? statement.Tokens[0] : null,
        Block block => block.Head.Count > 0 ? block.Head[0] : null,
        _ => null,
    };
}

/// <summary>
/// Reads lexed C# into what an AppHost is written in: blocks and statements, method declarations (the helpers it calls),
/// and fluent call chains. Anything else is kept as its text, never rejected.
/// </summary>
internal static partial class Parse
{
    /// <summary>The statements and blocks of a file.</summary>
    public static List<Item> Items(Tokens tokens)
    {
        var position = 0;
        var items = Block(tokens, ref position);
        // A stray `}` closes nothing: read on.
        while (position < tokens.Count)
        {
            position++;
            items.AddRange(Block(tokens, ref position));
        }

        return items;
    }

    /// <summary>The statements and blocks of a file's tokens.</summary>
    public static List<Item> Items(List<Token> tokens) => Items(new Tokens([.. tokens]));

    private static List<Item> Block(Tokens tokens, ref int position)
    {
        var items = new List<Item>();
        var current = new List<Token>();
        var depth = 0;
        while (position < tokens.Count)
        {
            var token = tokens[position];
            if (token.Is("(") || token.Is("["))
            {
                depth++;
            }
            else if (token.Is(")") || token.Is("]"))
            {
                depth = Math.Max(0, depth - 1);
            }
            else if (depth == 0 && token.Is(";"))
            {
                position++;
                if (current.Count > 0)
                {
                    items.Add(new Item.Statement(Take(current)));
                }

                continue;
            }
            else if (depth == 0 && token.Is("}"))
            {
                position++;
                if (current.Count > 0)
                {
                    items.Add(new Item.Statement(Take(current)));
                }

                return items;
            }
            else if (depth == 0 && token.Is("{"))
            {
                if (ExpressionBrace(current))
                {
                    // An initializer, a lambda's body or a switch expression: part of the statement.
                    var braces = 0;
                    while (position < tokens.Count)
                    {
                        var inner = tokens[position];
                        if (inner.Is("{"))
                        {
                            braces++;
                        }
                        else if (inner.Is("}"))
                        {
                            braces--;
                        }

                        current.Add(inner);
                        position++;
                        if (braces == 0)
                        {
                            break;
                        }
                    }

                    continue;
                }

                position++;
                var body = Block(tokens, ref position);
                items.Add(new Item.Block(Take(current), body));
                continue;
            }

            current.Add(token);
            position++;
        }

        if (current.Count > 0)
        {
            items.Add(new Item.Statement(Take(current)));
        }

        return items;
    }

    /// <summary>The tokens gathered so far, which <paramref name="current"/> then no longer holds.</summary>
    private static Tokens Take(List<Token> current)
    {
        var taken = new Tokens([.. current]);
        current.Clear();
        return taken;
    }

    /// <summary>Whether a <c>{</c> after <paramref name="head"/> belongs to an expression rather than opening a block.</summary>
    private static bool ExpressionBrace(List<Token> head)
    {
        if (head.Count == 0)
        {
            return false;
        }

        var first = head[0];
        if (first.Keyword("return") || first.Keyword("yield") || first.Keyword("throw") || first.Keyword("await"))
        {
            return true;
        }

        var depth = 0;
        for (var index = 0; index < head.Count; index++)
        {
            var token = head[index];
            if (token.Is("(") || token.Is("["))
            {
                depth++;
            }
            else if (token.Is(")") || token.Is("]"))
            {
                depth = Math.Max(0, depth - 1);
            }
            else if (depth == 0 && token.Keyword("where"))
            {
                // A generic declaration's constraints (`where T : IProjectMetadata, new()`): its body is a block, unless
                // it is an expression body (`=> new Services { … }`).
                return head.Skip(index).Any(t => t.Is("=>"));
            }
            else if (depth == 0
                && (token.Is("=") || token.Is("=>") || token.Is("??=") || token.Is("+=") || token.Is("-=") || token.Is("??")
                    || token.Keyword("new")
                    || (token.Keyword("switch") && !first.Keyword("switch"))))
            {
                return true;
            }
        }

        return false;
    }
}
