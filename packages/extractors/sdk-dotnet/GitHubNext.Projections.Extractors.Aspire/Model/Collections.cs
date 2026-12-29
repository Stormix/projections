using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>
/// Objects and collections a helper builds and returns, their members, the <c>foreach</c> loops over them, the type
/// arguments a generic helper is called with, and the collections an AppHost builds from what it knows: LINQ's
/// <c>Select</c>, <c>ToDictionary</c> and <c>ForEach</c> over a known collection run their lambdas for each element, a
/// dictionary's entries keep their keys, and an index into one is the element it names.
/// </summary>
internal sealed partial class Evaluator
{
    /// <summary>The methods LINQ runs a lambda for each element with.</summary>
    private static readonly string[] Each = ["Select", "ToDictionary", "ForEach"];

    /// <summary>The methods whose result is the collection itself (filtered or reordered, which reading every element over-approximates).</summary>
    private static readonly string[] Same =
    [
        "Where", "OrderBy", "OrderByDescending", "ThenBy", "ThenByDescending", "Distinct", "DistinctBy", "ToList", "ToArray",
        "ToHashSet", "AsEnumerable", "Reverse",
    ];

    /// <summary>The name a collection marks each element of with, when it has filtered or reordered them, whose positions are then unknown.</summary>
    private const string Unordered = "*";

    /// <summary>
    /// Binds a <c>foreach</c> loop's variable (<c>foreach (var database in databases)</c>) to each element it iterates, for
    /// its body only: the name and what it held before, which <see cref="Restore"/> puts back after the body.
    /// </summary>
    private (string Name, Value? Previous)? Foreach(Tokens head)
    {
        if (Parse.Closing(head, 1) is not { } close)
        {
            return null;
        }

        var inner = head[2..close];
        var at = -1;
        for (var index = 0; index < inner.Count; index++)
        {
            if (inner[index].Keyword("in"))
            {
                at = index;
                break;
            }
        }

        if (at < 0)
        {
            return null;
        }

        var collection = Eval(Expressions.Expression(inner[(at + 1)..]));
        // A deconstruction (`var (name, value)`) binds nothing it can follow.
        if (at == 0 || inner[at - 1].Ident() is not { } name)
        {
            return null;
        }

        var locals = Locals();
        var previous = locals.TryGetValue(name, out var held) ? held : null;
        locals[name] = Elements(collection);
        return (name, previous);
    }

    /// <summary>Puts back what <paramref name="name"/> held before a loop bound it, or unbinds it.</summary>
    private void Restore(string name, Value? previous)
    {
        var locals = Locals();
        if (previous is not null)
        {
            locals[name] = previous;
        }
        else
        {
            locals.Remove(name);
        }
    }

    /// <summary>Type arguments as the helpers being followed bind them: <c>TProject</c> is the <c>Projects.Api</c> it was called with.</summary>
    private List<string> Types(List<string> generics) => [.. generics.Select(generic =>
    {
        for (var index = _frames.Count - 1; index >= 0; index--)
        {
            var frame = _frames[index];
            if (frame.Types.TryGetValue(generic, out var bound))
            {
                return bound;
            }

            if (!frame.Closure)
            {
                break;
            }
        }

        return generic;
    })];

    /// <summary>
    /// A member of a value: of a resource, a part of it (its <c>Resource</c> is itself); of an object, the value it set,
    /// else (a property it computes, such as one listing its members) any of those it holds when it names each.
    /// </summary>
    private static Value MemberOf(Value value, string name)
    {
        switch (value)
        {
            case Value.Resource resource when name == "Resource":
                return resource;
            case Value.Resource resource:
                return new Value.Part(resource.Key, null);
            case Value.Part part:
                return new Value.Part(part.Key, null);
            case Value.Object @object:
                for (var index = @object.Members.Count - 1; index >= 0; index--)
                {
                    if (@object.Members[index].Name == name)
                    {
                        return @object.Members[index].Value;
                    }
                }

                if (@object.Members.Any(member => member.Name is null))
                {
                    return Value.Unknown;
                }

                return Value.Merge(@object.Members.Select(member => member.Value).Where(member => !member.Equals(Value.Unknown)));
            case Value.Either either:
                return Value.Merge(either.Options.Select(option => MemberOf(option, name)));
            default:
                return Value.Unknown;
        }
    }

    /// <summary>
    /// What iterating a value gives: each element of a collection, or of each a condition chooses between. A resource
    /// among them is one already (an object's computed property, such as one listing its members, is any of them).
    /// </summary>
    private static Value Elements(Value value) => value switch
    {
        Value.Object @object => Value.Merge(@object.Members.Select(member => member.Value).Where(member => !member.Equals(Value.Unknown))),
        Value.Either either => Value.Merge(either.Options.Select(Elements)),
        Value.Resource or Value.Part => value,
        _ => Value.Unknown,
    };

    /// <summary><c>target[key]</c>: the entry a dictionary keyed by constants (or enum members) has for the key, else any of its values.</summary>
    private Value Index(Expr target, Expr key)
    {
        var collection = Eval(target);
        // A constant position: `queues[0]`.
        if (key is Expr.Other other
            && Position(other.Text) is { } position
            && collection is Value.Object @object
            && @object.Members.All(member => member.Name is null))
        {
            return position < (ulong)@object.Members.Count ? @object.Members[(int)position].Value : Value.Unknown;
        }

        var name = KeyName(Eval(key));
        return Entry(collection, name);
    }

    /// <summary>A position as an unsigned integer literal is written (an optional <c>+</c>, then digits).</summary>
    private static ulong? Position(string text)
    {
        var digits = text.StartsWith('+') ? text[1..] : text;
        if (digits.Length == 0 || !digits.All(char.IsAsciiDigit))
        {
            return null;
        }

        return ulong.TryParse(digits, System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out var value) ? value : null;
    }

    /// <summary>
    /// A call on a collection: LINQ's <c>Select</c>, <c>ToDictionary</c> and <c>ForEach</c> run their lambdas for each
    /// element, and the methods that filter or reorder it are the collection; <see langword="null"/> when
    /// <paramref name="receiver"/> isn't one.
    /// </summary>
    private Value? CollectionCall(Value receiver, string name, List<Arg> args)
    {
        if (receiver is not Value.Object @object)
        {
            return null;
        }

        var members = @object.Members;
        var each = Each.Contains(name);
        if (!each && !Same.Contains(name))
        {
            return null;
        }

        // The lambdas in the order the method takes them: `keySelector` before `elementSelector`, however written.
        var lambdas = args
            .Select((arg, position) => (arg, position))
            .Where(pair => pair.arg.Value is Expr.Lambda)
            .Select(pair => (Rank: pair.arg.Name switch
            {
                "keySelector" => 0,
                "elementSelector" => 1,
                _ => pair.position,
            }, Lambda: (Expr.Lambda)pair.arg.Value))
            .OrderBy(pair => pair.Rank)
            .ToList();
        // Any other argument (a comparer) is read once, for what it calls.
        foreach (var arg in args.Where(arg => arg.Value is not Expr.Lambda))
        {
            Eval(arg.Value);
        }

        // A dictionary's elements are its entries, each with its `Key` and `Value`.
        var elements = members.Select(member => member.Name is { } key && key != Unordered
            ? new Value.Object([("Key", KeyValue(key)), ("Value", member.Value)])
            : member.Value).ToList();
        // Each element's result of each lambda, which run for every element (a filter's only for some).
        var results = elements.Select(element => lambdas.Select(lambda => Lambda(lambda.Lambda.Parameters, lambda.Lambda.Body, [element], !each)).ToList()).ToList();
        switch (name)
        {
            case "Select":
                // Each element's result, where the element was (unknown, when its position was).
                return new Value.Object([.. results.Zip(members).Select(pair =>
                    (pair.Second.Name == Unordered ? Unordered : null, pair.First.Count > 0 ? pair.First[^1] : Value.Unknown))]);
            case "ToDictionary":
                return new Value.Object([.. elements.Zip(results).Select(pair =>
                {
                    var (element, values) = pair;
                    var (key, value) = values.Count switch
                    {
                        0 => (element, element),
                        1 => (values[0], element),
                        _ => (values[0], values[1]),
                    };
                    return (KeyName(key), value);
                })]);
            case "ForEach":
                return Value.Unknown;
            // These keep each element where it was.
            case "ToList" or "ToArray" or "AsEnumerable":
                return receiver;
            default:
                // Filtered or reordered: the elements it may have, at positions that aren't known.
                if (members.All(member => member.Name is null || member.Name == Unordered))
                {
                    return new Value.Object([.. members.Select(member => ((string?)Unordered, member.Value))]);
                }

                return receiver;
        }
    }

    /// <summary>
    /// Runs a lambda with its parameters bound to <paramref name="arguments"/> (the rest unknown), as a closure over the
    /// locals where it is written: its value, or what its <c>return</c>s give. <paramref name="conditional"/> when it may not run.
    /// </summary>
    private Value Lambda(List<string> parameters, LambdaBody body, List<Value> arguments, bool conditional)
    {
        if (_frames.Count >= MaxDepth)
        {
            return Value.Unknown;
        }

        var add = conditional ? 1 : 0;
        _conditional += add;
        var frame = new Frame { Closure = true, Entry = _conditional, Compiled = _compiled };
        for (var index = 0; index < parameters.Count; index++)
        {
            frame.Locals[parameters[index]] = index < arguments.Count ? arguments[index] : Value.Unknown;
        }

        _frames.Add(frame);
        var line = _line;
        var result = body switch
        {
            LambdaBody.Expression expression => Eval(expression.Value),
            LambdaBody.Block block => Items(block.Items),
            _ => null,
        };
        _line = line;
        var popped = _frames[^1];
        _frames.RemoveAt(_frames.Count - 1);
        _conditional -= popped.Diverged;
        _conditional -= add;
        var returns = popped.Returns;
        if (result is not null)
        {
            returns.Add(result);
        }

        return Value.Merge(returns);
    }

    /// <summary>The name of a dictionary's entry for <paramref name="key"/>: a string's value, an enum member's <c>Type.Member</c>.</summary>
    private static string? KeyName(Value key) => key switch
    {
        Value.Enum member => $"{member.Type}.{member.Member}",
        Value.Str text => text.Text,
        _ => null,
    };

    /// <summary>A dictionary entry's key, from its name: an enum member's, else a string.</summary>
    private Value KeyValue(string key)
    {
        var dot = key.IndexOf('.', StringComparison.Ordinal);
        if (dot >= 0)
        {
            var (type, member) = (key[..dot], key[(dot + 1)..]);
            if (_enums.TryGetValue(type, out var declared) && declared.Members.Contains(member))
            {
                return new Value.Enum(type, member);
            }
        }

        return new Value.Str(key);
    }

    /// <summary>The entry of a collection <paramref name="key"/> names, else any of its elements.</summary>
    private static Value Entry(Value target, string? key)
    {
        switch (target)
        {
            case Value.Object @object:
                if (key is not null)
                {
                    foreach (var member in @object.Members)
                    {
                        if (member.Name == key)
                        {
                            return member.Value;
                        }
                    }
                }

                return Elements(@object);
            case Value.Either either:
                return Value.Merge(either.Options.Select(option => Entry(option, key)));
            default:
                return Value.Unknown;
        }
    }
}
