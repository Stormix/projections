namespace Projections.Dotnet;

/// <summary>Names the helper shares with the .NET runtime, the examined application and the extractor that runs it.</summary>
internal static class Constants
{
    /// <summary>The name of the <see cref="ApplicationLoadContext"/>, as diagnostics show it.</summary>
    public const string ApplicationLoadContext = "Projections application";

    /// <summary>The runtime's own shared framework: the helper's, supplied through the default load context.</summary>
    public const string RuntimeFramework = "Microsoft.NETCore.App";

    /// <summary>The runtime property listing the assemblies of the default load context (its trusted platform assemblies).</summary>
    public const string TrustedPlatformAssemblies = "TRUSTED_PLATFORM_ASSEMBLIES";

    /// <summary>`Assembly.SetEntryAssembly`, which .NET 8 runtimes since 8.0.8 have but its reference assemblies lack.</summary>
    public const string SetEntryAssembly = "SetEntryAssembly";

    /// <summary>
    /// The public API reader's assembly, beside the helper's: the helper's only Roslyn code, loaded for
    /// dotnet-public-api alone, so no other extractor's application can reach a type that references Roslyn.
    /// </summary>
    public const string PublicApiAssembly = "Projections.Dotnet.PublicApi";

    /// <summary>The public API reader's type, in <see cref="PublicApiAssembly"/>.</summary>
    public const string PublicApiType = "Projections.Dotnet.PublicApi";

    /// <summary>The public API reader's entry point: `JsonObject Collect(string root, ProjectBuild build)`, which writes its facts.</summary>
    public const string PublicApiCollect = "Collect";

    /// <summary>The runtime property naming the `.deps.json` files of the process's dependency context.</summary>
    public const string DependencyContextFiles = "APP_CONTEXT_DEPS_FILES";

    public const string DiagnosticSourceAssembly = "System.Diagnostics.DiagnosticSource";
    public const string DiagnosticListenerType = "System.Diagnostics.DiagnosticListener";

    /// <summary>The diagnostic listener whose HostBuilding and HostBuilt events stop a minimal host.</summary>
    public const string HostingListener = "Microsoft.Extensions.Hosting";

    /// <summary>
    /// The prefixes of the environment variables every .NET host reads as its own configuration, which comes before
    /// appsettings.json and every other source the application adds: a value set this way is its lowest-priority
    /// configuration. `DOTNET_` is the generic and minimal hosts', `ASPNETCORE_` the web hosts'.
    /// </summary>
    public static readonly string[] HostConfigurationPrefixes = ["DOTNET_", "ASPNETCORE_"];

    /// <summary>The separator a configuration key's sections take in an environment variable's name (`Section__Key`).</summary>
    public const string EnvironmentSectionSeparator = "__";

    public const string JsonElementType = "System.Text.Json.JsonElement";
    public const string JsonDocumentType = "System.Text.Json.JsonDocument";
    public const string JsonDocumentOptionsType = "System.Text.Json.JsonDocumentOptions";

    /// <summary>
    /// The stderr line that precedes the stack trace of the helper's failure, which its summary follows. The
    /// extractor (`DotnetOutput.TraceMarker` in `GitHubNext.Projections.Extractors.Dotnet`) tells the trace from what the application wrote before it.
    /// </summary>
    public const string TraceMarker = "Projections.Dotnet trace:";

    /// <summary>
    /// The stderr line that precedes the helper's failure summary, the last thing it writes. The extractor
    /// (`DotnetOutput.FailureMarker` in `GitHubNext.Projections.Extractors.Dotnet`) shows the summary first, however much was written before it.
    /// </summary>
    public const string FailureMarker = "Projections.Dotnet failure:";

    /// <summary>
    /// The most characters of the failure summary written. At up to 3 UTF-8 bytes each, it stays well within the
    /// 64 KiB of stderr the extractor keeps (`MAX_STDERR` in the extractor SDK's `src/process.rs`), so the marker
    /// and summary always survive.
    /// </summary>
    public const int FailureSummaryLength = 8192;

    /// <summary>The most exceptions of a failure's chain the summary names.</summary>
    public const int FailureCauses = 8;

    /// <summary>
    /// An anonymous factory function, in its registration's ID (`…::Services:lambda`) and as it reads (see
    /// <see cref="AnonymousFactoryLabel"/>).
    /// </summary>
    public const string AnonymousFactory = "lambda";

    /// <summary>How an anonymous factory reads, given the member whose body declares it: `lambda in Composition.Services`.</summary>
    public const string AnonymousFactoryLabel = AnonymousFactory + " in {0}";

    /// <summary>The owner of a factory with no declaring type (a compiled expression), in its registration's ID.</summary>
    public const string DynamicFactoryOwner = "<dynamic>";

    /// <summary>
    /// Characters that only compiler-generated names hold, never a C#, Visual Basic or F# identifier: C#'s closures and
    /// functions (`&lt;&gt;c__DisplayClass18_0`, `&lt;Services&gt;b__3_0`), Visual Basic's (`_Closure$__1`) and F#'s
    /// (`Services@23`).
    /// </summary>
    public static readonly char[] GeneratedNameCharacters = ['<', '$', '@'];

    /// <summary>What a `di.registration` fact's ID starts with, before its place in the collection: `registration:3`.</summary>
    public const string RegistrationFact = "registration:";

    /// <summary>The key of a service registered without one, in its ID (`service:…:unkeyed`) and as it reads.</summary>
    public const string Unkeyed = "unkeyed";

    /// <summary>A registration that binds its service to an implementation type the container constructs.</summary>
    public const string TypeRegistration = "type";

    /// <summary>A registration that binds its service to an instance that already exists.</summary>
    public const string InstanceRegistration = "instance";

    /// <summary>A registration that binds its service to a factory, which is never invoked.</summary>
    public const string FactoryRegistration = "factory";

    /// <summary>
    /// The variable naming what the helper reads (`dotnet-public-api`, `dotnet-di` or `efcore-schema`), which the
    /// extractor sets: an extension that composes a built-in's library is a custom extractor with an ID of its own.
    /// </summary>
    public const string ExtractorVariable = "PROJECTIONS_DOTNET_EXTRACTOR";

    /// <summary>The Projections release the helper ships in, which a facts document names as its gatherer's version.</summary>
    public const string VersionVariable = "PROJECTIONS_VERSION";

    /// <summary>The gatherer a facts document names.</summary>
    public const string Gatherer = "dotnet-helper";
}
