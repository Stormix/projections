using System.Globalization;
using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>Expressions: values, calls, and the helper methods a call runs.</summary>
internal sealed partial class Evaluator
{
    private Value Eval(Expr expr)
    {
        switch (expr)
        {
            case Expr.Str { Value: { } text }:
                return new Value.Str(text);
            case Expr.Str:
                return Value.Unknown;
            case Expr.Other other:
                Unread(other.Text);
                return Value.Unknown;
            // A lambda that isn't an argument may run later, or not: what it adds is conditional.
            case Expr.Lambda lambda:
                Lambda(lambda.Parameters, lambda.Body, [], true);
                return Value.Unknown;
            case Expr.Switch switched:
                return Switch(switched.Subject, switched.Arms);
            case Expr.Tested tested:
                Eval(tested.Test);
                return Eval(tested.Value);
            case Expr.Index index:
                return Index(index.Target, index.Key);
            case Expr.Ident name:
                if (Find(name.Text) is { } found)
                {
                    return found;
                }

                // The literal: `null` can't name a variable, and `@null`, which can, is found above without its `@`.
                return name.Text == NullLiteral ? Value.Null : Constant(expr);
            case Expr.Member member:
                var target = Eval(member.Target);
                if (target.Equals(Value.Unknown))
                {
                    return EnumMember(member.Target, member.Name) ?? Constant(expr);
                }

                return Property(target, member.Name) ?? MemberOf(target, member.Name);
            case Expr.Concat concat:
                var values = concat.Parts.Select(Eval).ToList();
                var joined = new System.Text.StringBuilder();
                foreach (var value in values)
                {
                    if (value is not Value.Str text)
                    {
                        return Value.Unknown;
                    }

                    joined.Append(text.Text);
                }

                return new Value.Str(joined.ToString());
            case Expr.Either either:
                _conditional++;
                var options = either.Options.Select(Eval).ToList();
                _conditional--;
                return Value.Merge(options);
            case Expr.Call call:
                return Call(call.Target, call.Name, call.Generics, call.Args, call.Line);
            case Expr.New made:
                var arguments = Values(made.Args);
                var properties = made.TypeName is { } typeName && _records.TryGetValue(typeName, out var record) ? record : [];
                var members = made.Args.Zip(arguments)
                    .Select((pair, index) => (pair.First.Name ?? (index < properties.Count ? properties[index] : null), pair.Second))
                    .ToList();
                foreach (var (memberName, memberExpr) in made.Members)
                {
                    var value = Eval(memberExpr);
                    members.Add((memberName, value));
                }

                return new Value.Object(members);
            default:
                return Value.Unknown;
        }
    }

    /// <summary>
    /// A call: its receiver, then the call itself under the conditional compilation branches enclosing its line, so
    /// <c>.WithReference(cache)</c> between <c>#if</c> and <c>#endif</c> in a chain is conditional, and what it is called
    /// on isn't.
    /// </summary>
    private Value Call(Expr? target, string name, List<string> generics, List<Arg> args, int line)
    {
        var bound = Types(generics);
        // `this.Method()` calls the same instance's method, as `Method()` does.
        if (target is Expr.Ident { Text: "this" })
        {
            target = null;
        }

        if (target is null)
        {
            var entered = Enter(line);
            var values = Values(args);
            var value = Helper(name, false, args) is { } method ? Inline(method, null, args, values, bound, line) : Value.Unknown;
            Leave(entered);
            return value;
        }

        if (name == "CreateBuilder" && DistributedApplication(target))
        {
            Values(args);
            return Value.Builder;
        }

        if (EnumValues(target, name, bound) is { } members)
        {
            return members;
        }

        var receiver = Eval(target);
        var inside = Enter(line);
        if (CollectionCall(receiver, name, args) is { } collected)
        {
            Leave(inside);
            return collected;
        }

        var arguments = Values(args);
        var result = Dispatch(receiver, new CallSite(target, name, bound, args, line), arguments);
        Leave(inside);
        return result;
    }

    /// <summary>A call as written: what it is called on, its name, generic arguments, arguments and line.</summary>
    private sealed record CallSite(Expr Target, string Name, List<string> Generics, List<Arg> Args, int Line);

    /// <summary>
    /// A call on <paramref name="receiver"/>: a helper the file declares, an integration method, or each of the resources a
    /// condition chooses between. A call on <c>null</c> is made on nothing, so it adds, relates and leaves unresolved
    /// nothing, and a receiver that may be <c>null</c> is called on its other alternatives only: what <c>?.</c> does, and
    /// <c>.</c> reads the same way.
    /// </summary>
    private Value Dispatch(Value receiver, CallSite call, List<Value> values)
    {
        var (target, name, generics, args, line) = (call.Target, call.Name, call.Generics, call.Args, call.Line);
        if ((receiver.Equals(Value.Builder) || receiver is Value.Resource) && Helper(name, true, args) is { } method)
        {
            return Inline(method, receiver, args, [.. values], generics, line);
        }

        if (receiver.Equals(Value.Builder))
        {
            if (Kinds.Adds(name) && args.Count > 0)
            {
                return Add(null, name, generics, args, values, line);
            }

            // Not an integration's `Add*` method, nor a helper this project declares: one a package or another
            // project declares, whatever it adds unseen.
            if (!Kinds.Adds(name) && name != "Build")
            {
                Unresolved(line, $"{name}: not a helper the AppHost's project declares, so what it adds isn't drawn");
            }

            return Value.Unknown;
        }

        switch (receiver)
        {
            case Value.Resource resource:
                return OnResource(resource.Key, name, generics, args, values, line);
            case Value.Either either:
                _conditional++;
                var results = either.Options.Select(option => Dispatch(option, call, values)).ToList();
                _conditional--;
                return Value.Merge(results);
            case Value.Str or Value.Object or Value.Enum:
                return Value.Unknown;
            default:
                if (receiver.Equals(Value.Null))
                {
                    return Value.Null;
                }

                // A part of a resource, or a value that isn't known.
                if (RelationshipOf(name) is not null)
                {
                    var written = target is Expr.Ident variable ? $"`{variable.Text}`" : "its receiver";
                    Unresolved(line, $"{name}: {written} isn't a resource this file declares");
                }

                return Value.Unknown;
        }
    }

    /// <summary>
    /// The <c>const</c> field a name not bound here names (<c>WebApi</c>, <c>Services.WebApi</c>): one the file's classes
    /// declare or import with <c>using static</c>, or one any class of the AppHost's or its referenced projects' source declares.
    /// </summary>
    private Value Constant(Expr expr)
    {
        var constants = _app.Constants;
        string? found;
        if (expr is Expr.Ident name)
        {
            found = constants.Simple(name.Text, _file, _imports.TryGetValue(_file, out var imports) ? imports : []);
        }
        else
        {
            // A variable, even one whose value is unknown, hides a type of its name.
            var path = ConstantFields.Dotted(expr);
            found = path is not null && (path.StartsWith("global::", StringComparison.Ordinal) || Find(path.Split('.')[0]) is null)
                ? constants.Qualified(path)
                : null;
        }

        return found is null ? Value.Unknown : new Value.Str(found);
    }

    /// <summary>
    /// The values of a call's arguments. A lambda among them is run once, conditionally, with its parameters unknown: the
    /// call may run it, later or never, and what it adds is still drawn.
    /// </summary>
    private List<Value> Values(List<Arg> args) => [.. args.Select(arg => Eval(arg.Value))];

    /// <summary>
    /// The helper a call to <paramref name="name"/> runs: an extension method when the call has a receiver. One the file
    /// being read declares, else one another file of the AppHost's project does.
    /// </summary>
    private int? Helper(string name, bool extension, List<Arg> args)
    {
        bool Matches(Method method)
        {
            var receiver = method.Parameters.Count > 0 && method.Parameters[0].Receiver;
            var rest = method.Parameters.Where(parameter => !parameter.Receiver).ToList();
            var required = rest.Count(parameter => parameter.Default is null);
            return !method.Property && method.Name == name && receiver == extension && args.Count <= rest.Count && args.Count >= required;
        }

        int? Found(bool own)
        {
            for (var index = 0; index < _methods.Count; index++)
            {
                var method = _methods[index];
                if ((method.File == _file) == own && Matches(method) && (own || !method.Local))
                {
                    return index;
                }
            }

            return null;
        }

        return Found(true) ?? Found(false);
    }

    private Value Inline(int index, Value? receiver, List<Arg> args, List<Value> values, List<string> generics, int line)
    {
        var method = _methods[index];
        if (_frames.Count >= MaxDepth)
        {
            Unresolved(line, string.Create(CultureInfo.InvariantCulture, $"{method.Name}: helper calls nest more than {MaxDepth} deep"));
            return Value.Unknown;
        }

        var frame = new Frame { Closure = method.Local, Entry = _conditional, Compiled = _compiled };
        foreach (var (parameter, argument) in method.Generics.Zip(generics))
        {
            frame.Types[parameter] = argument;
        }

        var parameters = method.Parameters;
        var skip = 0;
        if (receiver is not null && parameters.Count > 0)
        {
            frame.Locals[parameters[0].Name] = receiver;
            skip = 1;
        }

        var rest = parameters.Skip(skip).ToList();
        // A helper in another file reads its defaults and body there: its constants, not the caller's variables.
        var caller = _file;
        _file = method.File;
        // An unnamed argument is its position's parameter, as C# binds it: named ones before it are in position.
        foreach (var ((arg, value), position) in args.Zip(values).Select((pair, position) => (pair, position)))
        {
            var parameter = arg.Name is { } named ? rest.Find(p => p.Name == named) : position < rest.Count ? rest[position] : null;
            if (parameter is not null)
            {
                frame.Locals[parameter.Name] = value;
            }
        }

        foreach (var parameter in rest)
        {
            if (!frame.Locals.ContainsKey(parameter.Name))
            {
                frame.Locals[parameter.Name] = parameter.Default is { } defaultValue ? Eval(defaultValue) : Value.Unknown;
            }
        }

        _frames.Add(frame);
        var savedLine = _line;
        var result = method.Body switch
        {
            MethodBody.Block block => Items(block.Items),
            MethodBody.Expression expression => Eval(expression.Value),
            _ => null,
        };
        _line = savedLine;
        _file = caller;
        var popped = _frames[^1];
        _frames.RemoveAt(_frames.Count - 1);
        _conditional -= popped.Diverged;
        var returns = popped.Returns;
        if (result is not null)
        {
            returns.Add(result);
        }

        if (returns.Count > 0)
        {
            return method.Tuple.Count > 0 ? Named(Value.Merge(returns), method.Tuple) : Value.Merge(returns);
        }
        else if (method.ReturnsVoid)
        {
            return Value.Unknown;
        }
        else
        {
            return receiver ?? Value.Unknown;
        }
    }

    /// <summary>Whether <paramref name="expr"/> names <c>DistributedApplication</c>, qualified (<c>Aspire.Hosting.DistributedApplication</c>) or not.</summary>
    private static bool DistributedApplication(Expr expr)
    {
        var name = expr switch
        {
            Expr.Ident named => named.Text,
            Expr.Member member => member.Name,
            _ => null,
        };
        if (name is null)
        {
            return false;
        }

        while (name.StartsWith("global::", StringComparison.Ordinal))
        {
            name = name["global::".Length..];
        }

        return name == "DistributedApplication";
    }
}
