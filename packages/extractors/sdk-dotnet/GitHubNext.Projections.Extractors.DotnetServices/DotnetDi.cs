using System.Text.Json;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Dotnet;

namespace GitHubNext.Projections.Extractors.DotnetServices;

/// <summary>
/// The <c>dotnet-di</c> extractor, decomposed: <see cref="ReadModel"/>, which builds the project and reads the
/// application's executed service collection with the .NET helper, the stages that draw the services it registers and
/// the constructor graph the container composes from them, and <see cref="Defaults()"/>, which compose them as the
/// built-in does. A team's convention is a stage of its own, added with <see cref="Pipeline{TContext}.Before"/> or
/// <see cref="Pipeline{TContext}.After"/>, or one of these replaced or left out: a registration it adds before
/// <see cref="StageDependencies"/> (<see cref="ServicesContext.Register"/>) serves constructors as the collection's own
/// do, and the dependencies a factory of its own resolves are relationships it draws (<see cref="ServicesContext.Derive"/>).
/// </summary>
public static class DotnetDi
{
    /// <summary>The built-in's ID: what the helper reads, whatever the ID of the definition that runs the composition.</summary>
    public const string Id = "dotnet-di";

    /// <summary>The domain schema it draws.</summary>
    public const string Schema = "architecture/v0";

    /// <summary>The vocabulary every extraction declares, defined in <c>docs/models/dependency-injection-model.md</c>.</summary>
    public const string Vocabulary = "dependency-injection/v0";

    /// <summary>The name of the stage that draws each registration, the service it registers and the link between them, in the collection's order.</summary>
    public const string StageRegistrations = "dotnet-di/registrations";

    /// <summary>The name of the stage that draws the implementation type each type or instance registration binds its service to.</summary>
    public const string StageImplementations = "dotnet-di/implementations";

    /// <summary>The name of the stage that draws what each constructed implementation depends on, by the container's own constructor selection.</summary>
    public const string StageDependencies = "dotnet-di/dependencies";

    /// <summary>The name of the stage that says what the extraction always leaves out.</summary>
    public const string StageLimitations = "dotnet-di/limitations";

    /// <summary>The entity kind of a service.</summary>
    public const string ServiceKind = "service";

    /// <summary>The entity kind of a registration.</summary>
    public const string RegistrationKind = "registration";

    /// <summary>The entity kind of an implementation type.</summary>
    public const string ImplementationKind = "implementation";

    /// <summary>The relationship kind of a service's registration.</summary>
    public const string RegistrationRelationship = "registration";

    /// <summary>The relationship kind of a registration's implementation.</summary>
    public const string Implements = "implements";

    /// <summary>The relationship kind of an implementation's dependency.</summary>
    public const string DependsOn = "dependsOn";

    /// <summary>A registration that binds its service to an implementation type the container constructs.</summary>
    public const string TypeBinding = "type";

    /// <summary>A registration that binds its service to an instance that already exists.</summary>
    public const string InstanceBinding = "instance";

    /// <summary>A registration that binds its service to a factory, which is never invoked.</summary>
    public const string FactoryBinding = "factory";

    /// <summary>The key of a service registered without one, in its ID and as it reads.</summary>
    public const string Unkeyed = "unkeyed";

    /// <summary>The ID prefix of a service: <c>service:&lt;type&gt;:&lt;key&gt;</c>.</summary>
    public const string ServicePrefix = "service:";

    /// <summary>The ID prefix of an implementation type: <c>implementation:&lt;type&gt;</c>.</summary>
    public const string ImplementationPrefix = "implementation:";

    /// <summary>The ID prefix of a relationship: <c>edge:&lt;kind&gt;:&lt;ends as a JSON array&gt;</c>.</summary>
    public const string EdgePrefix = "edge:";

    /// <summary>What separates a registration's service from its binding in its ID: <c>&lt;service&gt;:registration:&lt;binding&gt;</c>.</summary>
    public const string RegistrationInfix = ":registration:";

    /// <summary>What a factory binding's ID starts with, before its source's identity.</summary>
    public const string FactoryPrefix = "factory:";

    /// <summary>The occurrence a binding registered again for one service is told apart by: <c>#2</c>, <c>#3</c>, ….</summary>
    public const string Occurrence = "#";

    /// <summary>The first occurrence that writes its number: the second.</summary>
    public const int FirstNumberedOccurrence = 2;

    /// <summary>What opens a closed generic type's arguments in its ID.</summary>
    public const char GenericOpen = '[';

    /// <summary>What closes a closed generic type's arguments in its ID.</summary>
    public const char GenericClose = ']';

    /// <summary>What separates a closed generic type's arguments in its ID.</summary>
    public const char ArgumentSeparator = ',';

    /// <summary>The metadata key of the registrations whose key has no stable identity.</summary>
    public const string UnidentifiedKeyedRegistrations = "unidentifiedKeyedRegistrations";

    /// <summary>The metadata key of the implementations no public constructor of which the container could call.</summary>
    public const string UnconstructableImplementations = "unconstructableImplementations";

    /// <summary>The metadata key of what the extraction always leaves out.</summary>
    public const string LimitationsKey = "limitations";

    /// <summary>The input of placeholder configuration values.</summary>
    public const string AppConfiguration = "appConfiguration";

    /// <summary>What the extraction always leaves out, listed in <c>metadata.limitations</c>.</summary>
    public static IReadOnlyList<string> KnownLimitations { get; } =
    [
        "Factory registrations are recorded, not invoked. Instance state is not serialized. Registration ordinal is scoped to service type and key.",
        "Constructor dependencies are derived by applying the container's own constructor selection to type registrations; factory, instance and open generic registrations contribute no dependency edges.",
    ];

    /// <summary>
    /// Host settings a configuration key of the same name would change (case-insensitively), which a placeholder for the
    /// application's configuration must not: the host reads its own configuration from where the placeholders go.
    /// </summary>
    public static IReadOnlyList<string> HostSettings { get; } =
    [
        "applicationName", "captureStartupErrors", "contentRoot", "detailedErrors", "environment", "hostingStartupAssemblies",
        "hostingStartupExcludeAssemblies", "http_ports", "https_ports", "preventHostingStartup", "shutdownTimeoutSeconds",
        "startupAssembly", "suppressStatusMessages", "urls", "webroot",
    ];

    /// <summary>Draws each registration of the collection, in order (<see cref="ServicesContext.Register"/>).</summary>
    public static Stage<ServicesContext> Registrations() => new(StageRegistrations, context =>
    {
        foreach (var registration in context.Model.Registrations)
        {
            context.Register(registration);
        }
    });

    /// <summary>
    /// Draws the implementation type each drawn type or instance registration binds its service to
    /// (<see cref="ServicesContext.Implementation"/>).
    /// </summary>
    public static Stage<ServicesContext> Implementations() => new(StageImplementations, context =>
    {
        var bound = context.Registered
            .Where(registered => registered.Registration is { Binding: TypeBinding or InstanceBinding, Implementation: not null })
            .Select(registered => (registered.Id, Implementation: registered.Registration.Implementation!))
            .ToList();
        foreach (var (registration, implementation) in bound)
        {
            context.Implementation(registration, implementation);
        }
    });

    /// <summary>
    /// Draws what each drawn closed implementation type the container constructs depends on, through the constructor it
    /// would call (<see cref="ServicesContext.Constructor"/>, <see cref="ServicesContext.Depend"/>). Those it can't
    /// construct are listed in <c>metadata.unconstructableImplementations</c>.
    /// </summary>
    public static Stage<ServicesContext> Dependencies() => new(StageDependencies, context =>
    {
        var unconstructable = new List<string>();
        foreach (var (id, implementation) in context.Constructed())
        {
            // An implementation that isn't drawn (a composition without Implementations, or a stage removed it) has no
            // dependencies to draw.
            if (!context.HasEntity(id))
            {
                continue;
            }

            if (context.Constructor(implementation) is { } parameters)
            {
                context.Depend(id, parameters);
            }
            else if (context.Model.Type(implementation)?.Constructors is not null)
            {
                // Only a type whose constructors the helper read can be told unconstructable.
                unconstructable.Add(implementation);
            }
        }

        if (unconstructable.Count > 0)
        {
            context.Metadata[UnconstructableImplementations] = ServicesContext.Strings(unconstructable);
        }
    });

    /// <summary>Says what the extraction always leaves out (<see cref="KnownLimitations"/>), in <c>metadata.limitations</c>.</summary>
    public static Stage<ServicesContext> Limitations() =>
        new(StageLimitations, context => context.Metadata[LimitationsKey] = ServicesContext.Strings(KnownLimitations));

    /// <summary>
    /// The built-in's stages, in its order: what <c>dotnet-di</c> draws, each made by its factory. None takes options: the
    /// stages draw the collection as it is.
    /// </summary>
    public static Pipeline<ServicesContext> Defaults() => new(Registrations(), Implementations(), Dependencies(), Limitations());

    /// <summary>
    /// Runs the extractor as a process, with <paramref name="stages"/> (by default <see cref="Defaults()"/>):
    /// <c>return DotnetDi.Run(DotnetDi.Defaults().After(DotnetDi.StageDependencies, conventions));</c>. It reads the
    /// collection (<see cref="ReadModel"/>), runs the stages over it and writes the extraction. It reports its
    /// user-facing failures with <see cref="global::GitHubNext.Projections.Extractor.Extractor.Fail"/>; any other error's
    /// summary is the SDK's own words.
    /// </summary>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    /// <returns>The process's exit code.</returns>
    public static int Run(Pipeline<ServicesContext>? stages = null) =>
        global::GitHubNext.Projections.Extractor.Extractor.Run(request => Extract(request, stages), keepReceivedJson: true);

    /// <summary>
    /// The extraction of the request's definition, as <see cref="Run"/> writes it: what <paramref name="stages"/> draw
    /// from the collection <see cref="ReadModel"/> reads, or the extraction it gives as it is, declaring the vocabulary.
    /// </summary>
    /// <param name="request">The extractor request, read keeping its JSON as received.</param>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    public static Extraction Extract(Request request, Pipeline<ServicesContext>? stages = null)
    {
        var read = ReadModel(request);
        if (read.Given is { } given)
        {
            given.Vocabularies = [Vocabulary];
            return given;
        }

        return Draw(read.Model!, stages);
    }

    /// <summary>
    /// Reads the application's service collection for the request's definition: it checks
    /// <c>inputs.appConfiguration</c> (<see cref="CheckAppConfiguration"/>), builds the project with the repository's own
    /// <c>dotnet</c> and runs the prebuilt .NET helper on it, in its own process, which builds the application's host
    /// (or calls an explicit factory) without starting it and reads its complete service collection. A pre-exported
    /// snapshot, or a revision without what the inputs name, is an extraction to give as it is, with no model.
    /// </summary>
    /// <param name="request">The extractor request, read keeping its JSON as received (the helper reads it).</param>
    public static ServicesRead ReadModel(Request request)
    {
        ArgumentNullException.ThrowIfNull(request);
        DotnetDiOptions.Check(request);

        var (helper, installed) = DotnetHelper.Locate();
        var read = DotnetHelper.Read(request, Contract, helper, facts: true, installed);
        return read.Kind == HelperReadKind.Extraction
            ? new ServicesRead(null, DotnetValues.GivenExtraction(read.Value))
            : new ServicesRead(ServicesModel.Of(Facts.Read(read.Value!.ToJsonString(), DiFacts.Kinds)), null);
    }

    /// <summary>What the extractor reads from the helper; its extraction has no check of its own.</summary>
    private static readonly HelperContract Contract = new(Id, Schema, Composition: true, _ => { });

    /// <summary>The extraction <paramref name="stages"/> (by default <see cref="Defaults()"/>) draw from <paramref name="model"/>.</summary>
    /// <param name="model">The application's service collection.</param>
    /// <param name="stages">The stages to run; <see cref="Defaults()"/> when null.</param>
    public static Extraction Draw(ServicesModel model, Pipeline<ServicesContext>? stages = null)
    {
        var context = new ServicesContext(model);
        (stages ?? Defaults()).Run(context);
        return context.ToExtraction();
    }

    /// <summary>Whether a configuration key is a host setting (<see cref="HostSettings"/>), which <c>inputs.appConfiguration</c> refuses.</summary>
    /// <param name="key">The configuration key.</param>
    public static bool HostSetting(string key) => HostSettings.Any(setting => string.Equals(setting, key, StringComparison.OrdinalIgnoreCase));

    /// <summary>
    /// Checks <c>inputs.appConfiguration</c>: an object whose keys are configuration keys (<c>IdentityUrl</c>,
    /// <c>ConnectionStrings:Catalog</c>) other than host settings, each a string.
    /// </summary>
    /// <param name="configuration">The input's value: null when it is JSON null, which isn't an object either.</param>
    /// <exception cref="ExtractorFailedException">It isn't such an object.</exception>
    public static void CheckAppConfiguration(JsonNode? configuration)
    {
        // The summary is the built-in's own words; the key, which the definition chose, is the first error's.
        static ExtractorFailedException Invalid(string summary, string message) =>
            global::GitHubNext.Projections.Extractor.Extractor.Fail(summary, message);

        if (configuration is not JsonObject entries)
        {
            throw Invalid(
                $"inputs.{AppConfiguration} isn't an object of configuration keys and string values: set it to one",
                $"inputs.{AppConfiguration} must be an object of configuration keys and string values");
        }

        foreach (var (key, value) in entries)
        {
            if (string.IsNullOrWhiteSpace(key) || key.Contains('=', StringComparison.Ordinal))
            {
                throw Invalid(
                    $"inputs.{AppConfiguration} has a key that isn't a configuration key: fix the key the first error names",
                    $"inputs.{AppConfiguration} has an empty key or one with `=`: {JsonSerializer.Serialize(key)}");
            }

            if (HostSetting(key))
            {
                throw Invalid(
                    $"inputs.{AppConfiguration} sets a host setting, not the application's configuration: leave it out, and set the environment with inputs.environment",
                    $"inputs.{AppConfiguration}.{key} is a host setting, not the application's configuration; use inputs.environment for the environment");
            }

            if (value is not JsonValue text || text.GetValueKind() != JsonValueKind.String)
            {
                throw Invalid(
                    $"inputs.{AppConfiguration} has a value that isn't a string: fix the entry the first error names",
                    $"inputs.{AppConfiguration}.{key} must be a string");
            }
        }
    }

    /// <summary>The ID of the service of type <paramref name="type"/> registered with the key whose identity is <paramref name="key"/>: <c>service:&lt;type&gt;:&lt;key&gt;</c>.</summary>
    /// <param name="type">The service type's ID.</param>
    /// <param name="key">The key's identity; <see cref="Unkeyed"/> for none.</param>
    public static string ServiceId(string type, string key) => $"{ServicePrefix}{type}:{key}";

    /// <summary>The ID of the implementation type <paramref name="type"/>: <c>implementation:&lt;type&gt;</c>.</summary>
    /// <param name="type">The implementation type's ID.</param>
    public static string ImplementationId(string type) => $"{ImplementationPrefix}{type}";

    /// <summary>
    /// The ID of a relationship of <paramref name="kind"/> between <paramref name="ends"/> (its <c>from</c> and
    /// <c>to</c>, and what tells it apart from another between them): <c>edge:&lt;kind&gt;:</c> and the ends as a JSON
    /// array, escaped as <see cref="JsonSerializer"/> escapes by default.
    /// </summary>
    /// <param name="kind">What the relationship is.</param>
    /// <param name="ends">Its ends, and its discriminator, if any.</param>
    public static string EdgeId(string kind, params string[] ends) => $"{EdgePrefix}{kind}:{JsonSerializer.Serialize(ends)}";
}

/// <summary>
/// What <see cref="DotnetDi.ReadModel"/> read: the application's service collection, or an extraction to give as it is
/// (a snapshot, or a revision without what the inputs name).
/// </summary>
/// <param name="Model">The collection, when the helper read one.</param>
/// <param name="Given">The extraction to give as it is, when there is no model.</param>
public sealed record ServicesRead(ServicesModel? Model, Extraction? Given);
