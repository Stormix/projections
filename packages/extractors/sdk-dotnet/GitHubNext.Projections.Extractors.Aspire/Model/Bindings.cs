using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>Simple statements, the conditions they run under, and the variables they bind.</summary>
internal sealed partial class Evaluator
{
    private Value? SimpleStatement(Tokens tokens)
    {
        if (tokens.Count == 0)
        {
            return null;
        }

        var first = tokens[0];
        if (first.Keyword("return"))
        {
            var value = Eval(Expressions.Expression(tokens[1..]));
            if (_frames.Count > 0 && _conditional > _frames[^1].Entry)
            {
                // One path returns here; the rest of the helper is another, which runs only when this one doesn't.
                var frame = _frames[^1];
                frame.Returns.Add(value);
                frame.Diverged++;
                _conditional++;
                return null;
            }

            return value;
        }

        if (Jumps.Any(first.Keyword))
        {
            return null;
        }

        if (Parse.Find(tokens, "=") is { } equals)
        {
            var value = Eval(Expressions.Expression(tokens[(equals + 1)..]));
            var target = tokens[..equals];
            var name = target.Count > 0 ? target[^1].Ident() : null;
            var member = target.Count > 1 && Parse.MemberAccess(target, target.Count - 2) == target.Count - 1;
            if (name is not null && !member)
            {
                Bind(name, value);
            }
        }
        else
        {
            Eval(Expressions.Expression(tokens));
        }

        return null;
    }

    /// <summary>Reads the condition of an <c>if</c>, <c>else if</c>, <c>while</c> or <c>switch</c> head (<c>if (…)</c>), for what it calls.</summary>
    private void Condition(Tokens head)
    {
        var at = head.Count > 0 && head[0].Keyword("else") ? 1 : 0;
        var keyword = at < head.Count && (head[at].Keyword("if") || head[at].Keyword("while") || head[at].Keyword("switch"));
        if (keyword && at + 1 < head.Count && head[at + 1].Is("(") && Parse.Closing(head, at + 1) is { } close)
        {
            Eval(Expressions.Expression(head[(at + 2)..close]));
        }
    }

    /// <summary>
    /// An undecided <c>#if</c> group being read: the branch being read, the variables before it, and those each branch
    /// read so far left.
    /// </summary>
    private sealed class Group(int id, int branch, Dictionary<string, Value> incoming)
    {
        public int Id { get; } = id;

        public int Branch { get; set; } = branch;

        /// <summary>How many of its branches have been read.</summary>
        public int Visited { get; set; } = 1;

        public Dictionary<string, Value> Incoming { get; } = incoming;

        public List<Dictionary<string, Value>> Outgoing { get; } = [];
    }

    /// <summary>The variables after any of several paths: each what any path left it.</summary>
    private static Dictionary<string, Value> Merged(List<Dictionary<string, Value>> paths)
    {
        var values = new Dictionary<string, List<Value>>(StringComparer.Ordinal);
        foreach (var path in paths)
        {
            foreach (var (name, value) in path)
            {
                if (!values.TryGetValue(name, out var list))
                {
                    list = [];
                    values[name] = list;
                }

                list.Add(value);
            }
        }

        return values.ToDictionary(entry => entry.Key, entry => Value.Merge(entry.Value), StringComparer.Ordinal);
    }

    /// <summary>
    /// Moves between the undecided conditional compilation branches of statements read in turn, at <paramref name="line"/>:
    /// each branch of a group starts from the variables as they were before the group, and after it they are what any of
    /// its branches (or, without an <c>#else</c>, none of them) left. A variable each branch declares is then each
    /// branch's, and the next branch doesn't see the one before's.
    /// </summary>
    private void Branch(List<Group> groups, int line)
    {
        if (!_conditions.TryGetValue(_file, out var conditions))
        {
            return;
        }

        var branches = line == End ? [] : conditions.Branches(line).ToList();
        // A branch with no statements (an empty `#else`) leaves the variables as they were before the group.
        var exhaustive = groups.Select(group => conditions.Exhaustive(group.Id, group.Visited)).ToList();
        // Groups it is no longer in, innermost first.
        while (groups.Count > 0 && !branches.Any(branch => branch.Group == groups[^1].Id))
        {
            var complete = exhaustive[groups.Count - 1];
            var group = groups[^1];
            groups.RemoveAt(groups.Count - 1);
            group.Outgoing.Add(new Dictionary<string, Value>(Locals(), StringComparer.Ordinal));
            if (!complete)
            {
                group.Outgoing.Add(group.Incoming);
            }

            SetLocals(Merged(group.Outgoing));
        }

        foreach (var (id, branch) in branches)
        {
            var group = groups.Find(each => each.Id == id);
            if (group is null)
            {
                groups.Add(new Group(id, branch, new Dictionary<string, Value>(Locals(), StringComparer.Ordinal)));
            }
            else if (group.Branch != branch)
            {
                group.Branch = branch;
                group.Visited++;
                var locals = Locals();
                SetLocals(new Dictionary<string, Value>(group.Incoming, StringComparer.Ordinal));
                group.Outgoing.Add(locals);
            }
        }
    }

    /// <summary>The variables of the helper being followed, else of the AppHost's file.</summary>
    private Dictionary<string, Value> Locals() => _frames.Count > 0 ? _frames[^1].Locals : _globals;

    /// <summary>Replaces the variables <see cref="Locals"/> gives.</summary>
    private void SetLocals(Dictionary<string, Value> locals)
    {
        if (_frames.Count > 0)
        {
            _frames[^1].Locals = locals;
        }
        else
        {
            _globals = locals;
        }
    }

    /// <summary>Binds <paramref name="name"/>; under a condition, to what it held or this, since either path may run.</summary>
    private void Bind(string name, Value value)
    {
        // The scope that holds it: the innermost frame that does through closures (a lambda assigning a captured
        // variable), else the file's when every frame is a closure over it; else, declared here, the current one.
        int? scope = _frames.Count > 0 ? _frames.Count - 1 : null;
        for (var index = _frames.Count - 1; index >= 0; index--)
        {
            var frame = _frames[index];
            if (frame.Locals.ContainsKey(name))
            {
                scope = index;
                break;
            }

            if (!frame.Closure)
            {
                break;
            }

            if (index == 0 && _file == _mainFile && _globals.ContainsKey(name))
            {
                scope = null;
            }
        }

        // Only a runtime condition makes an assignment one alternative: a conditional compilation branch's is exact.
        var (entry, compiled) = scope is { } held ? (_frames[held].Entry, _frames[held].Compiled) : (0, 0);
        var conditional = _conditional - _compiled > entry - compiled;
        var locals = scope is { } at ? _frames[at].Locals : _globals;
        if (conditional && locals.TryGetValue(name, out var existing) && !existing.Equals(value))
        {
            value = Value.Merge([existing, value]);
        }

        locals[name] = value;
    }

    /// <summary>
    /// A name's value: a helper's local (or, in a local function, its declaring method's), else the file's;
    /// <see langword="null"/> when no statement read binds it.
    /// </summary>
    private Value? Find(string name)
    {
        for (var index = _frames.Count - 1; index >= 0; index--)
        {
            var frame = _frames[index];
            if (frame.Locals.TryGetValue(name, out var value))
            {
                return value;
            }

            if (!frame.Closure)
            {
                break;
            }
        }

        // The AppHost file's own variables, which a helper in another file doesn't see.
        if (_file != _mainFile)
        {
            return null;
        }

        return _globals.TryGetValue(name, out var global) ? global : null;
    }
}
