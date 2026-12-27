using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor.Conformance;

// Run as a result case's extractor, it is that extractor.
if (args is [ResultFamily.Argument])
{
    return ResultFamily.Publishing();
}

// Reads {"family", "case"} on stdin and writes {"value"} or {"error"} on stdout. Every case runs in this process: the
// SDK reads a request from any stream, and its failure report and extraction are values.
var given = JsonNode.Parse(Console.OpenStandardInput())?.AsObject() ?? throw new InvalidDataException("No case on stdin");
var family = given["family"]?.GetValue<string>() ?? "";
var testCase = given["case"]?.AsObject() ?? [];
var answer = new JsonObject();
if (!Families.All.TryGetValue(family, out var run))
{
    answer["error"] = $"this driver has no family {family}";
}
else
{
    try
    {
        answer["value"] = run(testCase);
    }
    catch (Exception error) when (error is not OutOfMemoryException)
    {
        answer["error"] = error.Message;
    }
}

using var stdout = Console.OpenStandardOutput();
using var writer = new Utf8JsonWriter(stdout);
answer.WriteTo(writer);
return 0;
