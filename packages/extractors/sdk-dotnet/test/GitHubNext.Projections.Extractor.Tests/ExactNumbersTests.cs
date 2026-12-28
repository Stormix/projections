using System.Text.Json;
using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractor.Tests;

public class ExactNumbersTests
{
    [Fact]
    public void AFractionalDecimalIsReadAsTheDoubleItIsNearest()
    {
        var extraction = new Extraction
        {
            ProtocolVersion = 0,
            Schema = "graph/v0",
            Entities = [],
            Relationships = [],
            Metadata = new JsonObject
            {
                ["near"] = 9007199254740992.5m,
                ["nearer"] = 9007199254740992.9m,
                ["parsed"] = JsonNode.Parse("9007199254740992.9"),
                ["safe"] = 1.5m,
                ["integral"] = 9007199254740993m,
            },
        };
        ExactNumbers.Write(extraction);
        // A decimal rounds to the double its digits parse to, as the same digits read from JSON do.
        var expected = JsonNode.Parse(
            """{"near":{"exactNumber":"9.007199254740992e+15"},"nearer":{"exactNumber":"9.007199254740992e+15"},"parsed":{"exactNumber":"9.007199254740992e+15"},"safe":1.5,"integral":{"exactNumber":"9007199254740993"}}""");
        Assert.True(JsonNode.DeepEquals(expected, extraction.Metadata), extraction.Metadata!.ToJsonString());
    }

    private static JsonObject Written(JsonObject metadata)
    {
        var extraction = new Extraction { ProtocolVersion = 0, Schema = "graph/v0", Entities = [], Relationships = [], Metadata = metadata };
        ExactNumbers.Write(extraction);
        return extraction.Metadata!;
    }

    private sealed record Limits(double Max, double Big, double Edge, long Count, double Small, float Single);

    [Fact]
    public void ADoubleInARecordTheSdkWritesIsADoubleWhateverSystemTextJsonSpellsIt()
    {
        var written = Written(DomainData.Of(new Limits(1e20, 9223372036854775808.0, 1e16, long.MaxValue, 1.5, 1e20f)));
        var expected = JsonNode.Parse(
            """{"Max":{"exactNumber":"1e+20"},"Big":{"exactNumber":"9.223372036854776e+18"},"Edge":{"exactNumber":"1e+16"},"Count":{"exactNumber":"9223372036854775807"},"Small":1.5,"Single":{"exactNumber":"1.0000000200408773e+20"}}""");
        Assert.True(JsonNode.DeepEquals(expected, written), written.ToJsonString());
    }

    private sealed record InRange(double Fraction, double Whole, double Edge, double Tiny, double Huge, double NegativeZero, float Single, double? Missing);

    [Fact]
    public void ARecordTheSdkWritesHasTheBytesSystemTextJsonWritesForEveryNumberInRange()
    {
        var record = new InRange(0.1, 1e15, 9007199254740991.0, 1e-7, 1.5e-300, -0.0, 3.25f, null);
        Assert.Equal(JsonSerializer.SerializeToNode(record)!.ToJsonString(), DomainData.Of(record).ToJsonString());
    }

    [Fact]
    public void ADocumentsNumberIsWrittenInItsCanonicalText()
    {
        var written = Written(new JsonObject
        {
            ["long"] = JsonNode.Parse("9.2233720368547758e+18"),
            ["digits"] = JsonNode.Parse("1.00000000000000000001e+20"),
            ["capital"] = JsonNode.Parse("1E+20"),
            ["huge"] = JsonNode.Parse("1e400"),
            ["wide"] = JsonNode.Parse("-1.50E+400"),
            ["shifted"] = JsonNode.Parse("0.0010e403"),
        });
        var expected = JsonNode.Parse(
            """{"long":{"exactNumber":"9.223372036854776e+18"},"digits":{"exactNumber":"1e+20"},"capital":{"exactNumber":"1e+20"},"huge":{"exactNumber":"1e+400"},"wide":{"exactNumber":"-1.5e+400"},"shifted":{"exactNumber":"1e+400"}}""");
        Assert.True(JsonNode.DeepEquals(expected, written), written.ToJsonString());
    }

    [Fact]
    public void ATagWhoseTextEndsInANewlineIsAnOrdinaryObject()
    {
        foreach (var text in new[] { "9223372036854775807\n", "1e+400\n" })
        {
            var tag = new JsonObject { ["exactNumber"] = text };
            var decoded = ExactNumbers.Decoded(tag.DeepClone());
            Assert.True(JsonNode.DeepEquals(tag, decoded), decoded?.ToJsonString());
            var written = Written(new JsonObject { ["value"] = decoded });
            Assert.Equal(new JsonObject { ["value"] = new JsonObject { ["~exactNumber"] = text } }.ToJsonString(), written.ToJsonString());
        }
    }

    [Fact]
    public void AReplayedDoublesTextNoDoubleWritesIsWrittenBackAsGiven()
    {
        foreach (var text in new[] { "1e+400", "1.00000000000000000001e+20" })
        {
            var written = Written(new JsonObject { ["value"] = ExactNumbers.Decoded(new JsonObject { ["exactNumber"] = text }) });
            Assert.Equal(new JsonObject { ["value"] = new JsonObject { ["exactNumber"] = text } }.ToJsonString(), written.ToJsonString());
        }
    }
}
