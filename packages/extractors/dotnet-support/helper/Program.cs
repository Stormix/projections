using System.Reflection;
using System.Runtime.Loader;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Projections.Dotnet;

/// <summary>
/// The slim .NET extractor helper. It ships no third-party code: Roslyn comes from the
/// SDK that built the examined project, and dependency injection and EF Core come from
/// the examined application's own build output and shared frameworks.
/// </summary>
internal static class Program
{
    private static readonly JsonSerializerOptions JsonOptions = new() { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };

    public static async Task<int> Main()
    {
        var output = Console.Out;
        Console.SetOut(Console.Error);
        try
        {
            using var document = await JsonDocument.ParseAsync(Console.OpenStandardInput());
            var input = document.RootElement;
            // The number 0 however JSON writes it (0.0, 0e10): every digit before its exponent is 0. Read as a double,
            // 1e-400 would be 0 too.
            var version = input.GetProperty("protocolVersion");
            if (version.ValueKind != JsonValueKind.Number || version.GetRawText().Split('e', 'E')[0].Any(c => c is not ('0' or '.' or '-')))
                throw new InvalidOperationException("ExtractorRequest.protocolVersion must be 0");
            if (!input.GetProperty("capabilities").GetProperty("trusted").GetBoolean())
                throw new InvalidOperationException("Native extractors execute MSBuild/application code; pass --trust.");
            var definition = input.GetProperty("projection").GetProperty("definition");
            var options = definition.GetProperty("inputs");
            var repository = input.GetProperty("repository");
            // The definition's project is the root its inputs are relative to.
            var project = repository.TryGetProperty("project", out var named) ? named.GetString() ?? "" : "";
            var root = Path.GetFullPath(Path.Combine(repository.GetProperty("root").GetString()!, project));
            // What to read: the built-in the extractor names, whatever the ID of the definition that runs it.
            var extractor = Environment.GetEnvironmentVariable(Constants.ExtractorVariable) ?? definition.GetProperty("extractor").GetString();
            var read = extractor switch
            {
                "dotnet-public-api" => PublicApi(root),
                "dotnet-di" or "efcore-schema" => await Composition.Collect(extractor, root, options, input),
                _ => throw new InvalidOperationException($"Unsupported extractor: {extractor}"),
            };
            await output.WriteLineAsync(JsonSerializer.Serialize(read, read.GetType(), JsonOptions));
            return 0;
        }
        catch (Exception error)
        {
            // The summary comes last: the extractor keeps only the end of a long stderr, so the failure's type and
            // message survive however long its stack trace is, and it shows them first.
            await Console.Error.WriteLineAsync($"{Constants.TraceMarker}\n{error}\n{Constants.FailureMarker}\n{Failure.Describe(error)}");
            return 1;
        }
    }

    /// <summary>
    /// Loads the public API reader (<see cref="Constants.PublicApiAssembly"/>), the helper's only Roslyn code, and
    /// registers the SDK's Roslyn for it before any Roslyn type is touched. dotnet-di and efcore-schema never load it.
    /// </summary>
    private static JsonObject PublicApi(string root)
    {
        var build = ProjectBuild.FromEnvironment()
            ?? throw new InvalidOperationException("`PROJECTIONS_DOTNET_BUILD` must identify the project's build results");
        if (build.Arguments.Length == 0)
            throw new InvalidOperationException("The project build ran no C# compiler invocation. `dotnet-public-api` supports C# projects; select one `inputs.framework` for a multi-targeted project.");
        var reader = AssemblyLoadContext.Default.LoadFromAssemblyPath(Path.Combine(AppContext.BaseDirectory, Constants.PublicApiAssembly + ".dll"));
        Toolchain.UseRoslyn(build.Property("RoslynTargetsPath"), reader);
        var collect = reader.GetType(Constants.PublicApiType, throwOnError: true)!
            .GetMethod(Constants.PublicApiCollect, BindingFlags.Public | BindingFlags.Static)!
            .CreateDelegate<Func<string, ProjectBuild, JsonObject>>();
        return collect(root, build);
    }

    internal static string Option(JsonElement options, string name, string? fallback = null) =>
        options.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String && !string.IsNullOrWhiteSpace(value.GetString())
            ? value.GetString()! : fallback ?? throw new InvalidOperationException($"inputs.{name} is required");

    /// <summary>
    /// Raw tool text (compiler diagnostics) as protocol prose: backticks and backslashes
    /// escaped, so it is never read as inline code.
    /// </summary>
    internal static string Escape(string text) => text.Replace("\\", "\\\\").Replace("`", "\\`");

    /// <summary>Text as an inline code span of protocol prose.</summary>
    internal static string Code(string text) => "`" + Escape(text) + "`";

    internal static string Within(string root, string relative)
    {
        var resolved = Path.GetFullPath(Path.Combine(root, relative));
        if (Path.IsPathRooted(relative) || !resolved.StartsWith(root.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.Ordinal))
            throw new InvalidOperationException($"Input path must stay inside its root: {relative}");
        return resolved;
    }
}
