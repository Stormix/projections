using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractor.Testing;
using GitHubNext.Projections.Extractors.Aspire;

namespace GitHubNext.Projections.Extractors.Tests.Aspire;

/// <summary>
/// The extension conformance test (docs/design/built-ins-from-public-parts.md): a team's convention composed on top of
/// the built-in's default composition, through the public library alone, without changing the built-in. Its composition
/// is the example the README's "Extending" section shows.
/// </summary>
public sealed class ExtendTests : IDisposable
{
    private const string Project = """
        <Project Sdk="Aspire.AppHost.Sdk/9.4.0">
          <PropertyGroup>
            <OutputType>Exe</OutputType>
          </PropertyGroup>
        </Project>

        """;

    private const string AppHost = """
        var builder = DistributedApplication.CreateBuilder(args);

        var bus = builder.AddAcmeBus("bus");
        var ledger = builder.AddAcmeLedger("ledger");
        var cache = builder.AddRedis("cache");

        builder.AddProject("orders", "../Orders/Orders.csproj")
            .WithReference(bus)
            .WithReference(ledger)
            .WaitFor(cache);

        builder.Build().Run();

        """;

    private const string Redefined = """
        var builder = DistributedApplication.CreateBuilder(args);

        var token = builder.AddParameter("token", "secret-value", secret: true);
        builder.AddProject("orders", "../Orders/Orders.csproj").WithReference(token);

        builder.Build().Run();

        """;

    private readonly string root = Directory.CreateTempSubdirectory("projections-aspire-").FullName;

    public void Dispose() => Directory.Delete(root, recursive: true);

    /// <summary>The team's own integration package adds its message bus and its ledger database with methods Aspire doesn't name.</summary>
    private static Kinds Integrations() => Kinds.Aspire().Define("AddAcmeBus", "broker").Define("AddAcmeLedger", "database-server");

    /// <summary>
    /// The README's Extending example: the evaluate stage made with the team's kinds names its resources, and every other
    /// item of the built-in's is kept as it draws it.
    /// </summary>
    [Fact]
    public void ATeamsIntegrationsComposeOnTheBuiltIn()
    {
        var request = Revision(AppHost);
        var composition = Preservation.Compose(
            () => AspireAppModel.Extract(request),
            () => AspireAppModel.Extract(request, options => AspireAppModel.Defaults(options).Replace(AspireAppModel.StageEvaluate, AspireAppModel.Evaluate(Integrations()))),
            KindNamed);

        Assert.Empty(composition.Added);
        foreach (var (id, kind) in new[] { ("AppHost:bus", "broker"), ("AppHost:ledger", "database-server") })
        {
            var before = Entity(composition.BuiltIn, id);
            var after = Entity(composition.Extraction, id);
            Assert.Equal("resource", before.Kind);
            Assert.Equal(kind, after.Kind);
            // What the built-in reads of the resource is kept: the method that adds it, where, its relationships.
            Assert.True(JsonNode.DeepEquals(before.Data, after.Data));
            Assert.Equal(before.Evidence!.Single().Location!.Line, after.Evidence!.Single().Location!.Line);
        }

        Assert.Equal(
            composition.BuiltIn.Relationships.Select(relationship => relationship.Id),
            composition.Extraction.Relationships.Select(relationship => relationship.Id));
        Assert.True(JsonNode.DeepEquals(composition.BuiltIn.Metadata, composition.Extraction.Metadata));
    }

    /// <summary>
    /// The one change the evaluate stage made with a team's kinds makes to an item of the built-in's: a <c>resource</c>
    /// its method adds is the kind the team names, all else as the built-in draws it.
    /// </summary>
    private static bool KindNamed(JsonObject builtIn, JsonObject extension)
    {
        if (builtIn["kind"]?.GetValue<string>() != "resource")
        {
            return JsonNode.DeepEquals(builtIn, extension);
        }

        var (before, after) = (builtIn.DeepClone().AsObject(), extension.DeepClone().AsObject());
        before.Remove("kind");
        after.Remove("kind");
        return JsonNode.DeepEquals(before, after);
    }

    /// <summary>The evaluate stage names the kinds it was made with, so a team's kinds reach it through its factory, by hand or in place of the built-in's.</summary>
    [Fact]
    public void TheEvaluateStageNamesTheKindsItWasMadeWith()
    {
        var request = Revision(AppHost);
        var acme = Kinds.Aspire().Define("AddAcmeBus", "broker");
        string Bus(Pipeline<AppModelContext> stages) => Entity(AspireAppModel.Extract(request, _ => stages), "AppHost:bus").Kind;

        Assert.Equal("resource", Bus(AspireAppModel.Defaults(new AspireOptions())));
        Assert.Equal("broker", Bus(new Pipeline<AppModelContext>(AspireAppModel.Hosts([], [], false), AspireAppModel.Evaluate(acme), AspireAppModel.Graph())));
        Assert.Equal("broker", Bus(AspireAppModel.Defaults(new AspireOptions()).Replace(AspireAppModel.StageEvaluate, AspireAppModel.Evaluate(acme))));
        // Defining more after the stage is made doesn't change it.
        var stage = AspireAppModel.Evaluate(acme);
        acme.Define("AddAcmeBus", "queue");
        Assert.Equal("broker", Bus(AspireAppModel.Defaults(new AspireOptions()).Replace(AspireAppModel.StageEvaluate, stage)));
    }

    /// <summary>A composition naming a stage it doesn't have fails before any stage runs, naming the stages it has.</summary>
    [Fact]
    public void ACompositionNamingAMissingStageFailsNamingItsStages()
    {
        var request = Revision(AppHost);
        var ran = false;
        var failure = Assert.Throws<InvalidOperationException>(() => AspireAppModel.Extract(request, options => AspireAppModel.Defaults(options)
            .Before(AspireAppModel.StageHosts, new Stage<AppModelContext>("fails", _ => ran = true))
            .Before("parse", new Stage<AppModelContext>("mine", _ => { }))));

        Assert.Contains("parse", failure.Message, StringComparison.Ordinal);
        Assert.Contains("aspire-app-model/hosts, aspire-app-model/evaluate, aspire-app-model/graph", failure.Message, StringComparison.Ordinal);
        Assert.False(ran);
    }

    /// <summary>
    /// A kind a team defines for one of Aspire's own methods names the resource's kind only: its arguments are read, and a
    /// secret parameter's value redacted, as the method's own kind says.
    /// </summary>
    [Fact]
    public void ADefinedKindKeepsHowTheMethodsArgumentsAreRead()
    {
        var request = Revision(Redefined);
        var redefine = Kinds.Aspire().Define("AddParameter", "credential").Define("AddProject", "service");
        var builtIn = AspireAppModel.Extract(request);
        var redefined = AspireAppModel.Extract(request, options => AspireAppModel.Defaults(options).Replace(AspireAppModel.StageEvaluate, AspireAppModel.Evaluate(redefine)));

        foreach (var (id, kind) in new[] { ("AppHost:token", "credential"), ("AppHost:orders", "service") })
        {
            Assert.Equal(kind, Entity(redefined, id).Kind);
            Assert.True(JsonNode.DeepEquals(Entity(builtIn, id).Data, Entity(redefined, id).Data), id);
        }

        Assert.True(Entity(redefined, "AppHost:token").Data!["secret"]!.GetValue<bool>());
        Assert.DoesNotContain("secret-value", System.Text.Json.JsonSerializer.Serialize(redefined), StringComparison.Ordinal);
        Assert.Equal("Orders/Orders.csproj", Entity(redefined, "AppHost:orders").Data!["project"]!.GetValue<string>());
    }

    /// <summary>A revision holding the AppHost <paramref name="source"/>, its project and the project it adds.</summary>
    private Request Revision(string source)
    {
        foreach (var (path, text) in new[]
        {
            ("AppHost/AppHost.csproj", Project),
            ("AppHost/AppHost.cs", source),
            ("Orders/Orders.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\" />\n"),
        })
        {
            var file = Path.Combine(root, path);
            Directory.CreateDirectory(Path.GetDirectoryName(file)!);
            File.WriteAllText(file, text);
        }

        return GoldenTests.Request(root, []);
    }

    private static Entity Entity(Extraction extraction, string id) => extraction.Entities.Single(entity => entity.Id == id);
}
