using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor.Testing;

namespace GitHubNext.Projections.Extractor.Conformance;

/// <summary>A well-formed case: the harness over one extraction, as the built-in's and the extension's alike.</summary>
internal static class WellFormedFamily
{
    internal static JsonNode? Answer(JsonObject testCase)
    {
        Preservation.Compose(() => Read(testCase["extraction"]), () => Read(testCase["extraction"]));
        return new JsonObject { ["wellFormed"] = true };
    }

    private static Extraction Read(JsonNode? extraction) =>
        extraction.Deserialize<Extraction>() ?? throw new InvalidDataException("The case has no extraction");
}
