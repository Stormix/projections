using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>
/// What an AppHost computes from catalogs its project declares, statically: an enum's members, the extension properties
/// over them (<c>service.Name</c>, often a <c>switch</c> over the members) and the tuples they return.
/// </summary>
internal sealed partial class Evaluator
{
    /// <summary><c>Service.Api</c>, when <c>Service</c> is an enum the AppHost's project declares with an <c>Api</c> member.</summary>
    private Value.Enum? EnumMember(Expr target, string name)
    {
        if (ConstantFields.Dotted(target) is not { } path)
        {
            return null;
        }

        // A variable, even one whose value is unknown, hides a type of its name.
        var root = path.Split('.')[0];
        if (!path.StartsWith("global::", StringComparison.Ordinal) && Find(root) is not null)
        {
            return null;
        }

        var type = path[(path.LastIndexOf('.') + 1)..];
        while (type.StartsWith("global::", StringComparison.Ordinal))
        {
            type = type["global::".Length..];
        }

        return _enums.TryGetValue(type, out var declared) && declared.Members.Contains(name) ? new Value.Enum(type, name) : null;
    }

    /// <summary><c>Enum.GetValues&lt;T&gt;()</c>: each member of <c>T</c>.</summary>
    private Value.Object? EnumValues(Expr target, string name, List<string> generics)
    {
        var named = ConstantFields.Dotted(target) is { } path && (path == "Enum" || path.EndsWith(".Enum", StringComparison.Ordinal));
        if (!named || name != "GetValues" || generics.Count == 0)
        {
            return null;
        }

        var type = generics[0][(generics[0].LastIndexOf('.') + 1)..];
        // An enum whose members have explicit values lists them by value, which isn't read.
        if (!_enums.TryGetValue(type, out var declared) || !declared.Ordered || declared.Members.Count == 0)
        {
            return null;
        }

        return new Value.Object([.. declared.Members.Select(member => ((string?)null, (Value)new Value.Enum(type, member)))]);
    }

    /// <summary>
    /// An extension property the AppHost's project declares on what <paramref name="receiver"/> is (<c>service.Name</c> on
    /// an enum member, or on a resource builder), read with its receiver bound.
    /// </summary>
    private Value? Property(Value receiver, string name)
    {
        if (receiver is Value.Either either)
        {
            var values = new List<Value>();
            foreach (var option in either.Options)
            {
                if (Property(option, name) is not { } value)
                {
                    return null;
                }

                values.Add(value);
            }

            return Value.Merge(values);
        }

        int? found = null;
        for (var index = 0; index < _methods.Count; index++)
        {
            var method = _methods[index];
            if (method.Property
                && method.Name == name
                && method.Parameters.Count > 0
                && method.Parameters[0].Receiver
                && Receives(method.Parameters[0].TypeText, receiver))
            {
                // Several that may be its (on resource builders of different types): which isn't known.
                if (found is not null)
                {
                    return null;
                }

                found = index;
            }
        }

        return found is { } at ? Inline(at, receiver, [], [], [], _line) : null;
    }

    /// <summary>
    /// <c>subject switch { … }</c>: the value of the arm the subject's constant matches, else (a subject or a pattern that
    /// isn't constant) any arm's, conditionally.
    /// </summary>
    private Value Switch(Expr subject, List<Arm> arms)
    {
        var value = Eval(subject);
        var options = value is Value.Either either ? [.. either.Options] : new List<Value> { value };
        var chosen = new List<Arm>();
        foreach (var option in options)
        {
            if (option is not (Value.Enum or Value.Str))
            {
                return EveryArm(arms);
            }

            Arm? found = null;
            foreach (var arm in arms)
            {
                if (arm.Undecided)
                {
                    return EveryArm(arms);
                }

                bool matched;
                if (arm.Pattern is not { } pattern)
                {
                    matched = true;
                }
                else
                {
                    var constant = Eval(pattern);
                    if (constant.Equals(Value.Unknown))
                    {
                        return EveryArm(arms);
                    }

                    matched = constant.Equals(option);
                }

                if (matched)
                {
                    found = arm;
                    break;
                }
            }

            // No arm matches: C# throws, and nothing is added.
            if (found is not null)
            {
                chosen.Add(found);
            }
        }

        var alternatives = chosen.Count > 1 ? 1 : 0;
        _conditional += alternatives;
        var values = chosen.Select(arm => Eval(arm.Value)).ToList();
        _conditional -= alternatives;
        return Value.Merge(values);
    }

    private Value EveryArm(List<Arm> arms)
    {
        _conditional++;
        // A guard is read for what it calls.
        foreach (var arm in arms.Where(arm => arm.Undecided))
        {
            if (arm.Pattern is { } pattern)
            {
                Eval(pattern);
            }
        }

        var values = arms.Select(arm => Eval(arm.Value)).ToList();
        _conditional--;
        return Value.Merge(values);
    }

    /// <summary>
    /// Whether a receiver parameter of type <paramref name="typeText"/> takes <paramref name="value"/>: an enum member of
    /// that enum, or a resource (or a part of one) for a resource builder.
    /// </summary>
    private static bool Receives(string typeText, Value value)
    {
        var trimmed = typeText.TrimEnd('?');
        var simple = trimmed[(trimmed.LastIndexOf('.') + 1)..];
        return value switch
        {
            Value.Enum member => simple == member.Type,
            Value.Resource or Value.Part => typeText.Contains("IResourceBuilder", StringComparison.Ordinal),
            _ => false,
        };
    }

    /// <summary>A tuple's elements named as the tuple type a property returns names them (<c>(string Name, bool SendsMail)</c>).</summary>
    private static Value Named(Value value, List<string> names) => value switch
    {
        Value.Object @object when @object.Members.All(member => member.Name is null) && @object.Members.Count == names.Count =>
            new Value.Object([.. names.Zip(@object.Members).Select(pair => ((string?)pair.First, pair.Second.Value))]),
        Value.Either either => new Value.Either([.. either.Options.Select(option => Named(option, names))]),
        _ => value,
    };
}
