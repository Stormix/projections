using System.Reflection;
using GitHubNext.Projections.Extractors.PublicApi;

namespace GitHubNext.Projections.Extractors.Tests.PublicApi;

/// <summary>
/// The public API the .NET helper read from dotnet-public-api's partials fixture (<c>fixtures/partials.facts.json</c>,
/// pinned by dotnet-public-api's native output test), read by the library itself, as
/// <see cref="DotnetPublicApi.ReadModel"/> reads the helper's facts. The format is private, so its reader is internal,
/// and the library gives no assembly its internals: this reaches the reader by reflection, and the tests use the
/// model's public API alone.
/// </summary>
internal static class Gathered
{
    private const BindingFlags Internal = BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static;

    /// <summary>The project the fixture's definition names.</summary>
    public const string Project = "Partials.csproj";

    /// <summary>Where the test's fixtures are copied.</summary>
    public static string Fixture(string name) => Path.Combine(AppContext.BaseDirectory, "fixtures", name);

    /// <summary>The partials fixture's public API, read from the facts <paramref name="json"/> (by default the pinned ones).</summary>
    public static ApiModel Partials(string? json = null)
    {
        var library = typeof(ApiModel).Assembly;
        var kinds = library.GetType("GitHubNext.Projections.Extractors.Dotnet.ApiFacts", throwOnError: true)!.GetProperty("Kinds", Internal)!.GetValue(null)!;
        var read = library.GetType("GitHubNext.Projections.Extractors.Dotnet.Facts", throwOnError: true)!.GetMethod("Read", Internal, [typeof(string), kinds.GetType()])!;
        var facts = read.Invoke(null, [json ?? File.ReadAllText(Fixture("partials.facts.json")), kinds]);
        return (ApiModel)typeof(ApiModel).GetMethod("Of", Internal)!.Invoke(null, [facts, Project])!;
    }
}
