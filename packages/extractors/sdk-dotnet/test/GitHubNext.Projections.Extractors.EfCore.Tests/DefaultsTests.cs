using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.EfCore;

namespace GitHubNext.Projections.Extractors.Tests.EfCore;

public class DefaultsTests
{
    private const string Customers = Gathered.Customers;
    private const string Orders = Gathered.Orders;


    private static JsonObject Item(Extraction extraction, string id) =>
        JsonSerializer.SerializeToNode<object>(
            (object?)extraction.Entities.SingleOrDefault(entity => entity.Id == id)
            ?? extraction.Relationships.Single(relationship => relationship.Id == id))!.AsObject();

    [Fact]
    public void TheDefaultsDrawWhatEfCoreSchemaDrawsFromTheHelpersFacts()
    {
        var drawn = JsonSerializer.SerializeToNode(EfCoreSchema.Draw(Gathered.Database()));
        var pinned = JsonNode.Parse(File.ReadAllText(Gathered.Fixture("database.json")))!.AsObject();
        // The extractor's entry says it is present when it writes the extraction, after the stages draw it.
        pinned.Remove("presence");

        Assert.True(JsonNode.DeepEquals(pinned, drawn), drawn!.ToJsonString());
    }

    [Fact]
    public void TheDefaultsDrawTheRelationalModelAsTheHelperDoes()
    {
        var extraction = EfCoreSchema.Draw(Gathered.Model());

        Assert.Equal("database/v0", extraction.Schema);
        Assert.Equal(
            [Orders, Orders + ":check:\"CK_orders_total\"", Orders + ":column:\"CustomerId\"", Orders + ":column:\"Id\"",
             Orders + ":column:\"Total\"", Orders + ":index:\"IX_orders_CustomerId_Total\"", Orders + ":key:\"PK_orders\"",
             Customers, Customers + ":column:\"Id\"", Customers + ":key:\"PK_customers\""],
            extraction.Entities.Select(entity => entity.Id));
        Assert.Equal(13, extraction.Relationships.Count);
        Assert.True(JsonNode.DeepEquals(
            JsonNode.Parse("""
                {"id": "table:[\"sales\",\"orders\"]", "kind": "table", "label": "sales.orders",
                 "data": {"name": "orders", "schema": "sales", "comment": "Placed orders", "namespace": "sales"}, "evidence": [], "confidence": "authoritative"}
                """),
            Item(extraction, Orders)));
        Assert.True(JsonNode.DeepEquals(
            JsonNode.Parse("""
                {"id": "table:[\"sales\",\"orders\"]:column:\"Total\"", "kind": "column", "label": "Total",
                 "data": {"type": "decimal(18,2)", "databaseType": "decimal(18,2)", "nullable": true, "maxLength": null,
                          "precision": 18, "scale": 2, "unicode": null, "fixedLength": null, "defaultValue": "0",
                          "defaultValueSql": null, "computedColumnSql": null, "stored": null, "collation": null, "comment": "",
                          "valueGeneration": ["Never"]},
                 "evidence": [], "confidence": "authoritative"}
                """),
            Item(extraction, Orders + ":column:\"Total\"")));
        Assert.True(JsonNode.DeepEquals(
            JsonNode.Parse("""{"columns": ["CustomerId", "Total"], "unique": false, "filter": null, "descending": [false, true]}"""),
            Item(extraction, Orders + ":index:\"IX_orders_CustomerId_Total\"")["data"]));
        Assert.True(JsonNode.DeepEquals(
            JsonNode.Parse("""
                {"id": "table:[\"sales\",\"orders\"]:foreign-key:\"FK_orders_customers_CustomerId\"", "kind": "relation",
                 "from": "table:[\"sales\",\"orders\"]", "to": "table:[null,\"customers\"]",
                 "data": {"columns": ["CustomerId"], "principalColumns": ["Id"], "onDelete": "Cascade", "name": "FK_orders_customers_CustomerId"},
                 "confidence": "authoritative"}
                """),
            Item(extraction, Orders + ":foreign-key:\"FK_orders_customers_CustomerId\"")));
        Assert.False(Item(extraction, Customers)["data"]!.AsObject().ContainsKey("namespace"));
        Assert.Equal("unique-key", EfCoreSchema.Draw(Gathered.Model(primary: false))
            .Entities.Single(entity => entity.Id == Customers + ":key:\"PK_customers\"").Kind);
        Assert.Equal(
            """["Relational IModel, not a live database inspection; views, sequences and provider-specific annotations are not represented."]""",
            extraction.Metadata!["limitations"]!.ToJsonString());
    }

    [Fact]
    public void ALinkIsNamedByItsKindAndEndsAsTheHelperEscapesThem()
    {
        var extraction = EfCoreSchema.Draw(Gathered.Model());
        var contains = Item(extraction, """edge:contains:["table:[\u0022sales\u0022,\u0022orders\u0022]","table:[\u0022sales\u0022,\u0022orders\u0022]:column:\u0022Total\u0022"]""");

        Assert.Equal("contains", (string)contains["kind"]!);
        Assert.True(JsonNode.DeepEquals(new JsonObject(), contains["data"]));
        Assert.Equal(
            """edge:key-column:["table:[\u0022sales\u0022,\u0022orders\u0022]:key:\u0022PK_orders\u0022","table:[\u0022sales\u0022,\u0022orders\u0022]:column:\u0022Id\u0022"]""",
            EfCoreSchema.LinkId("key-column", Orders + ":key:\"PK_orders\"", Orders + ":column:\"Id\""));
    }
}
