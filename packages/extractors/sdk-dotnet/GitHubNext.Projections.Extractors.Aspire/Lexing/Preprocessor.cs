namespace GitHubNext.Projections.Extractors.Aspire.Lexing;

/// <summary>
/// The directives of a file, read line by line: <c>#if</c>, <c>#elif</c>, <c>#else</c> and <c>#endif</c> groups, and the
/// <c>#define</c> and <c>#undef</c> that set symbols for the rest of it: which lines are skipped, and under which
/// conditions the rest are.
/// </summary>
internal sealed class Preprocessor(Symbols symbols)
{
    /// <summary>The test of an <c>#else</c> branch, which has no expression of its own.</summary>
    private const string Else = "else";

    private readonly Symbols _symbols = symbols.Clone();
    private readonly List<Group> _groups = [];

    /// <summary>How many groups it has read.</summary>
    private int _count;

    /// <summary>
    /// The groups one of whose undecided branches is certain to be read (those with an <c>#else</c>, or a branch the
    /// symbols select), with how many of their branches may be read.
    /// </summary>
    public SortedDictionary<int, int> Exhaustive { get; } = [];

    /// <summary>Whether the lines after the last directive are read.</summary>
    public bool Live() => _groups.Count == 0 || _groups[^1].Current() != Condition.False;

    /// <summary>The conditions that the lines after the last directive are read under, outermost first, each an operand of <c>&amp;&amp;</c>.</summary>
    public List<string> Clauses()
    {
        var clauses = new List<string>();
        foreach (var group in _groups)
        {
            if (group.Current() is Condition.Depends depends)
            {
                foreach (var clause in depends.Node.Clauses())
                {
                    if (!clauses.Contains(clause))
                    {
                        clauses.Add(clause);
                    }
                }
            }
        }

        return clauses;
    }

    /// <summary>
    /// The own tests of the undecided branches enclosing the lines after the last directive, outermost first: what its
    /// directive tests, as the known symbols leave it, or <c>else</c> for an <c>#else</c> (or an <c>#elif</c> the
    /// symbols make true). A branch's test doesn't mention its siblings.
    /// </summary>
    public List<string> Tests() =>
        [.. _groups
            .Where(group => group.Current() is Condition.Depends)
            .Select(group => group.Branches.Count > 0 && group.Branches[^1] is Condition.Depends own ? own.Node.Test() : Else)];

    /// <summary>The undecided branches enclosing the lines after the last directive, outermost first: each group's ID and the branch's index in it.</summary>
    public List<(int Group, int Branch)> Branches() =>
        [.. _groups.Where(group => group.Current() is Condition.Depends).Select(group => (group.Id, group.Branches.Count - 1))];

    /// <summary>Reads a directive line (<c>#if X</c>); other directives (<c>#region</c>, <c>#pragma</c>, <c>#:project</c>) change nothing.</summary>
    public void Directive(string line)
    {
        line = line.TrimStart().TrimStart('#').TrimStart();
        var wordEnd = 0;
        while (wordEnd < line.Length && char.IsAsciiLetter(line[wordEnd]))
        {
            wordEnd++;
        }

        var (word, rest) = (line[..wordEnd], line[wordEnd..]);
        var live = Live();
        switch (word)
        {
            case "if":
                _count++;
                _groups.Add(new Group(_count, live, [_symbols.Evaluate(rest)]));
                break;
            case "elif" or "else":
                var own = word == "elif" ? _symbols.Evaluate(rest) : Condition.True;
                if (_groups.Count > 0)
                {
                    _groups[^1].Branches.Add(own);
                }

                break;
            case "endif":
                if (_groups.Count > 0)
                {
                    var group = _groups[^1];
                    _groups.RemoveAt(_groups.Count - 1);
                    // The branches up to the first that is certain to be read, but those that never are.
                    var feasible = 0;
                    foreach (var branch in group.Branches)
                    {
                        if (branch != Condition.False)
                        {
                            feasible++;
                        }

                        if (branch == Condition.True)
                        {
                            Exhaustive[group.Id] = feasible;
                            break;
                        }
                    }
                }

                break;
            case "define" or "undef" when live:
                var symbol = rest.Split((char[]?)null, StringSplitOptions.RemoveEmptyEntries).FirstOrDefault();
                if (symbol is null)
                {
                    return;
                }

                if (Branches().Count > 0)
                {
                    // Set in a branch that may not be read: either.
                    _symbols.Defined.Remove(symbol);
                    _symbols.Undefined.Remove(symbol);
                }
                else if (word == "define")
                {
                    _symbols.Undefined.Remove(symbol);
                    _symbols.Defined.Add(symbol);
                }
                else
                {
                    _symbols.Defined.Remove(symbol);
                    _symbols.Undefined.Add(symbol);
                }

                break;
            default:
                break;
        }
    }

    /// <summary>One <c>#if … #endif</c>: whether what encloses it is read at all, and its branches so far, each with its own condition.</summary>
    private sealed class Group(int id, bool enclosing, List<Condition> branches)
    {
        /// <summary>Unique within the file.</summary>
        public int Id { get; } = id;

        public List<Condition> Branches { get; } = branches;

        /// <summary>The current branch's condition: its own, and that no earlier branch's was taken.</summary>
        public Condition Current()
        {
            if (Branches.Count == 0)
            {
                return Condition.True;
            }

            if (!enclosing)
            {
                return Condition.False;
            }

            return Condition.And(Branches.Take(Branches.Count - 1).Select(earlier => earlier.Not()).Append(Branches[^1]));
        }
    }
}
