using System.Text;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Aspire.Model;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>
/// The <c>aspire-app-model</c> extractor, decomposed: the resources an Aspire AppHost declares and how they depend on each
/// other, read from its C# source without building or running it. An AppHost is a project (or file-based app) whose
/// source calls <c>DistributedApplication.CreateBuilder</c>. Each <c>builder.Add*("name")</c> is a resource (a project,
/// container, executable, database, cache, broker, parameter …), each <c>.WithReference(x)</c> and <c>.WaitFor(x)</c> a
/// relationship, and each AppHost a boundary around its resources.
/// <para>
/// The built-in is <see cref="Defaults"/>, a composition of named stages over an <see cref="AppModelContext"/>, each made
/// by its factory: <see cref="Hosts"/> (<see cref="StageHosts"/>) finds the AppHosts among the files the
/// <see cref="AspireOptions"/> select and what they read, <see cref="Evaluate"/> (<see cref="StageEvaluate"/>) evaluates
/// their source with the resource <see cref="Kinds"/> it's made with, and <see cref="Graph"/> (<see cref="StageGraph"/>)
/// draws them. A team's conventions are its own: the methods of its own integration packages are kinds the evaluate
/// stage it makes in place of the built-in's (<c>Defaults(options).Replace(StageEvaluate, Evaluate(kinds))</c>), and a
/// stage after it changes the resources read. <see cref="Run"/> runs a composition as an extractor.
/// </para>
/// </summary>
public static class AspireAppModel
{
    /// <summary>The built-in's ID.</summary>
    public const string Id = "aspire-app-model";

    /// <summary>The domain schema it draws.</summary>
    public const string Schema = "architecture/v0";

    /// <summary>The vocabulary every extraction declares, defined in <c>docs/models/aspire-model.md</c>: it names the relationship kinds.</summary>
    public const string Vocabulary = "aspire/v0";

    /// <summary>The name of the stage that finds the AppHosts among the files the options select: their files, projects, constants and helper files.</summary>
    public const string StageHosts = "aspire-app-model/hosts";

    /// <summary>The name of the stage that evaluates each AppHost's source into its resources and their relationships.</summary>
    public const string StageEvaluate = "aspire-app-model/evaluate";

    /// <summary>The name of the stage that draws the AppHosts, their resources and relationships.</summary>
    public const string StageGraph = "aspire-app-model/graph";

    /// <summary>The entity kind of an AppHost.</summary>
    public const string AppHostKind = "app-host";

    /// <summary>The input that reads AppHosts in test projects too.</summary>
    public const string IncludeTestsInput = "includeTests";

    /// <summary>The ID namespace only the built-in draws in: an AppHost's (<c>app-host:</c>).</summary>
    public static IReadOnlyList<string> Reserved { get; } = [AppHostKind];

    /// <summary>
    /// The hosts stage (<see cref="StageHosts"/>): the AppHosts among the C# files <paramref name="include"/> selects but
    /// <paramref name="exclude"/> doesn't, those in test projects only when <paramref name="includeTests"/>.
    /// </summary>
    /// <param name="include">The globs of the C# files to read; none reads every one.</param>
    /// <param name="exclude">The globs of the C# files to leave out, beside build output.</param>
    /// <param name="includeTests">Whether AppHosts in test projects are read too.</param>
    public static Stage<AppModelContext> Hosts(IReadOnlyList<string> include, IReadOnlyList<string> exclude, bool includeTests)
    {
        ArgumentNullException.ThrowIfNull(include);
        ArgumentNullException.ThrowIfNull(exclude);
        IReadOnlyList<string> included = [.. include];
        IReadOnlyList<string> excluded = [.. exclude];
        return new(StageHosts, context => context.FindHosts(included, excluded, includeTests));
    }

    /// <summary>
    /// The evaluate stage (<see cref="StageEvaluate"/>): the AppHosts' source, each <c>Add*</c> method's resource named by
    /// <paramref name="kinds"/>: Aspire's (<see cref="Kinds.Aspire"/>), or those with a team's integration methods defined.
    /// </summary>
    /// <param name="kinds">What kind of resource each <c>Add*</c> method adds; a copy is taken.</param>
    public static Stage<AppModelContext> Evaluate(Kinds kinds)
    {
        ArgumentNullException.ThrowIfNull(kinds);
        var copy = kinds.Copy();
        return new(StageEvaluate, context => context.Evaluate(copy));
    }

    /// <summary>The graph stage (<see cref="StageGraph"/>): the AppHosts, their resources and how they depend on each other.</summary>
    public static Stage<AppModelContext> Graph() => new(StageGraph, context => context.Draw());

    /// <summary>The built-in's stages, in order: the hosts stage given <paramref name="options"/>, and the evaluate stage Aspire's kinds.</summary>
    /// <param name="options">The built-in's inputs.</param>
    public static Pipeline<AppModelContext> Defaults(AspireOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        return new(Hosts(options.Include, options.Exclude, options.IncludeTests), Evaluate(Kinds.Aspire()), Graph());
    }

    /// <summary>
    /// Runs <paramref name="compose"/> (by default <see cref="Defaults"/>) as an extractor process: reads the request on
    /// stdin and writes the extraction on stdout. <c>return AspireAppModel.Run(options =&gt; AspireAppModel.Defaults(options).Replace(AspireAppModel.StageEvaluate, AspireAppModel.Evaluate(kinds)));</c>
    /// </summary>
    /// <param name="compose">The composition, given the definition's inputs; <see cref="Defaults"/> when null.</param>
    /// <returns>The process's exit code.</returns>
    public static int Run(Func<AspireOptions, Pipeline<AppModelContext>>? compose = null) =>
        global::GitHubNext.Projections.Extractor.Extractor.Run(request => Extract(request, compose));

    /// <summary>
    /// The extraction <paramref name="compose"/> (by default <see cref="Defaults"/>) builds from the revision the request
    /// examines, the definition's inputs read into <see cref="AspireOptions"/> first.
    /// </summary>
    /// <param name="request">The extractor request.</param>
    /// <param name="compose">The composition, given the definition's inputs; <see cref="Defaults"/> when null.</param>
    public static Extraction Extract(Request request, Func<AspireOptions, Pipeline<AppModelContext>>? compose = null)
    {
        ArgumentNullException.ThrowIfNull(request);
        var stages = (compose ?? Defaults)(AspireOptions.Read(request.Definition));
        var context = new AppModelContext(request);
        stages.Run(context);
        return context.Extraction ?? throw new InvalidOperationException(
            $"The composition drew no extraction: its stages are {stages}, and the stage that draws it is {StageGraph}");
    }

    /// <summary>Whether C# <paramref name="source"/> declares an AppHost: it calls <c>DistributedApplication.CreateBuilder</c>.</summary>
    /// <param name="source">A C# file's text.</param>
    public static bool DeclaresAppHost(string source)
    {
        ArgumentNullException.ThrowIfNull(source);
        return Evaluator.DeclaresAppHost(source);
    }

    /// <summary>An AppHost's entity ID: <c>app-host:</c> and its directory.</summary>
    /// <param name="app">The AppHost.</param>
    public static string AppHostId(AppHost app)
    {
        ArgumentNullException.ThrowIfNull(app);
        return $"{AppHostKind}:{app.Directory}";
    }

    /// <summary>A resource's entity ID: its key, prefixed by its AppHost's directory unless that is the repository's root.</summary>
    /// <param name="app">The AppHost that declares it.</param>
    /// <param name="key">The resource's key in <see cref="AppHost.Resources"/>.</param>
    public static string ResourceId(AppHost app, string key)
    {
        ArgumentNullException.ThrowIfNull(app);
        return app.Directory == "." ? key : $"{app.Directory}:{key}";
    }

    /// <summary>
    /// A relationship's ID: its kind and both ends, each percent-encoded (every byte of its UTF-8 but ASCII letters, digits
    /// and <c>-_.!~*'()</c>), joined with <c>:</c>.
    /// </summary>
    /// <param name="kind">What the relationship is: <c>contains</c>, <c>references</c>, <c>waits-for</c> or <c>parent</c>.</param>
    /// <param name="from">The ID of the entity it starts at.</param>
    /// <param name="to">The ID of the entity it ends at.</param>
    public static string RelationshipId(string kind, string from, string to)
    {
        ArgumentNullException.ThrowIfNull(kind);
        ArgumentNullException.ThrowIfNull(from);
        ArgumentNullException.ThrowIfNull(to);
        return $"{Percent(kind)}:{Percent(from)}:{Percent(to)}";
    }

    private static string Percent(string value)
    {
        var encoded = new StringBuilder();
        foreach (var b in Encoding.UTF8.GetBytes(value))
        {
            if (b is >= (byte)'a' and <= (byte)'z' or >= (byte)'A' and <= (byte)'Z' or >= (byte)'0' and <= (byte)'9'
                || "-_.!~*'()".Contains((char)b, StringComparison.Ordinal))
            {
                encoded.Append((char)b);
            }
            else
            {
                encoded.Append('%').Append(b.ToString("X2", System.Globalization.CultureInfo.InvariantCulture));
            }
        }

        return encoded.ToString();
    }
}
