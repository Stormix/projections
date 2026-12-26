using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractors.Dotnet;

namespace GitHubNext.Projections.Extractors.PublicApi;

/// <summary>
/// A C# project's public API, as the .NET helper reads it from a Roslyn compilation that replays the project's own build:
/// the assembly it compiles and every public or protected type and member a caller can name. A stage reads it from
/// <see cref="ApiContext.Model"/>; its types are this extractor's public API.
/// </summary>
public sealed class ApiModel
{
    /// <summary>The project the definition names (<c>inputs.project</c>), as it names it.</summary>
    public required string Project { get; init; }

    /// <summary>The assembly the project compiles.</summary>
    public required CompiledAssembly Assembly { get; init; }

    /// <summary>Every public or protected type and member, a nested type's after the type that contains it.</summary>
    public IReadOnlyList<Declaration> Declarations { get; init; } = [];

    /// <summary>The declaration with ID <paramref name="id"/>, if there is one.</summary>
    /// <param name="id">Its ID.</param>
    public Declaration? Declaration(string id) => Declarations.FirstOrDefault(declaration => declaration.Id == id);

    /// <summary>The model the helper's facts describe, for the project the definition names.</summary>
    internal static ApiModel Of(Facts facts, string project)
    {
        var assembly = facts.OfKind<ApiAssembly>().Single();
        var sites = facts.OfKind<SourceLocation>()
            .Select((location, index) => (location, index))
            // Written sorted, the locations keep the compiler's order in their ordinal.
            .OrderBy(site => site.location.Ordinal ?? site.index)
            .ToLookup(site => site.location.Of, site => new DeclarationSite(site.location.Path, site.location.Line, site.location.Column), StringComparer.Ordinal);
        return new()
        {
            Project = project,
            Assembly = new CompiledAssembly(assembly.Id!, assembly.Name),
            Declarations =
            [
                .. facts.OfKind<ApiSymbol>().Select(symbol =>
                    new Declaration(symbol.Id!, symbol.Symbol, symbol.Name, symbol.Parent, symbol.Signature, symbol.Contract)
                    {
                        Sites = [.. sites[symbol.Id!]],
                    }),
            ],
        };
    }
}

/// <summary>The assembly a C# project compiles: its ID (<c>api:</c> and its name) and name.</summary>
/// <param name="Id">Its ID.</param>
/// <param name="Name">Its name.</param>
public sealed record CompiledAssembly(string Id, string Name);

/// <summary>
/// A public or protected type or member: its ID (<c>api:</c>, the assembly and its documentation ID), what kind of
/// symbol it is, its metadata name, what contains it, its signature as C# declares it and its <c>api/v0</c> contract.
/// </summary>
/// <param name="Id">Its ID.</param>
/// <param name="Symbol">What it is: <c>type</c>, <c>method</c>, <c>property</c>, <c>field</c> or <c>event</c>.</param>
/// <param name="Name">Its metadata name (<c>Repository`1</c>, <c>.ctor</c>).</param>
/// <param name="Parent">The ID of what contains it: the assembly, or its type.</param>
/// <param name="Signature">Its signature, as C# declares it.</param>
/// <param name="Contract">Its contract: the facts compatibility judges, as <c>api/v0</c>'s <c>data.contract</c> holds them.</param>
public sealed record Declaration(string Id, string Symbol, string Name, string Parent, string Signature, JsonObject Contract)
{
    /// <summary>Where it is declared in source, in the compiler's order: one site for each part of a partial type.</summary>
    public IReadOnlyList<DeclarationSite> Sites { get; init; } = [];
}

/// <summary>Where a declaration is written: a file, and the line and column it starts at, from 1.</summary>
/// <param name="Path">
/// The file, <c>/</c>-separated: relative to the repository root for source files; generated sources keep their
/// generator-relative paths.
/// </param>
/// <param name="Line">The line, from 1.</param>
/// <param name="Column">The column, from 1.</param>
public sealed record DeclarationSite(string Path, long? Line, long? Column);
