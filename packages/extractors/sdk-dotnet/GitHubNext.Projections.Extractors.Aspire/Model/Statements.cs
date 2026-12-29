using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>Statements in order: declarations, assignments and expressions, under the conditions and loops that enclose them.</summary>
internal sealed partial class Evaluator
{
    private static readonly string[] ConditionHeads = ["if", "while", "for", "foreach", "using", "lock", "fixed"];

    private static readonly string[] Modifiers =
    [
        "using", "do", "try", "finally", "unsafe", "const", "static", "readonly", "private", "public", "internal", "protected",
    ];

    private static readonly string[] Jumps = ["yield", "throw", "break", "continue", "goto"];

    /// <summary>What <see cref="Enter"/> entered: how many conditions, and how many branch tests.</summary>
    private readonly record struct Entered(int Clauses, int Tests);

    /// <summary>Reads statements in order; a <c>return</c> ends them with its value.</summary>
    private Value? Items(List<Item> items)
    {
        var groups = new List<Group>();
        foreach (var item in items)
        {
            var first = item.First();
            Branch(groups, first?.Line ?? 0);
            if (item is Item.Statement statement)
            {
                if (Methods.Method(statement.Tokens, null) is not null || Methods.Property(statement.Tokens) is not null)
                {
                    continue;
                }

                _line = first?.Line ?? _line;
                var entered = Enter(first?.Line ?? 0);
                var returned = Statement(statement.Tokens);
                Leave(entered);
                if (returned is not null)
                {
                    return returned;
                }
            }
            else if (item is Item.Block block)
            {
                _line = first?.Line ?? _line;
                var entered = Enter(first?.Line ?? 0);
                var returned = Block(block.Head, block.Body);
                Leave(entered);
                if (returned is not null)
                {
                    return returned;
                }
            }
        }

        Branch(groups, End);
        return null;
    }

    /// <summary>
    /// Enters the conditional compilation branches enclosing <paramref name="line"/> of the file being read that the known
    /// symbols don't decide, beyond those already entered: what is read there is conditional. What it entered, for
    /// <see cref="Leave"/>.
    /// </summary>
    private Entered Enter(int line)
    {
        if (!_conditions.TryGetValue(_file, out var conditions))
        {
            return default;
        }

        var clauses = conditions.Clauses(line).Where(clause => !_directives.Contains(clause)).ToList();
        var tests = conditions.Branches(line)
            .Zip(conditions.Tests(line))
            .Select(pair => (Branch: new CompiledBranch(_file, pair.First.Group, pair.First.Branch), Test: pair.Second))
            .Where(test => !_tests.Any(entered => entered.Branch == test.Branch))
            .ToList();
        _directives.AddRange(clauses);
        _tests.AddRange(tests);
        var any = clauses.Count > 0 ? 1 : 0;
        _conditional += any;
        _compiled += any;
        return new Entered(clauses.Count, tests.Count);
    }

    private void Leave(Entered entered)
    {
        _tests.RemoveRange(_tests.Count - entered.Tests, entered.Tests);
        if (entered.Clauses > 0)
        {
            _directives.RemoveRange(_directives.Count - entered.Clauses, entered.Clauses);
            _conditional--;
            _compiled--;
        }
    }

    /// <summary>
    /// Reads a block: a method's declaration (an entry point runs), or a statement with a body, whose <c>return</c> ends
    /// the helper being followed.
    /// </summary>
    private Value? Block(Tokens head, List<Item> body)
    {
        if (Methods.Method(head, body) is { } method)
        {
            // An entry point runs; any other method runs only when called.
            if (method.Name == "Main" && _frames.Count == 0)
            {
                Items(body);
            }

            return null;
        }

        var conditional = (head.Count > 0 && ConditionWords.Any(head[0].Keyword)) || head.Any(t => t.Keyword("case") || t.Keyword("default"));
        Condition(head);
        // `x = y switch {`, a `using (var x = …)` block and the like read their head too.
        if (head.Count > 0 && head[0].Keyword("using"))
        {
            Statement(head);
        }

        var scoped = head.Count > 0 && head[0].Keyword("foreach") ? Foreach(head) : null;
        var add = conditional ? 1 : 0;
        _conditional += add;
        var returned = Items(body);
        _conditional -= add;
        if (scoped is { } bound)
        {
            Restore(bound.Name, bound.Previous);
        }

        return _frames.Count > 0 ? returned : null;
    }

    private Value? Statement(Tokens tokens)
    {
        var conditional = false;
        var constant = false;
        // The variables of the `foreach` loops this statement is the body of, and what each name held before.
        var scoped = new List<(string Name, Value? Previous)>();
        while (true)
        {
            if (tokens.Count == 0)
            {
                return null;
            }

            var first = tokens[0];
            if (ConditionHeads.Any(first.Keyword) && tokens.Count > 1 && tokens[1].Is("("))
            {
                if (Parse.Closing(tokens, 1) is not { } close)
                {
                    return null;
                }

                if (first.Keyword("foreach"))
                {
                    if (Foreach(tokens) is { } bound)
                    {
                        scoped.Add(bound);
                    }
                }
                else
                {
                    Condition(tokens);
                }

                conditional |= !first.Keyword("using") && !first.Keyword("lock") && !first.Keyword("fixed");
                tokens = tokens[(close + 1)..];
            }
            else if (first.Keyword("else"))
            {
                conditional = true;
                tokens = tokens[1..];
            }
            else if (first.Keyword("case") || (first.Keyword("default") && tokens.Count > 1 && tokens[1].Is(":")))
            {
                // A switch section's label, before its first statement.
                conditional = true;
                if (Parse.Find(tokens, ":") is not { } colon)
                {
                    return null;
                }

                tokens = tokens[(colon + 1)..];
            }
            else if (Modifiers.Any(first.Keyword))
            {
                constant |= first.Keyword("const");
                tokens = tokens[1..];
            }
            else
            {
                break;
            }
        }

        var add = conditional ? 1 : 0;
        _conditional += add;
        Value? result;
        if (constant)
        {
            // `const string A = "a", B = A + "b";` declares each in turn.
            foreach (var declarator in Parse.Split(tokens, ","))
            {
                SimpleStatement(declarator);
            }

            result = null;
        }
        else
        {
            result = SimpleStatement(tokens);
        }

        _conditional -= add;
        for (var index = scoped.Count - 1; index >= 0; index--)
        {
            Restore(scoped[index].Name, scoped[index].Previous);
        }

        return result;
    }
}
