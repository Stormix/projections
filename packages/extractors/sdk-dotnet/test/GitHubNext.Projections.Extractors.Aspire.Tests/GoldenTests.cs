using System.Globalization;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Aspire;

[assembly: CollectionBehavior(CollectionBehavior.CollectionPerAssembly)]

namespace GitHubNext.Projections.Extractors.Tests.Aspire;

/// <summary>
/// Every output the <c>aspire-app-model</c> built-in's crate pins for its fixtures (its <c>tests/output.rs</c>), drawn by
/// the library and written as the runner receives it, byte for byte: the extraction, the failure, and what it logs.
/// The tests run one at a time, as they read what the library writes to stderr.
/// </summary>
public class GoldenTests
{
    private static readonly string Fixtures = Path.Combine(AppContext.BaseDirectory, "fixtures");

    public static TheoryData<string, string, string> Cases()
    {
        var cases = new TheoryData<string, string, string>();
        foreach (var revision in new[]
        {
            "branches/before", "branches/after", "catalogs/before", "catalogs/after", "file-based", "frontend/before",
            "frontend/after", "layered", "null-conditional", "resource-helpers", "shared-names", "shop/before", "shop/after",
            "templated/before", "templated/after",
        })
        {
            cases.Add(revision.Replace('/', '-'), revision, "{}");
        }

        cases.Add("layered-tests", "layered", """{"includeTests": true}""");
        cases.Add("shared-names-tests", "shared-names", """{"includeTests": true}""");
        cases.Add("shop-include", "shop/after", """{"include": ["src/**"]}""");
        cases.Add("shop-exclude", "shop/after", """{"exclude": ["**/Shop.AppHost/**"]}""");
        cases.Add("shop-null-inputs", "shop/after", """{"include": null, "exclude": null, "includeTests": null}""");
        cases.Add("absent", "branches", """{"include": ["nothing/**"]}""");
        cases.Add("invalid-include-tests", "shop/after", """{"includeTests": "yes"}""");
        cases.Add("invalid-include", "shop/after", """{"include": "src/**"}""");
        cases.Add("invalid-exclude", "shop/after", """{"exclude": [1]}""");
        return cases;
    }

    [Theory]
    [MemberData(nameof(Cases))]
    public void EachFixtureAndInputDrawsItsPinnedOutput(string name, string revision, string inputs)
    {
        var goldens = Path.Combine(Fixtures, "goldens");
        var request = Request(Path.Combine(Fixtures, revision), JsonNode.Parse(inputs)!.AsObject());
        var log = new StringWriter();
        var stderr = Console.Error;
        Console.SetError(log);
        try
        {
            var extraction = request.Finish(AspireAppModel.Extract(request));
            using var written = new MemoryStream();
            request.Write(extraction, written);
            Assert.Equal(File.ReadAllText(Path.Combine(goldens, $"{name}.json")), Pretty(JsonNode.Parse(written.ToArray())!) + "\n");
        }
        catch (ExtractorFailedException failure)
        {
            Assert.Equal(File.ReadAllText(Path.Combine(goldens, $"{name}.txt")), $"{failure.Summary}. First: {failure.First!.Message}\n");
            return;
        }
        finally
        {
            Console.SetError(stderr);
        }

        // The log's lines end as the platform ends them (`\r\n` on Windows); the runner reads each line alike.
        var diagnostics = Path.Combine(goldens, $"{name}.diagnostics.txt");
        Assert.Equal(File.Exists(diagnostics) ? File.ReadAllText(diagnostics) : "", log.ToString().ReplaceLineEndings("\n"));
    }

    /// <summary>A request for the revision in <paramref name="root"/>, as a materialized copy, with <paramref name="inputs"/>.</summary>
    internal static Request Request(string root, JsonObject inputs)
    {
        var request = new JsonObject
        {
            ["protocolVersion"] = 0,
            ["projection"] = new JsonObject
            {
                ["id"] = "app-model",
                ["definition"] = new JsonObject { ["id"] = "app-model", ["extractor"] = "aspire-app-model", ["inputs"] = inputs },
            },
            ["repository"] = new JsonObject
            {
                ["mode"] = "materialized",
                ["root"] = Path.GetFullPath(root),
                ["revision"] = new JsonObject { ["kind"] = "commit", ["ref"] = "HEAD", ["commit"] = new string('0', 40), ["dirty"] = false },
            },
            ["capabilities"] = new JsonObject { ["trusted"] = false, ["network"] = false },
        };
        return GitHubNext.Projections.Extractor.Request.Read(request.ToJsonString());
    }

    /// <summary><paramref name="node"/> as the Rust SDK's tests write it: keys in byte order, two spaces of indentation.</summary>
    private static string Pretty(JsonNode node)
    {
        var text = new StringBuilder();
        Write(node, text, 0);
        return text.ToString();
    }

    private static void Write(JsonNode? node, StringBuilder text, int depth)
    {
        var indent = new string(' ', (depth + 1) * 2);
        var closing = new string(' ', depth * 2);
        switch (node)
        {
            case JsonObject { Count: 0 }:
                text.Append("{}");
                break;
            case JsonObject members:
                text.Append("{\n");
                var keys = members.Select(member => member.Key).Order(ByteOrder.Instance).ToList();
                foreach (var (key, index) in keys.Select((key, index) => (key, index)))
                {
                    text.Append(indent).Append(Quoted(key)).Append(": ");
                    Write(members[key], text, depth + 1);
                    text.Append(index < keys.Count - 1 ? ",\n" : "\n");
                }

                text.Append(closing).Append('}');
                break;
            case JsonArray { Count: 0 }:
                text.Append("[]");
                break;
            case JsonArray items:
                text.Append("[\n");
                for (var index = 0; index < items.Count; index++)
                {
                    text.Append(indent);
                    Write(items[index], text, depth + 1);
                    text.Append(index < items.Count - 1 ? ",\n" : "\n");
                }

                text.Append(closing).Append(']');
                break;
            case JsonValue value when value.GetValueKind() == JsonValueKind.String:
                text.Append(Quoted(value.GetValue<string>()));
                break;
            case null:
                text.Append("null");
                break;
            default:
                text.Append(node.ToJsonString());
                break;
        }
    }

    /// <summary>A JSON string as serde_json writes it: only quotes, backslashes and control characters escaped.</summary>
    private static string Quoted(string value)
    {
        var text = new StringBuilder("\"");
        foreach (var character in value)
        {
            text.Append(character switch
            {
                '"' => "\\\"",
                '\\' => "\\\\",
                '\n' => "\\n",
                '\r' => "\\r",
                '\t' => "\\t",
                '\b' => "\\b",
                '\f' => "\\f",
                < ' ' => "\\u" + ((int)character).ToString("x4", CultureInfo.InvariantCulture),
                _ => character.ToString(),
            });
        }

        return text.Append('"').ToString();
    }
}
