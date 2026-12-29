using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>The extraction: each AppHost a boundary around the resources it declares, joined by the references, waits and parent links between them.</summary>
internal static class Drawing
{
    /// <summary>The limits of reading an AppHost's source rather than running it.</summary>
    internal static readonly string[] Limitations =
    [
        "The app model is read from the AppHost's C# source without building or running it: resources whose names are computed at run time, resources a helper in a package or another project adds, and calls on values the source doesn't trace to a resource are listed in metadata.unresolved rather than guessed.",
        "Helper methods (extension methods, including C# 14 extension blocks', and local functions) are followed when the AppHost's project declares them; calls into packages or other projects are read as the integration methods they name.",
        "Enum members, extension properties, switch expressions on constants and LINQ's Select, ToDictionary and ForEach over known collections are evaluated; any other lambda is read once, conditionally, with its parameters unknown.",
        "Conditions and loops aren't evaluated: what they add is included and marked conditional, a value a condition chooses (a variable assigned in a branch, a conditional expression, a helper's returns) is each alternative, conditionally, and a loop's resources are only found when their names are constant.",
        "#if, #elif and #else are evaluated against the symbols the project defines (DefineConstants) and the file's #define and #undef. Any other symbol (DEBUG, a template's options) is unknown: each branch it decides is conditional, with its full condition in data.condition, and each resource it adds is that branch's, named with its own test (db [UseSqlServer], db [else]).",
        "Kinds come from the Add method's name: an integration Projections doesn't know is a resource, with its method in data.method. Default images, ports and companion containers that integrations add (WithPgAdmin, WithRedisInsight) aren't modeled; their calls are listed in data.calls.",
        "Parameter and connection-string values are never read, only whether a parameter is secret.",
    ];

    public static Extraction Draw(IReadOnlyList<AppHost> apps)
    {
        var graph = new Graph(AspireAppModel.Reserved);
        var unresolved = new JsonArray();
        foreach (var app in apps)
        {
            var host = AspireAppModel.AppHostId(app);
            var data = new JsonObject
            {
                ["directory"] = app.Directory,
                ["files"] = new JsonArray([.. app.Files.Select(file => JsonValue.Create(file))]),
            };
            if (app.Project is { } project)
            {
                data["project"] = project;
            }

            graph.Add(new Entity
            {
                Id = host,
                Kind = AspireAppModel.AppHostKind,
                Label = app.Label,
                Data = data,
                Evidence = [.. app.Files.Select(file => new Evidence { Kind = "file", Source = file })],
                Confidence = Confidence.Authoritative,
            });
            // A resource is named by its key: its name, with its conditional compilation branch's own test when one adds
            // it (`db [UseSqlServer]`).
            foreach (var (key, resource) in app.Resources)
            {
                var id = AspireAppModel.ResourceId(app, key);
                var resourceData = resource.Data.DeepClone().AsObject();
                if (resource.Endpoints.Count > 0)
                {
                    var endpoints = new JsonObject();
                    foreach (var (name, endpoint) in resource.Endpoints)
                    {
                        endpoints[name] = endpoint.DeepClone();
                    }

                    resourceData["endpoints"] = endpoints;
                }

                if (resource.Calls.Count > 0)
                {
                    resourceData["calls"] = new JsonArray([.. resource.Calls.Select(call => JsonValue.Create(call))]);
                }

                if (resource.Conditional)
                {
                    resourceData["conditional"] = true;
                }

                if (resource.Condition is { } condition)
                {
                    resourceData["condition"] = condition;
                }

                graph.Add(new Entity
                {
                    Id = id,
                    Kind = resource.Kind,
                    Label = key,
                    Data = resourceData,
                    Evidence = [new Evidence { Kind = "file", Source = resource.File, Location = new Location { Line = resource.Line } }],
                    Confidence = Confidence.Authoritative,
                });
                graph.Connect(Relationship("contains", host, id, null));
            }

            foreach (var ((kind, from, to), edge) in app.Edges)
            {
                // A call naming a resource that a condition left undeclared, or that is declared by name only elsewhere.
                if (!app.Resources.ContainsKey(from) || !app.Resources.ContainsKey(to))
                {
                    continue;
                }

                var edgeData = new JsonObject { ["via"] = new JsonArray([.. edge.Via.Select(via => JsonValue.Create(via))]) };
                if (edge.Conditional)
                {
                    edgeData["conditional"] = true;
                }

                graph.Connect(Relationship(kind, AspireAppModel.ResourceId(app, from), AspireAppModel.ResourceId(app, to), edgeData));
            }

            var found = app.Unresolved.Distinct().ToList();
            found.Sort(Unresolved.Compare);
            foreach (var item in found)
            {
                unresolved.Add($"{item.File}:{item.Line.ToString(System.Globalization.CultureInfo.InvariantCulture)}: {item.Message}");
            }
        }

        var extraction = graph.ToExtraction(AspireAppModel.Schema);
        extraction.Metadata = new JsonObject
        {
            ["source"] = "Aspire AppHost C# source, read statically by Projections",
            ["appHosts"] = apps.Count,
            ["unresolved"] = unresolved,
            ["limitations"] = new JsonArray([.. Limitations.Select(limitation => JsonValue.Create(limitation))]),
        };
        extraction.Vocabularies = [AspireAppModel.Vocabulary];
        return extraction;
    }

    /// <summary>A relationship of <paramref name="kind"/>, its ID its kind and ends percent-encoded (<see cref="AspireAppModel.RelationshipId"/>).</summary>
    private static Relationship Relationship(string kind, string from, string to, JsonObject? data) => new()
    {
        Id = AspireAppModel.RelationshipId(kind, from, to),
        Kind = kind,
        From = from,
        To = to,
        Data = data,
        Confidence = Confidence.Authoritative,
    };
}
