using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;

namespace GitHubNext.Projections.Extractors.PublicApi;

/// <summary>
/// What the public API's stages share: the project's public API, the graph they draw, and the extraction's metadata. A
/// stage reads <see cref="Model"/> and draws into <see cref="Graph"/>; a convention added before or after the built-in's
/// stages does the same.
/// </summary>
public sealed class ApiContext
{
    /// <summary>A context for <paramref name="model"/>, with nothing drawn yet.</summary>
    /// <param name="model">The project's public API, as <see cref="DotnetPublicApi.ReadModel"/> reads it.</param>
    public ApiContext(ApiModel model)
    {
        ArgumentNullException.ThrowIfNull(model);
        Model = model;
        Metadata = new JsonObject
        {
            [DotnetPublicApi.ProjectKey] = model.Project,
            [DotnetPublicApi.EcosystemKey] = DotnetPublicApi.Ecosystem,
        };
    }

    /// <summary>The project's public API.</summary>
    public ApiModel Model { get; }

    /// <summary>
    /// The graph the stages draw. The built-in's items are in the namespaces <see cref="DotnetPublicApi.Reserved"/>
    /// names; an extension draws its own with <see cref="Graph.Draw"/>.
    /// </summary>
    public Graph Graph { get; } = new(DotnetPublicApi.Reserved);

    /// <summary>
    /// The extraction's metadata: the project it read and its ecosystem, <c>dotnet</c>, which compatibility judges its
    /// contracts by, and whatever a stage adds.
    /// </summary>
    public JsonObject Metadata { get; }

    /// <summary>The extraction the stages drew: an <c>api/v0</c> one, with <see cref="Metadata"/>.</summary>
    public Extraction ToExtraction()
    {
        var extraction = Graph.ToExtraction(DotnetPublicApi.Schema);
        extraction.Metadata = Metadata.DeepClone().AsObject();
        return extraction;
    }

    /// <summary>
    /// Adds the built-in's entity <paramref name="id"/>: an authoritative one, with the source <paramref name="sites"/>
    /// it is declared at as its evidence, in their order.
    /// </summary>
    /// <param name="id">Its ID.</param>
    /// <param name="kind">Its kind, such as <c>type</c> or <c>method</c>.</param>
    /// <param name="label">How it reads.</param>
    /// <param name="data">Its data.</param>
    /// <param name="sites">Where it is declared; none for the assembly.</param>
    /// <returns>Its ID.</returns>
    public string Add(string id, string kind, string label, JsonObject data, IEnumerable<DeclarationSite>? sites = null) =>
        Graph.Add(new Entity
        {
            Id = id,
            Kind = kind,
            Label = label,
            Data = data,
            Confidence = Confidence.Authoritative,
            Evidence = [.. (sites ?? []).Select(Evidence)],
        });

    /// <summary>
    /// Connects <paramref name="from"/> to <paramref name="to"/> with a relationship of <paramref name="kind"/>, as the
    /// built-in draws a structural link: its ID <c>edge:</c>, the kind and both ends as JSON, no data.
    /// </summary>
    /// <param name="kind">What the link is, such as <c>contains</c>.</param>
    /// <param name="from">The ID of the entity it starts at.</param>
    /// <param name="to">The ID of the entity it ends at.</param>
    /// <returns>The relationship's ID.</returns>
    public string Link(string kind, string from, string to) =>
        Graph.Connect(new Relationship
        {
            Id = DotnetPublicApi.LinkId(kind, from, to),
            Kind = kind,
            From = from,
            To = to,
            Data = new JsonObject(),
            Confidence = Confidence.Authoritative,
        });

    /// <summary>A declaration site as source evidence: its file and, when known, where in it.</summary>
    private static Evidence Evidence(DeclarationSite site) => new()
    {
        Kind = DotnetPublicApi.SourceEvidence,
        Source = site.Path,
        Location = site.Line is { } line ? new Location { Line = line, Column = site.Column } : null,
    };
}
