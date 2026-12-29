using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Aspire.Lexing;
using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>
/// The <c>const</c> string fields an AppHost names its resources with: those its own source declares and those of the
/// projects it references (<c>Services.WebApi</c> in a shared project), each a constant string or a concatenation of
/// them. A <c>static readonly string</c> field initialized with one is read the same way: nothing but a static
/// constructor could assign it again, which an AppHost's names never need.
/// </summary>
internal sealed partial class ConstantFields
{
    private static readonly string[] Types = ["class", "struct", "record", "interface"];

    /// <summary>Modifiers a field declaration may start with.</summary>
    private static readonly string[] Modifiers = ["public", "private", "protected", "internal", "file", "new", "static", "readonly", "const"];

    /// <summary>Constant string fields by qualified name (<c>Shop.Shared.Services.WebApi</c>).</summary>
    private readonly SortedDictionary<string, string> _values = new(ByteOrder.Instance);

    /// <summary>Every field declared, resolved or not, with its file: a name that may be a field never resolved is no other field's.</summary>
    private readonly SortedDictionary<string, string> _declared = new(ByteOrder.Instance);

    /// <summary>The <c>static readonly</c> fields, by qualified name: their file and position in it, which C# initializes in.</summary>
    private readonly SortedDictionary<string, (string File, int Position)> _readonly = new(ByteOrder.Instance);

    /// <summary>The constants <paramref name="sources"/> (file, source) declare, each resolved once every constant it names is.</summary>
    public static ConstantFields Read(IEnumerable<(string File, string Source)> sources) => Read(sources, _ => null);

    /// <summary>
    /// The constants <paramref name="sources"/> declare, each file's <c>#if</c> branches decided by the symbols
    /// <paramref name="symbols"/> gives for it (its project's), or every branch read when it gives none.
    /// </summary>
    public static ConstantFields Read(IEnumerable<(string File, string Source)> sources, Func<string, Symbols?> symbols)
    {
        var declared = new List<Declared>();
        var fileImports = new SortedDictionary<string, List<string>>(ByteOrder.Instance);
        foreach (var (file, source) in sources)
        {
            if (!MayDeclare(source))
            {
                continue;
            }

            var tokens = symbols(file) is { } known ? Lexer.Lex(source, known).Tokens : Lexer.Lex(source);
            Declarations(Parse.Items(tokens), [], file, declared);
            fileImports[file] = Imports(tokens);
        }

        var constants = new ConstantFields();
        foreach (var field in declared)
        {
            constants._declared[$"{field.Class}.{field.Name}"] = field.File;
        }

        foreach (var field in declared)
        {
            if (field.Readonly is { } position)
            {
                constants._readonly[$"{field.Class}.{field.Name}"] = (field.File, position);
            }
        }

        // A constant resolves once every field it may name has, so none binds to another declared later.
        while (true)
        {
            var resolved = false;
            foreach (var field in declared)
            {
                var key = $"{field.Class}.{field.Name}";
                if (constants._values.ContainsKey(key))
                {
                    continue;
                }

                var imports = fileImports.TryGetValue(field.File, out var found) ? found : [];
                if (constants.Value(field.Value, field, imports) is { } value)
                {
                    constants._values[key] = value;
                    resolved = true;
                }
            }

            if (!resolved)
            {
                return constants;
            }
        }
    }

    /// <summary>
    /// The value of the constant a qualified name (<c>Services.WebApi</c>, <c>Shop.Shared.Services.WebApi</c>, or
    /// <c>global::Shop.Shared.Services.WebApi</c>, which names only that) names: the one field whose qualified name ends
    /// with it, or several with the same value.
    /// </summary>
    public string? Qualified(string path)
    {
        var exact = path.StartsWith("global::", StringComparison.Ordinal);
        if (exact)
        {
            path = path["global::".Length..];
        }

        var suffix = "." + path;
        return Only((key, _) => key == path || (!exact && key.EndsWith(suffix, StringComparison.Ordinal)));
    }

    /// <summary>
    /// The value of the constant a simple name names in <paramref name="file"/>: one its classes declare, or a class it
    /// imports with <c>using static</c> (<paramref name="imports"/>) does.
    /// </summary>
    public string? Simple(string name, string file, IReadOnlyList<string> imports) =>
        Only((key, declared) =>
        {
            var dot = key.LastIndexOf('.');
            if (dot < 0)
            {
                return false;
            }

            var (type, field) = (key[..dot], key[(dot + 1)..]);
            return field == name && (declared == file || Imported(type, imports));
        });

    /// <summary>Whether a source file may declare a field <see cref="Read(IEnumerable{ValueTuple{string, string}})"/> reads, so that other files needn't be parsed.</summary>
    public static bool MayDeclare(string source) => source.Contains("const", StringComparison.Ordinal) || source.Contains("readonly", StringComparison.Ordinal);

    /// <summary>A qualified name as written (<c>Shop.Shared.Services.WebApi</c>), when <paramref name="expr"/> is one.</summary>
    public static string? Dotted(Expr expr) => expr switch
    {
        Expr.Ident name => name.Text,
        Expr.Member member => Dotted(member.Target) is { } target ? $"{target}.{member.Name}" : null,
        _ => null,
    };

    /// <summary>The classes <c>using static</c> imports in a file's tokens.</summary>
    public static List<string> Imports(List<Token> tokens)
    {
        var found = new List<string>();
        for (var index = 0; index + 1 < tokens.Count; index++)
        {
            if (tokens[index].Keyword("using") && tokens[index + 1].Keyword("static"))
            {
                var rest = tokens.Skip(index + 2).ToList();
                var end = rest.FindIndex(token => token.Is(";"));
                // `global::A.B` stays qualified from the global namespace, as a name written so does.
                var name = string.Concat(rest.Take(end < 0 ? rest.Count : end).Select(token => token.Text));
                if (name.Length > 0)
                {
                    found.Add(name);
                }
            }
        }

        return found;
    }

    /// <summary>Whether <paramref name="type"/> is one <paramref name="imports"/> (a file's <c>using static</c> classes) names.</summary>
    private static bool Imported(string type, IReadOnlyList<string> imports) =>
        imports.Any(import => import.StartsWith("global::", StringComparison.Ordinal)
            ? type == import["global::".Length..]
            : type == import || type.EndsWith("." + import, StringComparison.Ordinal));

    /// <summary>The value of the fields <paramref name="matches"/> (qualified name, file) when there are any, each is resolved and all are the same.</summary>
    private string? Only(Func<string, string, bool> matches)
    {
        string? found = null;
        foreach (var (key, file) in _declared)
        {
            if (!matches(key, file))
            {
                continue;
            }

            if (!_values.TryGetValue(key, out var value))
            {
                return null;
            }

            if (found is not null && found != value)
            {
                return null;
            }

            found = value;
        }

        return found;
    }
}
