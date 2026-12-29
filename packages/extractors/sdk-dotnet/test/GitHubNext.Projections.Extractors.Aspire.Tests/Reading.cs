using GitHubNext.Projections.Extractor;
using GitHubNext.Projections.Extractors.Aspire;

namespace GitHubNext.Projections.Extractors.Tests.Aspire;

/// <summary>Reads AppHosts as the hosts and evaluate stages do, through the library's public context.</summary>
internal static class Reading
{
    /// <summary>A request over no files: the evaluate stage reads only the sources its hosts hold.</summary>
    private static readonly Lazy<Request> Empty = new(() => GoldenTests.Request(Path.GetTempPath(), []));

    /// <summary>
    /// Evaluates <paramref name="source"/>, the file <paramref name="file"/>, into <paramref name="app"/> with its kinds,
    /// with <paramref name="others"/> as the helper sources it may call into.
    /// </summary>
    internal static void Evaluate(AppHost app, string file, string source, IReadOnlyList<(string File, string Source)>? others = null)
    {
        var context = new AppModelContext(Empty.Value);
        context.Hosts.Add(new Host { App = app, Sources = [(file, source)], Helpers = others ?? [] });
        context.Evaluate(app.Kinds);
    }

    /// <summary>
    /// The AppHosts a revision of <paramref name="files"/> (each path's text) holds, found and evaluated as the built-in
    /// does: with their projects' symbols, the constants their names may be and their helper files, among the C# files
    /// <paramref name="include"/> selects (every one when none).
    /// </summary>
    internal static List<AppHost> Hosts(IReadOnlyDictionary<string, string> files, bool tests = false, IReadOnlyList<string>? include = null)
    {
        var root = Directory.CreateTempSubdirectory("aspire-reader-");
        try
        {
            foreach (var (path, text) in files)
            {
                var file = Path.Combine(root.FullName, path);
                Directory.CreateDirectory(Path.GetDirectoryName(file)!);
                File.WriteAllText(file, text);
            }

            var context = new AppModelContext(GoldenTests.Request(root.FullName, []));
            context.FindHosts(include ?? [], [], tests);
            context.Evaluate(Kinds.Aspire());
            return [.. context.Hosts.Select(host => host.App)];
        }
        finally
        {
            root.Delete(recursive: true);
        }
    }

    /// <summary>The one AppHost a revision of <paramref name="files"/> holds, as <see cref="Hosts"/> reads it.</summary>
    internal static AppHost Host(IReadOnlyDictionary<string, string> files) => Assert.Single(Hosts(files));

    /// <summary>An AppHost project's file, with <paramref name="content"/> inside its <c>Project</c> element.</summary>
    internal static string AppHostProject(string content = "") => $"<Project Sdk=\"Aspire.AppHost.Sdk/13.0.0\">{content}</Project>";
}
