using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Dotnet;

namespace GitHubNext.Projections.Extractors.PublicApi;

/// <summary>
/// The <c>dotnet-public-api</c> extractor, decomposed: <see cref="ReadModel"/>, which builds the project and reads its
/// public API with the .NET helper and the Roslyn of the SDK that built it, the stages that draw the assembly and its
/// declarations, and <see cref="Defaults()"/>, which compose them as the built-in does. A team's convention is a stage
/// of its own, added with <see cref="Pipeline{TContext}.Before"/> or <see cref="Pipeline{TContext}.After"/>, or one of
/// these replaced or left out.
/// </summary>
public static class DotnetPublicApi
{
    /// <summary>The built-in's ID: what the helper reads, whatever the ID of the definition that runs the composition.</summary>
    public const string Id = "dotnet-public-api";

    /// <summary>The domain schema it draws.</summary>
    public const string Schema = "api/v0";

    /// <summary>The name of the stage that draws the assembly the project compiles.</summary>
    public const string StageAssembly = "dotnet-public-api/assembly";

    /// <summary>The name of the stage that draws each public or protected type and member, and what contains it.</summary>
    public const string StageDeclarations = "dotnet-public-api/declarations";

    /// <summary>The entity kind of the assembly.</summary>
    public const string AssemblyKind = "assembly";

    /// <summary>The relationship kind from an assembly or a type to a declaration it contains.</summary>
    public const string Contains = "contains";

    /// <summary>The ecosystem the extraction declares in <c>metadata.ecosystem</c>, which compatibility judges its contracts by.</summary>
    public const string Ecosystem = "dotnet";

    /// <summary>The metadata key of the project the extraction read.</summary>
    public const string ProjectKey = "project";

    /// <summary>The metadata key of the extraction's ecosystem.</summary>
    public const string EcosystemKey = "ecosystem";

    /// <summary>The evidence kind of where a declaration is written.</summary>
    public const string SourceEvidence = "source";

    /// <summary>The ID namespaces of the built-in's items: <c>api:</c> for declarations and <c>edge:</c> for links.</summary>
    public static IReadOnlyList<string> Reserved { get; } = ["api", "edge"];

    /// <summary>Draws the assembly the project compiles, its signature <c>assembly &lt;name&gt;</c>.</summary>
    public static Stage<ApiContext> Assembly() => new(StageAssembly, context =>
    {
        var assembly = context.Model.Assembly;
        context.Add(assembly.Id, AssemblyKind, assembly.Name, new JsonObject { ["signature"] = $"assembly {assembly.Name}" });
    });

    /// <summary>
    /// Draws each public or protected type and member, its kind the symbol it is, with its signature and contract and
    /// where it is declared, and links it to what contains it: the assembly, or its type.
    /// </summary>
    public static Stage<ApiContext> Declarations() => new(StageDeclarations, context =>
    {
        foreach (var declaration in context.Model.Declarations)
        {
            var data = new JsonObject
            {
                ["signature"] = declaration.Signature,
                ["contract"] = declaration.Contract.DeepClone(),
            };
            context.Add(declaration.Id, declaration.Symbol, declaration.Name, data, declaration.Sites);
            context.Link(Contains, declaration.Parent, declaration.Id);
        }
    });

    /// <summary>
    /// The built-in's stages, in its order: what <c>dotnet-public-api</c> draws, each made by its factory. None takes
    /// options: the stages draw the public API as it is.
    /// </summary>
    public static Pipeline<ApiContext> Defaults() => new(Assembly(), Declarations());

    /// <summary>
    /// Runs the extractor as a process, with <paramref name="stages"/> (by default <see cref="Defaults()"/>):
    /// <c>return DotnetPublicApi.Main(DotnetPublicApi.Defaults().After(DotnetPublicApi.StageDeclarations, conventions));</c>.
    /// It reads the public API (<see cref="ReadModel"/>), runs the stages over it and writes the extraction. It reports
    /// its user-facing failures with <see cref="global::GitHubNext.Projections.Extractor.Extractor.Fail"/>; any other
    /// error's summary is the SDK's own words.
    /// </summary>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    /// <returns>The process's exit code.</returns>
    public static int Main(Pipeline<ApiContext>? stages = null) =>
        global::GitHubNext.Projections.Extractor.Extractor.Main(request => Extract(request, stages), keepReceivedJson: true);

    /// <summary>
    /// The extraction of the request's definition, as <see cref="Main"/> writes it: what <paramref name="stages"/> draw
    /// from the public API <see cref="ReadModel"/> reads, or the extraction it gives as it is.
    /// </summary>
    /// <param name="request">The extractor request, read keeping its JSON as received.</param>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    public static Extraction Extract(Request request, Pipeline<ApiContext>? stages = null)
    {
        var read = ReadModel(request);
        if (read.Given is { } given)
        {
            return given;
        }

        var extraction = Draw(read.Model!, stages);
        Validate(JsonSerializer.SerializeToNode(extraction)!.AsObject());
        return extraction;
    }

    /// <summary>
    /// Reads the public API of the project the request's definition names: it builds the project with the repository's
    /// own <c>dotnet</c>, which reports its exact compiler arguments, and runs the prebuilt .NET helper on them, in its
    /// own process, which replays them with the Roslyn of the SDK that ran the build, the project's source generators
    /// included. A pre-exported snapshot, a revision without the project, or a Windows-only project this operating
    /// system can't build, is an extraction to give as it is, with no model.
    /// </summary>
    /// <param name="request">The extractor request, read keeping its JSON as received (the helper reads it).</param>
    public static ApiRead ReadModel(Request request)
    {
        ArgumentNullException.ThrowIfNull(request);
        var (helper, installed) = DotnetHelper.Locate();
        var read = DotnetHelper.Read(request, Contract, helper, facts: true, installed);
        return read.Kind == HelperReadKind.Extraction
            ? new ApiRead(null, DotnetValues.GivenExtraction(read.Value))
            : new ApiRead(ApiModel.Of(Facts.Read(read.Value!.ToJsonString(), ApiFacts.Kinds), DotnetValues.Input(request, ProjectKey)), null);
    }

    /// <summary>What the extractor reads from the helper, and the check its extraction passes.</summary>
    private static readonly HelperContract Contract = new(Id, Schema, Composition: false, Validate);

    /// <summary>Every entity must have <c>data.signature</c>.</summary>
    private static void Validate(JsonObject extraction)
    {
        foreach (var node in extraction["entities"]?.AsArray() ?? [])
        {
            if (node?["data"]?["signature"] is not JsonValue signature || signature.GetValueKind() != JsonValueKind.String)
            {
                throw new InvalidOperationException("Every .NET API node must have `data.signature`");
            }
        }
    }

    /// <summary>The extraction <paramref name="stages"/> (by default <see cref="Defaults()"/>) draw from <paramref name="model"/>.</summary>
    /// <param name="model">The project's public API.</param>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    public static Extraction Draw(ApiModel model, Pipeline<ApiContext>? stages = null)
    {
        var context = new ApiContext(model);
        (stages ?? Defaults()).Run(context);
        return context.ToExtraction();
    }

    /// <summary>
    /// The ID of a structural link: <c>edge:</c>, its kind and both ends as JSON, escaped as <see cref="JsonSerializer"/>
    /// escapes by default, as the helper's IDs are.
    /// </summary>
    /// <param name="kind">What the link is.</param>
    /// <param name="from">The ID of the entity it starts at.</param>
    /// <param name="to">The ID of the entity it ends at.</param>
    public static string LinkId(string kind, string from, string to) => $"edge:{kind}:{JsonSerializer.Serialize(new[] { from, to })}";
}

/// <summary>
/// What <see cref="DotnetPublicApi.ReadModel"/> read: the project's public API, or an extraction to give as it is (a
/// snapshot, a revision without the project, or a Windows-only project this operating system can't build).
/// </summary>
/// <param name="Model">The public API, when the helper read one.</param>
/// <param name="Given">The extraction to give as it is, when there is no model.</param>
public sealed record ApiRead(ApiModel? Model, Extraction? Given);
