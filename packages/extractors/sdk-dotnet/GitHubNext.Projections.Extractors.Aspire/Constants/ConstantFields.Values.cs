using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>The values of constant fields: their initializers, resolved where their names lead.</summary>
internal sealed partial class ConstantFields
{
    /// <summary>
    /// An initializer's value, in its field's class of a file importing <paramref name="imports"/> with <c>using static</c>: a
    /// string, a concatenation, or a constant of the class (or one enclosing it), of an imported class, or of another
    /// class it qualifies.
    /// </summary>
    private string? Value(Expr expr, Declared field, IReadOnlyList<string> imports)
    {
        var type = field.Class;
        switch (expr)
        {
            case Expr.Str text:
                return text.Value;
            case Expr.Concat concat:
                var parts = new List<string>();
                foreach (var part in concat.Parts)
                {
                    if (Value(part, field, imports) is not { } value)
                    {
                        return null;
                    }

                    parts.Add(value);
                }

                return string.Concat(parts);
            case Expr.Ident name:
                var scope = type;
                while (true)
                {
                    var key = $"{scope}.{name.Text}";
                    if (_declared.ContainsKey(key))
                    {
                        if (Uninitialized(key, field))
                        {
                            return null;
                        }

                        return _values.TryGetValue(key, out var value) ? value : null;
                    }

                    var dot = scope.LastIndexOf('.');
                    if (dot < 0)
                    {
                        return Only((key, _) =>
                        {
                            var at = key.LastIndexOf('.');
                            return at >= 0 && key[(at + 1)..] == name.Text && Imported(key[..at], imports);
                        });
                    }

                    scope = scope[..dot];
                }

            case Expr.Member:
                if (Dotted(expr) is not { } path)
                {
                    return null;
                }

                // `Names.Prefix` in `Names` is the class's own field, read in its initialization order too.
                var last = path.LastIndexOf('.');
                if (last >= 0)
                {
                    var owner = path[..last];
                    if (type == owner || type.EndsWith("." + owner, StringComparison.Ordinal))
                    {
                        if (Uninitialized($"{type}.{path[(last + 1)..]}", field))
                        {
                            return null;
                        }
                    }
                }

                return Qualified(path);
            default:
                return null;
        }
    }

    /// <summary>
    /// Whether a <c>static readonly</c> field's initializer reads <paramref name="key"/> before C# has initialized it:
    /// another <c>static readonly</c> field of its class declared at or after it, or in another file of a partial class,
    /// whose order isn't defined. It reads null there, not the value the field is declared with.
    /// </summary>
    private bool Uninitialized(string key, Declared field)
    {
        if (field.Readonly is not { } position || !_readonly.TryGetValue(key, out var other))
        {
            return false;
        }

        var dot = key.LastIndexOf('.');
        return dot >= 0 && key[..dot] == field.Class && (other.File != field.File || other.Position >= position);
    }

    /// <summary>
    /// A <c>const</c> (or <c>static readonly string</c>) field as declared: its class's qualified name, its own name, its
    /// file, its initializer, and, for a <c>static readonly</c> one, its position among its file's fields.
    /// </summary>
    private sealed record Declared(string Class, string Name, string File, Expr Value, int? Readonly);

    /// <summary>The <c>const</c> fields <paramref name="items"/> declare in <paramref name="scope"/> (namespaces and classes enclosing them).</summary>
    private static void Declarations(List<Item> items, IReadOnlyList<string> scope, string file, List<Declared> declared)
    {
        var current = scope.ToList();
        foreach (var item in items)
        {
            switch (item)
            {
                case Item.Statement statement:
                    // A file-scoped `namespace N;` holds the rest of the file.
                    if (statement.Tokens.Count > 0 && statement.Tokens[0].Keyword("namespace"))
                    {
                        current.AddRange(statement.Tokens[1..].Select(token => token.Ident()).OfType<string>());
                    }
                    else if (current.Count > 0)
                    {
                        Fields(statement.Tokens, string.Join(".", current), file, declared);
                    }

                    break;
                case Item.Block block:
                    if (block.Head.Count > 0 && block.Head[0].Keyword("namespace"))
                    {
                        Declarations(block.Body, [.. current, .. block.Head[1..].Select(token => token.Ident()).OfType<string>()], file, declared);
                    }
                    else if (TypeName(block.Head) is { } name)
                    {
                        Declarations(block.Body, [.. current, name], file, declared);
                    }

                    break;
                default:
                    break;
            }
        }
    }

    /// <summary>The name a type declaration's head declares (<c>public static class Services</c>, <c>record class R</c>).</summary>
    private static string? TypeName(Tokens head)
    {
        for (var index = 0; index + 1 < head.Count; index++)
        {
            if (head[index + 1].Ident() is { } name && Types.Any(head[index].Keyword) && !Types.Contains(name))
            {
                return name;
            }
        }

        return null;
    }

    /// <summary>
    /// The fields a <c>const</c> declaration statement in <paramref name="type"/> declares (<c>const string A = "a", B = A + "b";</c>),
    /// or a <c>static readonly string</c> one does (<c>static readonly string Cache = Prefix + "cache";</c>).
    /// </summary>
    private static void Fields(Tokens tokens, string type, string file, List<Declared> declared)
    {
        // Attribute lists (`[Obsolete]`) before the modifiers.
        while (tokens.Count > 0 && tokens[0].Is("["))
        {
            if (Parse.Closing(tokens, 0) is not { } close)
            {
                return;
            }

            tokens = tokens[(close + 1)..];
        }

        var at = 0;
        while (at < tokens.Count && Modifiers.Any(tokens[at].Keyword))
        {
            at++;
        }

        var modifiers = tokens[..at];
        bool Has(string word) => modifiers.Any(token => token.Keyword(word));
        var declaration = tokens[at..];
        bool isReadonly;
        if (Has("const"))
        {
            // `const` declares a constant of any type; its value is read when it is a string.
            isReadonly = false;
        }
        else if (Has("static") && Has("readonly"))
        {
            // A static field's type comes before the first declarator's name (`string Unused, Cache = "cache"`): only a
            // string's initializer can name a resource.
            var first = Parse.Split(declaration, ",")[0];
            var nameAt = Parse.Find(first, "=") ?? first.Count;
            var text = string.Concat(first[..Math.Max(0, nameAt - 1)].Select(token => token.Text));
            if (text is not ("string" or "String" or "System.String" or "global::System.String"))
            {
                return;
            }

            isReadonly = true;
        }
        else
        {
            return;
        }

        if (declaration.TakeWhile(token => !token.Is("=")).Any(token => token.Is("(")))
        {
            return;
        }

        foreach (var declarator in Parse.Split(declaration, ","))
        {
            if (Parse.Find(declarator, "=") is not { } equals || equals == 0 || declarator[equals - 1].Ident() is not { } name)
            {
                continue;
            }

            int? position = isReadonly ? declared.Count(field => field.File == file) : null;
            declared.Add(new Declared(type, name, file, Expressions.Expression(declarator[(equals + 1)..]), position));
        }
    }
}
