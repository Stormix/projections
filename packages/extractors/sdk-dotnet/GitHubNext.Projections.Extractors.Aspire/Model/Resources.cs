using System.Globalization;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>The resources <c>Add*</c> calls add, what their arguments say about them, and what the calls chained on them say.</summary>
internal sealed partial class Evaluator
{
    /// <summary>Joins the tests of nested conditional compilation branches in a resource's key, outermost first.</summary>
    private const string BranchTestSeparator = " / ";

    /// <summary>Not a position any argument has: only a named argument is the one.</summary>
    private const int OnlyNamed = int.MaxValue;

    /// <summary>
    /// A resource's key, which is its entity's ID and label. One added under an undecided conditional compilation branch
    /// is that branch's, keyed by the branch's own test (<c>db [UseSqlServer]</c>, <c>db [else]</c>; nested branches' tests
    /// outermost first, <c>db [UseAzure / else]</c>), whether or not another branch adds one of the same name. Two branches
    /// of different groups with the same test that add the same name are told apart by the later one's full condition
    /// (<c>db [else: !UseRedis]</c>).
    /// </summary>
    private string BranchKey(string name, string? condition)
    {
        if (condition is null || _tests.Count == 0)
        {
            return name;
        }

        var tests = string.Join(BranchTestSeparator, _tests.Select(test => test.Test));
        var key = $"{name} [{tests}]";
        return _app.Resources.TryGetValue(key, out var existing) && existing.Condition != condition ? $"{name} [{tests}: {condition}]" : key;
    }

    /// <summary>The resource an <c>Add*</c> call adds, as a child of <paramref name="parent"/> when it is called on one.</summary>
    private Value Add(string? parent, string method, List<string> generics, List<Arg> args, List<Value> values, int line)
    {
        if (Argument(args, "name", 0) is not { } at)
        {
            return Value.Unknown;
        }

        string name;
        if (values[at] is Value.Str text)
        {
            name = text.Text;
        }
        else if (values[at] is Value.Object @object && ConstructedName(@object.Members) is { } constructed)
        {
            // `AddResource(new GroupResource("tools"))`: a custom resource, named by its constructor's `name`.
            name = constructed;
        }
        else
        {
            Unresolved(line, $"{method}: the resource's name `{args[at].Text}` isn't a constant string");
            return Value.Unknown;
        }

        var conditional = _conditional > 0;
        var condition = _directives.Count > 0 ? string.Join(" && ", _directives) : null;
        var key = BranchKey(name, condition);
        if (_app.Resources.TryGetValue(key, out var existing))
        {
            existing.Conditional &= conditional;
        }
        else
        {
            var data = new JsonObject { ["method"] = method };
            if (args[at].Value is Expr.New { TypeName: { } type })
            {
                data["type"] = type;
            }

            // What the arguments mean, and what is redacted, follows the method's own classification: a kind a team
            // defines only names the resource's kind.
            Describe(data, Kinds.Named(method), method, generics, args, values, at);
            _app.Resources[key] = new Resource
            {
                Condition = condition,
                Kind = _app.Kinds.Kind(method),
                Data = data,
                Conditional = conditional,
                File = _file,
                Line = line,
            };
        }

        if (parent is not null)
        {
            AddEdge("parent", key, parent, method);
        }

        // Resources passed to it, such as a server's password parameter.
        for (var index = 0; index < Math.Min(args.Count, values.Count); index++)
        {
            if (index == at)
            {
                continue;
            }

            var label = args[index].Name ?? string.Create(CultureInfo.InvariantCulture, $"argument {index + 1}");
            Link("references", key, values[index], _ => $"{method}({label})");
        }

        return new Value.Resource(key);
    }

    /// <summary>What an <c>Add*</c> call's arguments say about the resource it adds.</summary>
    private void Describe(JsonObject data, string kind, string method, List<string> generics, List<Arg> args, List<Value> values, int nameAt)
    {
        string? Constant(string name, int position) => Argument(args, name, position) is { } at && values[at] is Value.Str text ? text.Text : null;

        if (kind == "project")
        {
            if (generics.Count > 0)
            {
                var type = generics[0];
                var unqualified = type.StartsWith("global::", StringComparison.Ordinal) ? type["global::".Length..] : type;
                var name = unqualified.StartsWith("Projects.", StringComparison.Ordinal) ? unqualified["Projects.".Length..] : unqualified;
                if (_app.Projects.TryGetValue(name, out var path))
                {
                    data["project"] = path;
                }
                else
                {
                    data["projectType"] = unqualified;
                }
            }
            else if ((Constant("projectPath", 1) ?? Constant("path", 1)) is { } path)
            {
                data["project"] = _app.ProjectFile(PathOf(path));
            }
        }
        else if (method == "AddContainer")
        {
            if (Constant("image", 1) is { } image)
            {
                data["image"] = Constant("tag", 2) is { } tag ? $"{image}:{tag}" : image;
            }
        }
        else if (method == "AddDockerfile")
        {
            if (Constant("contextPath", 1) is { } context)
            {
                data["build"] = PathOf(context);
            }

            if (Constant("dockerfilePath", 2) is { } dockerfile)
            {
                data["dockerfile"] = dockerfile;
            }
        }
        else if (method == "AddExecutable")
        {
            if (Constant("command", 1) is { } command)
            {
                data["command"] = command;
            }

            if (Constant("workingDirectory", 2) is { } directory)
            {
                data["workingDirectory"] = PathOf(directory);
            }
        }
        else if (kind == "parameter")
        {
            var secretAt = Argument(args, "secret", OnlyNamed);
            var secret = secretAt is { } named ? args[named] : args.Count == 2 && args[1].Name is null ? args[1] : null;
            if (secret is not null && IsTrue(secret.Value))
            {
                data["secret"] = true;
            }
        }
        else if (kind == "connection-string")
        {
            // A connection string's value, like a parameter's, is never read.
        }
        else
        {
            var arguments = new JsonArray();
            for (var index = 0; index < Math.Min(args.Count, values.Count); index++)
            {
                if (index != nameAt && values[index] is Value.Str text)
                {
                    arguments.Add(args[index].Name is { } argName ? $"{argName}: {text.Text}" : text.Text);
                }
            }

            if (arguments.Count > 0)
            {
                data["arguments"] = arguments;
            }
        }
    }
}
