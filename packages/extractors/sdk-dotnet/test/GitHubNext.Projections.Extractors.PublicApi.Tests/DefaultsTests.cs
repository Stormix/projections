using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractors.PublicApi;

namespace GitHubNext.Projections.Extractors.Tests.PublicApi;

public class DefaultsTests
{
    private const string Widget = "api:Partials:T:Partials.Widget";

    [Fact]
    public void TheDefaultsDrawWhatDotnetPublicApiDrawsFromTheHelpersFacts()
    {
        var drawn = JsonSerializer.SerializeToNode(DotnetPublicApi.Draw(Gathered.Partials()));
        var pinned = JsonNode.Parse(File.ReadAllText(Gathered.Fixture("partials.json")))!.AsObject();
        // The extractor's entry says it is present when it writes the extraction, after the stages draw it.
        pinned.Remove("presence");

        Assert.True(JsonNode.DeepEquals(pinned, drawn), drawn!.ToJsonString());
    }

    [Fact]
    public void APartialTypesSitesKeepTheCompilersOrderWhateverOrderTheFactsAreWrittenIn()
    {
        var document = JsonNode.Parse(File.ReadAllText(Gathered.Fixture("partials.facts.json")))!.AsObject();
        var reversed = new JsonArray([.. document["facts"]!.AsArray().Reverse().Select(fact => fact!.DeepClone())]);
        document["facts"] = reversed;

        var widget = Gathered.Partials(document.ToJsonString()).Declaration(Widget)!;

        // Declared.cs comes first to the compiler, though More.cs declares it on an earlier line.
        Assert.Equal(["Declared.cs", "More.cs"], widget.Sites.Select(site => site.Path));
        Assert.Equal(widget.Sites, Gathered.Partials().Declaration(Widget)!.Sites);
    }

    [Fact]
    public void ALinksEndsAreWrittenAsDotnetWritesAJsonArray()
    {
        Assert.Equal(
            """edge:contains:["api:A","api:A:T:A.Box\u00601"]""",
            DotnetPublicApi.LinkId(DotnetPublicApi.Contains, "api:A", "api:A:T:A.Box`1"));
    }
}
