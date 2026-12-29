using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractors.Aspire.Parsing;

namespace GitHubNext.Projections.Extractors.Aspire.Model;

/// <summary>The calls made on a resource: its configuration, endpoints and the calls the evaluator records.</summary>
internal sealed partial class Evaluator
{
    /// <summary>The name a custom resource's constructor is given: its <c>name</c> argument, else its only constant string.</summary>
    private static string? ConstructedName(List<(string? Name, Value Value)> members)
    {
        // A `name` argument is the name only when it is a constant string; otherwise the name is unresolved.
        foreach (var (member, value) in members)
        {
            if (member is "name" or "Name")
            {
                return value is Value.Str text ? text.Text : null;
            }
        }

        var strings = members.Select(member => member.Value).OfType<Value.Str>().Take(2).ToList();
        return strings.Count == 1 ? strings[0].Text : null;
    }

    private Value OnResource(string resource, string name, List<string> generics, List<Arg> args, List<Value> values, int line)
    {
        var same = new Value.Resource(resource);
        if (RelationshipOf(name) is { } kind)
        {
            var at = Argument(args, kind == "references" ? "source" : "dependency", 0) ?? Argument(args, "resource", 0);
            var connection = Argument(args, "connectionName", OnlyNamed) is { } connectionAt ? StringOf(values[connectionAt]) : null;
            string Via(string? endpoint)
            {
                if (endpoint is not null)
                {
                    return $"{name}(endpoint {endpoint})";
                }
                else if (connection is not null)
                {
                    return $"{name}(connectionName {connection})";
                }
                else
                {
                    return name;
                }
            }

            if (!(at is { } linked && Link(kind, resource, values[linked], Via)))
            {
                var written = at is { } index ? args[index].Text : "";
                Unresolved(line, $"{name}({written}): the argument isn't a resource this file declares");
            }

            return same;
        }

        switch (name)
        {
            case "WithEnvironment" when args.Count >= 2:
                {
                    // `name` and its value (a string, an endpoint, a parameter, a resource) in either order.
                    var nameAt = Argument(args, "name", 0);
                    int? valueAt = null;
                    for (var index = 0; index < args.Count; index++)
                    {
                        if (index != nameAt)
                        {
                            valueAt = index;
                            break;
                        }
                    }

                    var variable = nameAt is { } named ? StringOf(values[named]) ?? args[named].Text : "";
                    var linked = valueAt is { } value && Link("references", resource, values[value], _ => $"WithEnvironment({variable})");
                    if (!linked)
                    {
                        CallMade(resource, name);
                    }

                    return same;
                }

            case "WithExternalHttpEndpoints":
                Data(resource)["external"] = true;
                return same;
            case "WithHttpEndpoint" or "WithHttpsEndpoint" or "WithEndpoint":
                Endpoint(resource, name, args, values);
                return same;
            case "WithImage":
                if (Argument(args, "image", 0) is { } imageAt && StringOf(values[imageAt]) is { } image)
                {
                    var tag = Argument(args, "tag", 1) is { } tagAt ? StringOf(values[tagAt]) : null;
                    Data(resource)["image"] = tag is null ? image : $"{image}:{tag}";
                }

                return same;
            case "WithImageTag":
                if (Argument(args, "tag", 0) is { } tagOnlyAt && StringOf(values[tagOnlyAt]) is { } imageTag)
                {
                    var data = Data(resource);
                    if (data["image"] is JsonValue existing && existing.TryGetValue<string>(out var tagged))
                    {
                        data["image"] = $"{Untagged(tagged)}:{imageTag}";
                    }
                    else
                    {
                        data["imageTag"] = imageTag;
                    }
                }

                return same;
            case "WithImageRegistry":
                if (Argument(args, "registry", 0) is { } registryAt && StringOf(values[registryAt]) is { } registry)
                {
                    Data(resource)["registry"] = registry;
                }

                return same;
            case "WithReplicas":
                if (Argument(args, "replicas", 0) is { } replicasAt && Integer(args[replicasAt]) is { } replicas)
                {
                    Data(resource)["replicas"] = replicas;
                }

                return same;
            case "GetEndpoint":
                return new Value.Part(resource, Argument(args, "name", 0) is { } endpointAt ? StringOf(values[endpointAt]) : null);
            default:
                if (Kinds.Adds(name) && args.Count > 0)
                {
                    return Add(resource, name, generics, args, values, line);
                }
                else if (Kinds.Configures(name))
                {
                    CallMade(resource, name);
                    for (var index = 0; index < Math.Min(args.Count, values.Count); index++)
                    {
                        var label = args[index].Name is { } argName ? $"{name}({argName})" : name;
                        Link("references", resource, values[index], _ => label);
                    }

                    return same;
                }
                else
                {
                    return new Value.Part(resource, null);
                }
        }
    }

    private void Endpoint(string resource, string method, List<Arg> args, List<Value> values)
    {
        // `WithEndpoint("http", e => …)` changes an endpoint another call declared.
        if (args.Any(arg => arg.Value is Expr.Lambda))
        {
            CallMade(resource, method);
            return;
        }

        var scheme = method switch
        {
            "WithHttpEndpoint" => "http",
            "WithHttpsEndpoint" => "https",
            _ => Argument(args, "scheme", 2) is { } schemeAt ? StringOf(values[schemeAt]) : null,
        };
        var nameAt = method == "WithEndpoint" ? 3 : 2;
        var name = (Argument(args, "name", nameAt) is { } at ? StringOf(values[at]) : null) ?? scheme;
        if (name is null)
        {
            CallMade(resource, method);
            return;
        }

        var endpoint = new JsonObject();
        if (scheme is not null)
        {
            endpoint["scheme"] = scheme;
        }

        foreach (var (key, position) in new[] { ("port", 0), ("targetPort", 1) })
        {
            if (Argument(args, key, position) is { } portAt && Integer(args[portAt]) is { } port)
            {
                endpoint[key] = port;
            }
        }

        var externalAt = method == "WithEndpoint" ? 6 : OnlyNamed;
        if (Argument(args, "isExternal", externalAt) is { } isExternal && IsTrue(args[isExternal].Value))
        {
            endpoint["external"] = true;
        }

        if (_app.Resources.TryGetValue(resource, out var declared))
        {
            declared.Endpoints[name] = endpoint;
        }
    }

    private JsonObject Data(string resource) => _app.Resources[resource].Data;

    private void CallMade(string resource, string method)
    {
        if (_app.Resources.TryGetValue(resource, out var declared) && !declared.Calls.Contains(method))
        {
            declared.Calls.Add(method);
        }
    }

    /// <summary>An image reference without its tag: a <c>:</c> after the last <c>/</c>, so a registry's port (<c>localhost:5000/api</c>) stays.</summary>
    private static string Untagged(string image)
    {
        var name = image.LastIndexOf('/') + 1;
        var colon = image[name..].LastIndexOf(':');
        return colon < 0 ? image : image[..(name + colon)];
    }
}
