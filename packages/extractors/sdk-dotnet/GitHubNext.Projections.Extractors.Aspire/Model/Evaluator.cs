using GitHubNext.Projections.Extractors.Aspire.Lexing;
using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>
/// Evaluates an AppHost's source as far as it can be read without running it: the builder
/// <c>DistributedApplication.CreateBuilder</c> returns, the resources each <c>Add*</c> call on it (or on another
/// resource) adds, the variables that hold them, and what each chained call says about a resource. Helper methods
/// declared in the AppHost's project are followed with their arguments bound. Whatever needs the program to run (a name
/// computed at run time, a resource a helper in a package returns) is recorded as unresolved.
/// </summary>
internal sealed partial class Evaluator
{
    /// <summary>Nested helper calls followed at most.</summary>
    private const int MaxDepth = 16;

    /// <summary>The literal that is <see cref="Value.Null"/>.</summary>
    private const string NullLiteral = "null";

    /// <summary>The line past every other, which leaves every conditional compilation branch.</summary>
    private const int End = int.MaxValue;

    private static readonly string[] ConditionWords = ["if", "else", "while", "for", "foreach", "switch", "catch"];

    private readonly AppHost _app;

    /// <summary>The AppHost's file, whose variables are <see cref="_globals"/>.</summary>
    private readonly string _mainFile;

    private readonly List<Method> _methods;

    /// <summary>The positional records the AppHost's project declares: their properties, in order.</summary>
    private readonly Dictionary<string, List<string>> _records;

    /// <summary>The classes each file imports with <c>using static</c>, whose constants it names unqualified.</summary>
    private readonly Dictionary<string, List<string>> _imports;

    /// <summary>The helpers being followed, innermost last.</summary>
    private readonly List<Frame> _frames = [];

    /// <summary>Each file's conditional compilation branches that the known symbols don't decide, by line.</summary>
    private readonly Dictionary<string, Conditions> _conditions;

    /// <summary>
    /// The conditions of the undecided conditional compilation branches that enclose what is being read (and the calls
    /// that led to it), each an operand of <c>&amp;&amp;</c>.
    /// </summary>
    private readonly List<string> _directives = [];

    /// <summary>
    /// The own tests of those branches, outermost first (<c>UseSqlServer</c>, <c>else</c>), each with its file, group and
    /// branch: what a resource added there is keyed by.
    /// </summary>
    private readonly List<(CompiledBranch Branch, string Test)> _tests = [];

    /// <summary>The members of each enum the AppHost's project declares, by the enum's name.</summary>
    private readonly Dictionary<string, Declared> _enums;

    /// <summary>The AppHost file's variables.</summary>
    private Dictionary<string, Value> _globals = new(StringComparer.Ordinal);

    /// <summary>The file being read: the AppHost's, or a helper's being followed.</summary>
    private string _file;

    /// <summary>How many conditions or loops enclose what is being read.</summary>
    private int _conditional;

    /// <summary>
    /// How many of those are conditional compilation branches, within which an assignment is exact: each branch starts
    /// from the variables before its group, and the group merges them after it.
    /// </summary>
    private int _compiled;

    /// <summary>The line of the statement being read, in <see cref="_file"/>.</summary>
    private int _line;

    private Evaluator(
        AppHost app,
        string file,
        List<Method> methods,
        Dictionary<string, List<string>> records,
        Dictionary<string, List<string>> imports,
        Dictionary<string, Conditions> conditions,
        Dictionary<string, Declared> enums)
    {
        _app = app;
        _file = file;
        _mainFile = file;
        _methods = methods;
        _records = records;
        _imports = imports;
        _conditions = conditions;
        _enums = enums;
    }

    /// <summary>A conditional compilation branch: its file, its <c>#if</c> group's ID in the file and its index in the group.</summary>
    private readonly record struct CompiledBranch(string File, int Group, int Index);

    /// <summary>The locals of a helper being followed.</summary>
    private sealed class Frame
    {
        public Dictionary<string, Value> Locals { get; set; } = new(StringComparer.Ordinal);

        /// <summary>A local function's: it also sees the locals of the method it is declared in.</summary>
        public bool Closure { get; init; }

        /// <summary>How many conditions enclosed the call: more, and a statement is under one of the helper's own.</summary>
        public int Entry { get; init; }

        /// <summary>How many of those were conditional compilation branches.</summary>
        public int Compiled { get; init; }

        /// <summary>What its <c>return</c>s under a condition give.</summary>
        public List<Value> Returns { get; } = [];

        /// <summary>How many conditions its <c>return</c>s under a condition add to what follows them.</summary>
        public int Diverged { get; set; }

        /// <summary>Its type parameters, bound to the call's type arguments (<c>TProject</c> to <c>Projects.Api</c>).</summary>
        public Dictionary<string, string> Types { get; init; } = new(StringComparer.Ordinal);
    }

    /// <summary>
    /// An enum the AppHost's project declares: its members, and whether <c>Enum.GetValues</c> lists them in that order
    /// (none has an explicit value, which would order them by value).
    /// </summary>
    internal sealed record Declared(List<string> Members, bool Ordered)
    {
        public bool Equals(Declared? other) => other is not null && Ordered == other.Ordered && Members.SequenceEqual(other.Members);

        public override int GetHashCode() => Members.Count;
    }

    /// <summary>Reads one source file of <paramref name="app"/>.</summary>
    public static void Evaluate(AppHost app, string file, string source) => Evaluate(app, file, source, []);

    /// <summary>
    /// Reads one source file of <paramref name="app"/>, following calls into the helpers it and <paramref name="others"/>
    /// (file, source), the AppHost project's other files, declare.
    /// </summary>
    public static void Evaluate(AppHost app, string file, string source, IReadOnlyList<(string File, string Source)> others)
    {
        var lexed = Lexer.Lex(source, app.Symbols);
        var tokens = lexed.Tokens;
        var items = Parse.Items(tokens);
        var conditions = new Dictionary<string, Conditions>(StringComparer.Ordinal) { [file] = lexed.Conditions };
        var otherTokens = new List<(string File, List<Token> Tokens)>();
        foreach (var (other, otherSource) in others)
        {
            var otherLexed = Lexer.Lex(otherSource, app.Symbols);
            conditions[other] = otherLexed.Conditions;
            otherTokens.Add((other, otherLexed.Tokens));
        }

        var otherItems = otherTokens.Select(other => (other.File, Items: Parse.Items(other.Tokens))).ToList();
        var methods = new List<Method>();
        CollectMethods(items, methods, false, null, file);
        foreach (var (other, otherParsed) in otherItems)
        {
            CollectMethods(otherParsed, methods, false, null, other);
        }

        var records = new Dictionary<string, List<string>>(StringComparer.Ordinal);
        CollectRecords(items, records);
        var enums = new Dictionary<string, Declared>(StringComparer.Ordinal);
        CollectEnums(items, enums);
        foreach (var (_, otherParsed) in otherItems)
        {
            CollectRecords(otherParsed, records);
            CollectEnums(otherParsed, enums);
        }

        var imports = new Dictionary<string, List<string>>(StringComparer.Ordinal) { [file] = ConstantFields.Imports(tokens) };
        foreach (var (other, otherList) in otherTokens)
        {
            imports[other] = ConstantFields.Imports(otherList);
        }

        var evaluator = new Evaluator(app, file, methods, records, imports, conditions, enums);
        evaluator.Items(items);
        // A method of this file that creates a builder and that nothing in the file calls, such as a class's instance
        // method, runs as an entry point. One that is called runs where it is, under the conditions it is called under.
        bool Own(Method method) => method.File == file;
        bool Uncalled(string name)
        {
            var written = 0;
            for (var index = 0; index + 1 < tokens.Count; index++)
            {
                written += tokens[index].Keyword(name) && (tokens[index + 1].Is("(") || tokens[index + 1].Is("<")) ? 1 : 0;
            }

            return written <= methods.Count(method => Own(method) && method.Name == name);
        }

        for (var index = 0; index < methods.Count; index++)
        {
            var method = methods[index];
            if (Own(method) && !method.Local && method.Name != "Main" && CreatesBuilder(method.Body) && Uncalled(method.Name))
            {
                evaluator.Inline(index, null, [], [], [], 0);
            }
        }
    }

    /// <summary>Whether a source file declares an AppHost: it calls <c>DistributedApplication.CreateBuilder</c>.</summary>
    public static bool DeclaresAppHost(string source)
    {
        if (!source.Contains("CreateBuilder", StringComparison.Ordinal))
        {
            return false;
        }

        return CallsCreateBuilder(Lexer.Lex(source));
    }

    /// <summary>Whether <paramref name="tokens"/> hold <c>DistributedApplication.CreateBuilder</c>.</summary>
    private static bool CallsCreateBuilder(IReadOnlyList<Token> tokens)
    {
        for (var index = 0; index + 2 < tokens.Count; index++)
        {
            if (tokens[index].Keyword("DistributedApplication") && tokens[index + 1].Is(".") && tokens[index + 2].Keyword("CreateBuilder"))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// The positional records (and classes with a primary constructor) <paramref name="items"/> declare, by name: their
    /// properties in order, which <c>new Services(api, identity)</c> sets.
    /// </summary>
    private static void CollectRecords(List<Item> items, Dictionary<string, List<string>> records)
    {
        foreach (var item in items)
        {
            Tokens head;
            if (item is Item.Block block)
            {
                CollectRecords(block.Body, records);
                head = block.Head;
            }
            else
            {
                head = ((Item.Statement)item).Tokens;
            }

            if (Methods.PrimaryConstructor(head) is { } constructor)
            {
                records.TryAdd(constructor.Name, constructor.Parameters);
            }
        }
    }

    /// <summary>The members of each enum <paramref name="items"/> declare, by the enum's name.</summary>
    private static void CollectEnums(List<Item> items, Dictionary<string, Declared> enums)
    {
        foreach (var item in items)
        {
            if (item is not Item.Block block)
            {
                continue;
            }

            var head = block.Head;
            string? declared = null;
            for (var at = 0; at < head.Count; at++)
            {
                if (head[at].Keyword("enum"))
                {
                    declared = at + 1 < head.Count ? head[at + 1].Ident() : null;
                    break;
                }
            }

            if (declared is null)
            {
                CollectEnums(block.Body, enums);
                continue;
            }

            var declarations = block.Body.OfType<Item.Statement>().SelectMany(statement => Parse.Split(statement.Tokens, ",")).ToList();
            var members = new Declared(
                [.. declarations.Select(MemberName).OfType<string>()],
                !declarations.Any(tokens => Parse.Find(tokens, "=") is not null));
            // Enums of one name in different namespaces or types: none is known by that name.
            if (enums.TryGetValue(declared, out var known))
            {
                if (known != members)
                {
                    enums[declared] = new Declared([], false);
                }
            }
            else
            {
                enums[declared] = members;
            }
        }
    }

    /// <summary>An enum member's name, after its attributes (<c>[Description("…")] Api = 1</c>).</summary>
    private static string? MemberName(Tokens tokens)
    {
        var index = 0;
        while (index < tokens.Count && tokens[index].Is("["))
        {
            if (Parse.Closing(tokens, index) is not { } close)
            {
                return null;
            }

            index = close + 1;
        }

        return index < tokens.Count ? tokens[index].Ident() : null;
    }

    /// <summary>Whether a method's body calls <c>DistributedApplication.CreateBuilder</c>.</summary>
    private static bool CreatesBuilder(MethodBody body) => body switch
    {
        MethodBody.Block block => block.Items.Any(ItemCreatesBuilder),
        MethodBody.Expression expression => ExprCreatesBuilder(expression.Value),
        _ => false,
    };

    private static bool ItemCreatesBuilder(Item item) => item switch
    {
        Item.Statement statement => CallsCreateBuilder(statement.Tokens),
        Item.Block block => CallsCreateBuilder(block.Head) || block.Body.Any(ItemCreatesBuilder),
        _ => false,
    };

    private static bool ExprCreatesBuilder(Expr expr) => expr switch
    {
        Expr.Call call => (call.Name == "CreateBuilder"
                && call.Target is { } target
                && ConstantFields.Dotted(target) is { } path
                && path.EndsWith("DistributedApplication", StringComparison.Ordinal))
            || (call.Target is { } receiver && ExprCreatesBuilder(receiver))
            || call.Args.Any(arg => ExprCreatesBuilder(arg.Value)),
        Expr.Member member => ExprCreatesBuilder(member.Target),
        Expr.Concat concat => concat.Parts.Any(ExprCreatesBuilder),
        Expr.Either either => either.Options.Any(ExprCreatesBuilder),
        Expr.Tested tested => ExprCreatesBuilder(tested.Test) || ExprCreatesBuilder(tested.Value),
        _ => false,
    };

    /// <summary>
    /// The methods <paramref name="items"/> in <paramref name="file"/> declare; <paramref name="local"/> when they are
    /// inside a method's body (local functions), with the <paramref name="receiver"/> of the extension block they are in, if they are.
    /// </summary>
    private static void CollectMethods(List<Item> items, List<Method> methods, bool local, Parameter? receiver, string file)
    {
        Method Add(Method method, bool staticMember)
        {
            method = method with { Local = local, File = file };
            // An extension block's instance members extend its receiver; its static members don't.
            if (receiver is not null && !staticMember && !(method.Parameters.Count > 0 && method.Parameters[0].Receiver))
            {
                method = method with { Parameters = [receiver, .. method.Parameters] };
            }

            return method;
        }

        static bool IsStatic(Tokens head) => head.TakeWhile(t => !t.Is("(")).Any(t => t.Keyword("static"));

        foreach (var item in items)
        {
            switch (item)
            {
                case Item.Statement statement:
                    if (Methods.Method(statement.Tokens, null) is { } method)
                    {
                        methods.Add(Add(method, IsStatic(statement.Tokens)));
                    }
                    else if (receiver is not null && Methods.Property(statement.Tokens) is { } property)
                    {
                        // An extension block's property, such as a catalog's `string Name => service.Entry.Name`.
                        methods.Add(Add(property, IsStatic(statement.Tokens)));
                    }

                    break;
                case Item.Block block:
                    if (Methods.Method(block.Head, block.Body) is { } declared)
                    {
                        methods.Add(Add(declared, IsStatic(block.Head)));
                        CollectMethods(block.Body, methods, true, null, file);
                    }
                    else
                    {
                        var extension = Methods.ExtensionReceiver(block.Head);
                        CollectMethods(block.Body, methods, local, extension ?? receiver, file);
                    }

                    break;
                default:
                    break;
            }
        }
    }
}
