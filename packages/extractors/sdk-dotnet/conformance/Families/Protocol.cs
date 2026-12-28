using System.Globalization;
using System.Numerics;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractor.Conformance;

/// <summary>
/// A protocol case: the case's request (or its text) read, then its accessors answered, its checks, warnings and
/// failure or extraction run, as an extractor written in C# would.
/// </summary>
internal static class ProtocolFamily
{
    internal static JsonNode? Answer(JsonObject testCase)
    {
        var text = testCase["stdinText"]?.GetValue<string>() ?? testCase["stdin"]?.ToJsonString() ?? "null";
        var request = Request.Read(text);
        if (testCase["accessors"] is JsonArray accessors)
        {
            var values = new JsonObject();
            foreach (var name in accessors.Select(accessor => accessor!.GetValue<string>()))
            {
                values[name] = Accessor(request, name);
            }

            return values;
        }

        var checkedAnchors = new JsonArray();
        foreach (var check in testCase["checks"]?.AsArray() ?? [])
        {
            var (name, argument) = (check![0]!.GetValue<string>(), check[1]!.GetValue<string>());
            checkedAnchors.Add(name switch
            {
                "subjectExists" => request.SubjectExists(argument),
                "subjectMatches" => request.SubjectMatches(argument),
                _ => throw new InvalidOperationException($"no check {name}"),
            });
        }

        foreach (var warning in testCase["warnings"]?.AsArray() ?? [])
        {
            request.Warn(Diagnostic(warning));
        }

        if (testCase["fail"] is JsonArray fail)
        {
            var first = fail.Count > 1 ? Diagnostic(fail[1]) : null;
            return request.FailureReport(Extractor.Fail(fail[0]!.GetValue<string>(), first));
        }

        if (testCase["result"] is not JsonObject result)
        {
            return checkedAnchors;
        }

        var extraction = request.Finish(Native(request, FromCase(result)));
        using var output = new MemoryStream();
        request.Write(extraction, output);
        return JsonNode.Parse(output.ToArray());
    }

    /// <summary>
    /// <paramref name="extraction"/> with each <c>{"native": [type, text]}</c> in its data the number a C# extractor
    /// holds (a <c>long</c>, a <c>ulong</c>, a <c>double</c>, an integer of any size as a <c>BigInteger</c>, or
    /// <c>json</c>, as <c>JsonNode.Parse</c> reads a document), each
    /// <c>{"record": fields}</c> those fields' CLR values as the SDK serializes a record (<see cref="DomainData.Of"/>), each
    /// <c>{"replayed": [path, model]}</c> the value the generation store holds for that path and a basis of that model
    /// alone, and each <c>{"input": name}</c> that input as <see cref="Request.Inputs"/> reads it.
    /// </summary>
    private static Extraction Native(Request request, Extraction extraction)
    {
        var store = Generations.Read(request);
        JsonNode? Walk(JsonNode? value) => value switch
        {
            JsonArray items => new JsonArray([.. items.Select(Walk)]),
            JsonObject { Count: 1 } marker when marker["native"] is JsonArray given => Number(given[0]!.GetValue<string>(), given[1]!.GetValue<string>()),
            JsonObject { Count: 1 } marker when marker["record"] is JsonObject fields => DomainData.Of(
                fields.ToDictionary(field => field.Key, field => Walk(field.Value) switch
                {
                    JsonValue value => value.GetValue<object>(),
                    var other => (object?)other,
                })),
            JsonObject { Count: 1 } marker when marker["replayed"] is JsonArray given => store.Get(
                given[0]!.GetValue<string>(),
                Basis.Of(new Dictionary<string, string> { ["model"] = given[1]!.GetValue<string>() })),
            JsonObject { Count: 1 } marker when marker["input"] is JsonValue name => request.Inputs[name.GetValue<string>()]?.DeepClone(),
            JsonObject fields => new JsonObject(fields.Select(field => KeyValuePair.Create(field.Key, Walk(field.Value)))),
            _ => value?.DeepClone(),
        };
        JsonObject? Data(JsonObject? data) => data is null ? null : (JsonObject?)Walk(data);
        // Malformed items are left for Finish to report.
        foreach (var entity in extraction.Entities?.OfType<Entity>() ?? [])
        {
            entity.Data = Data(entity.Data);
        }

        foreach (var relationship in extraction.Relationships?.OfType<Relationship>() ?? [])
        {
            relationship.Data = Data(relationship.Data);
        }

        extraction.Metadata = Data(extraction.Metadata);
        return extraction;
    }

    private static JsonNode? Number(string type, string text) => type switch
    {
        "json" => JsonNode.Parse(text),
        "int64" => JsonValue.Create(long.Parse(text, CultureInfo.InvariantCulture)),
        "uint64" => JsonValue.Create(ulong.Parse(text, CultureInfo.InvariantCulture)),
        "double" => JsonValue.Create(double.Parse(text, CultureInfo.InvariantCulture)),
        "integer" => JsonValue.Create(BigInteger.Parse(text, CultureInfo.InvariantCulture)),
        _ => throw new InvalidOperationException($"no native type {type}"),
    };

    /// <summary>A case's warning or first error: a message, or a diagnostic's fields.</summary>
    internal static Diagnostic Diagnostic(JsonNode? given) => given switch
    {
        JsonValue message => message.GetValue<string>(),
        _ => given.Deserialize<Diagnostic>() ?? throw new InvalidOperationException("a diagnostic is null"),
    };

    /// <summary>A case's accessor, by its TypeScript name.</summary>
    private static JsonNode? Accessor(Request request, string name) => name switch
    {
        "project" => request.Project,
        "repositoryRoot" => request.RepositoryRoot,
        "root" => request.Root,
        "checkout" => request.Checkout,
        "cacheDirectory" => request.CacheDirectory,
        "id" => request.Id,
        "definition" => request.Definition.DeepClone(),
        "inputs" => request.Inputs.DeepClone(),
        "trusted" => request.Trusted,
        _ => throw new InvalidOperationException($"no accessor {name}"),
    };

    /// <summary>
    /// The extraction a case's result describes, its items keyed by ID listed with those IDs, as an extractor written in
    /// C# would build it.
    /// </summary>
    private static Extraction FromCase(JsonObject result)
    {
        var fields = (JsonObject)result.DeepClone();
        fields["protocolVersion"] ??= Contract.ProtocolVersion;
        fields["schema"] ??= Contract.DefaultSchema;
        foreach (var name in new[] { "entities", "relationships" })
        {
            if (fields[name] is JsonObject keyed)
            {
                var listed = new JsonArray();
                foreach (var (id, item) in keyed.ToList())
                {
                    var each = (JsonObject)item!.DeepClone();
                    each["id"] = id;
                    listed.Add(each);
                }

                fields[name] = listed;
            }
            else if (!fields.ContainsKey(name))
            {
                fields[name] = new JsonArray();
            }
        }

        return fields.Deserialize<Extraction>() ?? throw new InvalidOperationException("the result is null");
    }
}
