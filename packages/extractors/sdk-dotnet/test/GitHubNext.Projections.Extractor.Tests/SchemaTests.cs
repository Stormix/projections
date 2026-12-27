using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor.Domains;

namespace GitHubNext.Projections.Extractor.Tests;

public class SchemaTests
{
    private const string EveryField = """
        {
          "protocolVersion": 0,
          "schema": "database/v0",
          "vocabularies": ["dependency-injection/v0"],
          "entities": [{
            "id": "column:users.id", "kind": "column", "label": "id",
            "data": {"type": "int", "nested": {"list": [1, 2.5, "three", null, true]}},
            "previousIds": ["column:user.id"],
            "evidence": [{"kind": "file", "source": "schema.prisma", "location": {"line": 3, "column": 5}}],
            "confidence": "authoritative"
          }],
          "relationships": [{
            "id": "references:orders->users", "kind": "references", "from": "table:orders", "to": "table:users",
            "label": "owner", "data": {"columns": ["user_id"]}, "confidence": "derived"
          }],
          "volatile": [{
            "collection": "entities", "kinds": ["column"], "path": "/data/type",
            "tolerance": {"absolute": 1, "relative": 0.5, "spread": "p50", "factor": 2},
            "generated": true, "basis": "sha256:00"
          }],
          "presentation": [
            {"field": "display"},
            {"collection": "relationships", "kinds": ["references"], "field": "caption"}
          ],
          "missingInputs": ["schema.prisma"],
          "presence": "present",
          "metadata": {"tool": {"version": "1.2"}}
        }
        """;

    [Fact]
    public void AnExtractionIsWrittenBackAsItWasRead()
    {
        var extraction = JsonSerializer.Deserialize<Extraction>(EveryField)!;

        Assert.Equal(Confidence.Authoritative, extraction.Entities[0].Confidence);
        Assert.Equal(5, extraction.Entities[0].Evidence![0].Location!.Column);
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(EveryField), JsonSerializer.SerializeToNode(extraction)));
    }

    [Fact]
    public void AnExtractionLeavesOutTheOptionalFieldsItDoesNotHave()
    {
        const string text = """{"protocolVersion": 0, "schema": "graph/v0", "entities": [], "relationships": []}""";
        var extraction = JsonSerializer.Deserialize<Extraction>(text)!;

        Assert.Null(extraction.Presentation);
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(text), JsonSerializer.SerializeToNode(extraction)));
    }

    [Fact]
    public void ARequestFromANewerRunnerIsRead()
    {
        const string text = """
            {
              "protocolVersion": 0,
              "projection": {"id": "flags", "definition": {"id": "flags"}},
              "repository": {
                "mode": "a-mode-added-later",
                "revision": {"kind": "commit", "ref": "main", "commit": "0123", "dirty": false},
                "aFieldAddedLater": true
              },
              "capabilities": {"trusted": false, "network": false},
              "aFieldAddedLater": {"x": 1}
            }
            """;

        var request = JsonSerializer.Deserialize<Request>(text)!;

        Assert.Equal("a-mode-added-later", request.Repository.Mode);
        Assert.Equal("flags", request.Projection.Definition["id"]!.GetValue<string>());
        Assert.Null(request.Repository.Root);
    }

    [Fact]
    public void ARequiredFieldMustBeThere() =>
        Assert.Throws<JsonException>(() => JsonSerializer.Deserialize<Entity>("""{"id": "a", "kind": "b"}"""));

    [Fact]
    public void AFieldThatMayBeAbsentOrNullKeepsWhichItWas()
    {
        string RoundTrip(string text) => JsonSerializer.Serialize(JsonSerializer.Deserialize<Database.ColumnData>(text));

        Assert.Equal("""{"type":"int"}""", RoundTrip("""{"type":"int"}"""));
        Assert.Equal("""{"type":"int","databaseType":null}""", RoundTrip("""{"type":"int","databaseType":null}"""));
        Assert.Equal("""{"type":"int","databaseType":"integer"}""", RoundTrip("""{"type":"int","databaseType":"integer"}"""));
    }

    [Fact]
    public void ADomainFactoryDrawsItsKindWithItsData()
    {
        var column = Database.Column("column:users.id", "id", new Database.ColumnData { Type = "int", DatabaseType = "integer", PrimaryKey = true });
        var foreignKey = Database.ForeignKey("fk", "column:orders.user_id", "column:users.id", new Database.ForeignKeyData { Columns = ["user_id"] });

        Assert.Equal("column", column.Kind);
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse("""{"type":"int","databaseType":"integer","primaryKey":true}"""), column.Data));
        Assert.Equal(("foreign-key", "column:orders.user_id"), (foreignKey.Kind, foreignKey.From));
    }
}
