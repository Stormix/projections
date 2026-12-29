using System.Text;
using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Aspire.Model;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>
/// One AppHost, as the hosts stage finds it: its app model, the files that declare it with their sources, and the other
/// files of its project whose helper methods its calls are followed into.
/// </summary>
public sealed class Host
{
    /// <summary>Its app model: its resources and relationships once the evaluate stage has read it.</summary>
    public required AppHost App { get; init; }

    /// <summary>The files that declare it, with their sources, in order of path.</summary>
    public required IReadOnlyList<(string File, string Source)> Sources { get; init; }

    /// <summary>The other files of its project whose helper methods its calls are followed into, with their sources.</summary>
    public required IReadOnlyList<(string File, string Source)> Helpers { get; init; }
}

/// <summary>
/// What the stages read and build: the revision's files (<see cref="Request"/>), the AppHosts and their resources
/// (<see cref="Hosts"/>), then the extraction (<see cref="Extraction"/>). A stage of a team's own reads and changes
/// <see cref="Hosts"/> between the built-in's, or the extraction after it.
/// </summary>
public sealed partial class AppModelContext
{
    /// <summary>Build output, never source.</summary>
    private static readonly string[] DefaultExcludes = ["**/bin/**", "**/obj/**"];

    /// <summary>A context for <paramref name="request"/>, with nothing read yet.</summary>
    /// <param name="request">The extractor request: the revision's files and the definition's inputs.</param>
    public AppModelContext(Request request)
    {
        ArgumentNullException.ThrowIfNull(request);
        Request = request;
    }

    /// <summary>The extractor request: the revision's files and the definition's inputs.</summary>
    public Request Request { get; }

    /// <summary>The AppHosts, by directory, by the hosts stage; their resources and relationships by the evaluate stage.</summary>
    public List<Host> Hosts { get; } = [];

    /// <summary>The extraction, by the graph stage.</summary>
    public Extraction? Extraction { get; set; }

    /// <summary>
    /// The hosts stage's work: finds the AppHosts among the C# files <paramref name="include"/> selects but
    /// <paramref name="exclude"/> doesn't (skipping test projects unless <paramref name="tests"/>), and reads each one's
    /// project, the constants its names may be, and its helper files.
    /// </summary>
    /// <param name="include">The globs of the C# files to read; none reads every one.</param>
    /// <param name="exclude">The globs of the C# files to leave out, beside build output.</param>
    /// <param name="tests">Whether AppHosts in test projects are read too.</param>
    public void FindHosts(IReadOnlyList<string> include, IReadOnlyList<string> exclude, bool tests)
    {
        ArgumentNullException.ThrowIfNull(include);
        ArgumentNullException.ThrowIfNull(exclude);
        var included = include.Select(Globs.Compile).ToList();
        var excludes = exclude.Concat(DefaultExcludes).Select(Globs.Compile).ToList();
        var files = Request.Files();
        var listed = new HashSet<string>(files, StringComparer.Ordinal);
        bool Excluded(string file) => excludes.Any(glob => glob.IsMatch(file));
        var sources = files
            .Where(file => file.EndsWith(".cs", StringComparison.Ordinal))
            .Where(file => included.Count == 0 || included.Any(glob => glob.IsMatch(file)))
            .Where(file => !Excluded(file))
            .Where(file => tests || !MsBuild.InTestDirectory(file))
            .ToList();
        var projects = ProjectFiles(files);
        var knownTests = new Dictionary<string, bool>(StringComparer.Ordinal);
        var apps = new SortedDictionary<string, (AppHost App, List<(string File, string Source)> Read)>(ByteOrder.Instance);
        foreach (var file in sources)
        {
            var source = ReadSource(file, "A C# file can't be read: fix it, or leave it out with inputs.exclude");
            if (!Evaluator.DeclaresAppHost(source))
            {
                continue;
            }

            if (!tests && MsBuild.InTestProject(TryRead, projects, file, knownTests))
            {
                continue;
            }

            var directory = MsBuild.Parent(file);
            if (!apps.TryGetValue(directory, out var entry))
            {
                entry = (AppHostIn(listed, files, projects, directory), []);
                apps[directory] = entry;
            }

            entry.App.Files.Add(file);
            ProjectDirectives(entry.App, source);
            entry.Read.Add((file, source));
        }

        var constantSources = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var (_, (app, read)) in apps)
        {
            // The const fields its names may be: its own project's (or a file-based AppHost's own files') and the
            // projects' it references, each only the files that project owns, not a project nested in its directory.
            var directories = (app.Project is null ? [] : new[] { app.Directory }).Concat(app.References).ToList();
            var readHere = files
                .Where(file => file.EndsWith(".cs", StringComparison.Ordinal) && !Excluded(file))
                .Where(file => read.Any(each => each.File == file) || directories.Contains(MsBuild.ProjectDirectory(projects, file)))
                .ToList();
            foreach (var file in readHere)
            {
                if (!constantSources.ContainsKey(file))
                {
                    constantSources[file] = TryRead(file) is { } text && ConstantFields.MayDeclare(text) ? text : null;
                }
            }

            // The AppHost's own files are compiled with its project's symbols; another project's may define others.
            var ownSymbols = app.Symbols.Clone();
            var ownDirectory = app.Project is null ? null : app.Directory;
            app.Constants = ConstantFields.Read(
                readHere.Where(file => constantSources[file] is not null).Select(file => (file, constantSources[file]!)),
                file => ownDirectory is not null && ownDirectory == MsBuild.ProjectDirectory(projects, file) ? ownSymbols : null);
            var helpers = HelperSources(files, projects, app, read, Excluded);
            Hosts.Add(new Host { App = app, Sources = read, Helpers = helpers });
        }
    }

    /// <summary>
    /// The evaluate stage's work: evaluates each AppHost's files in order, with <paramref name="kinds"/>, into its
    /// resources, their relationships and what can't be resolved statically.
    /// </summary>
    /// <param name="kinds">What kind of resource each <c>Add*</c> method adds.</param>
    public void Evaluate(Kinds kinds)
    {
        ArgumentNullException.ThrowIfNull(kinds);
        foreach (var host in Hosts)
        {
            host.App.Kinds = kinds.Copy();
            foreach (var (file, source) in host.Sources)
            {
                Evaluator.Evaluate(host.App, file, source, host.Helpers);
            }
        }
    }

    /// <summary>
    /// The graph stage's work: draws each AppHost as a boundary around its resources and their relationships. A revision
    /// without an AppHost is absent; calls that couldn't be resolved are reported in the run's log.
    /// </summary>
    public void Draw()
    {
        var unresolved = Hosts.Sum(host => host.App.Unresolved.Count);
        if (unresolved > 0)
        {
            global::GitHubNext.Projections.Extractor.Extractor.Log(
                $"{unresolved} AppHost calls couldn't be resolved statically; they are listed in metadata.unresolved");
        }

        var extraction = Drawing.Draw([.. Hosts.Select(host => host.App)]);
        if (Hosts.Count == 0)
        {
            extraction.MissingInputs = ["**/*.cs"];
            extraction.Presence = Presence.Absent;
        }
        else
        {
            extraction.Presence = Presence.Present;
        }

        Extraction = extraction;
    }

    /// <summary>A UTF-8 file of the revision, failing for <paramref name="summary"/> when it can't be read.</summary>
    private string ReadSource(string file, string summary)
    {
        try
        {
            return Request.ReadText(file);
        }
        catch (Exception error) when (error is not ExtractorFailedException and not OutOfMemoryException)
        {
            throw global::GitHubNext.Projections.Extractor.Extractor.Fail(summary, new Diagnostic { Message = Messages(error), Path = file });
        }
    }

    /// <summary>A UTF-8 file of the revision, or none when it can't be read.</summary>
    private string? TryRead(string file)
    {
        try
        {
            return Request.ReadText(file);
        }
        catch (Exception error) when (error is not OutOfMemoryException)
        {
            return null;
        }
    }

    /// <summary>An error's message and its causes', as the run's log says it.</summary>
    private static string Messages(Exception error)
    {
        var text = new StringBuilder(error.Message);
        for (var cause = error.InnerException; cause is not null; cause = cause.InnerException)
        {
            text.Append(": ").Append(cause.Message);
        }

        return text.ToString();
    }

    /// <summary>The project files of <paramref name="files"/>: each directory's (<c>.csproj</c> files, by directory).</summary>
    private static SortedDictionary<string, List<string>> ProjectFiles(IReadOnlyList<string> files)
    {
        var projects = new SortedDictionary<string, List<string>>(ByteOrder.Instance);
        foreach (var file in files.Where(file => file.EndsWith(".csproj", StringComparison.Ordinal)))
        {
            var directory = MsBuild.Parent(file);
            if (!projects.TryGetValue(directory, out var found))
            {
                found = [];
                projects[directory] = found;
            }

            found.Add(file);
        }

        return projects;
    }
}
