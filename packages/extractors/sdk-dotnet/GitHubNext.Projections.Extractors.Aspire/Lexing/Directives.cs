namespace GitHubNext.Projections.Extractors.Aspire.Lexing;

/// <summary>
/// A condition of conditional compilation, simplified by the known symbols: true, false, or what it still depends on.
/// A branch whose condition the known symbols decide is read when it is true and skipped when it is false, as the
/// compiler would. A symbol is known when the project defines it (<c>&lt;DefineConstants&gt;</c>) or the file
/// <c>#define</c>s or <c>#undef</c>s it; any other (<c>DEBUG</c>, a <c>dotnet new</c> template's <c>UsePostgreSQL</c>)
/// may be either, so a branch it decides is read as conditional code, with its condition.
/// </summary>
internal abstract record Condition
{
    public static readonly Condition True = new Known(true);
    public static readonly Condition False = new Known(false);

    /// <summary>True or false.</summary>
    public sealed record Known(bool Value) : Condition;

    /// <summary>What it still depends on.</summary>
    public sealed record Depends(Node Node) : Condition;

    public Condition Not() => this switch
    {
        Known known => known.Value ? False : True,
        Depends { Node: Node.Not not } => new Depends(not.Inner),
        Depends depends => new Depends(new Node.Not(depends.Node)),
        _ => this,
    };

    public static Condition And(IEnumerable<Condition> conditions)
    {
        var nodes = new List<Node>();
        foreach (var condition in conditions)
        {
            if (condition == False)
            {
                return False;
            }
            else if (condition is Depends { Node: Node.And and })
            {
                nodes.AddRange(and.Nodes);
            }
            else if (condition is Depends depends)
            {
                nodes.Add(depends.Node);
            }
        }

        return Joined(nodes, True, nodes => new Node.And(nodes));
    }

    public static Condition Or(IEnumerable<Condition> conditions)
    {
        var nodes = new List<Node>();
        foreach (var condition in conditions)
        {
            if (condition == True)
            {
                return True;
            }
            else if (condition is Depends { Node: Node.Or or })
            {
                nodes.AddRange(or.Nodes);
            }
            else if (condition is Depends depends)
            {
                nodes.Add(depends.Node);
            }
        }

        return Joined(nodes, False, nodes => new Node.Or(nodes));
    }

    public static Condition EqualTo(Condition left, Condition right, bool equal)
    {
        if (left is Depends || right is Depends)
        {
            return new Depends(new Node.Equality(left, right, equal));
        }

        return (left == right) == equal ? True : False;
    }

    /// <summary>As C# writes it, binding at least as tightly as <paramref name="precedence"/> (0 <c>||</c>, 1 <c>&amp;&amp;</c>, 2 <c>==</c>, 3 a unary or a symbol).</summary>
    public string Text(int precedence) => this switch
    {
        Known known => known.Value ? "true" : "false",
        Depends depends => depends.Node.Text(precedence),
        _ => "",
    };

    /// <summary>No node is <paramref name="empty"/>, one is itself, more are <paramref name="join"/>ed.</summary>
    private static Condition Joined(List<Node> nodes, Condition empty, Func<List<Node>, Node> join) => nodes.Count switch
    {
        0 => empty,
        1 => new Depends(nodes[0]),
        _ => new Depends(join(nodes)),
    };
}

/// <summary>What an undecided condition depends on.</summary>
internal abstract record Node
{
    public sealed record Symbol(string Name) : Node;

    public sealed record Not(Node Inner) : Node;

    public sealed record And(List<Node> Nodes) : Node
    {
        public bool Equals(And? other) => other is not null && Nodes.SequenceEqual(other.Nodes);

        public override int GetHashCode() => Nodes.Count;
    }

    public sealed record Or(List<Node> Nodes) : Node
    {
        public bool Equals(Or? other) => other is not null && Nodes.SequenceEqual(other.Nodes);

        public override int GetHashCode() => Nodes.Count;
    }

    /// <summary><c>a == b</c> (<paramref name="Equal"/>) or <c>a != b</c>, between conditions at least one of which is unknown.</summary>
    public sealed record Equality(Condition Left, Condition Right, bool Equal) : Node;

    public string Text(int precedence)
    {
        var (own, text) = this switch
        {
            Symbol symbol => (3, symbol.Name),
            Not not => (3, "!" + not.Inner.Text(3)),
            And and => (1, string.Join(" && ", and.Nodes.Select(node => node.Text(2)))),
            Or or => (0, string.Join(" || ", or.Nodes.Select(node => node.Text(1)))),
            Equality equals => (2, $"{equals.Left.Text(3)} {(equals.Equal ? "==" : "!=")} {equals.Right.Text(3)}"),
            _ => (3, ""),
        };
        return own < precedence ? $"({text})" : text;
    }

    /// <summary>The condition as C# writes it on its own (<c>UsePostgreSQL</c>, <c>A || B</c>).</summary>
    public string Test() => Text(0);

    /// <summary>The conjuncts of a branch's condition, each as C# writes it as an operand of <c>&amp;&amp;</c>.</summary>
    public List<string> Clauses() => this is And and ? [.. and.Nodes.Select(node => node.Text(2))] : [Text(2)];
}
