using System.Text;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>
/// What an AppHost's project files say: the projects they reference, the symbols they define, and whether a project is a
/// test project, whose throwaway <c>DistributedApplication</c>s (a fixture's) aren't the application's AppHost.
/// </summary>
internal static class MsBuild
{
    /// <summary>Directory names that hold tests, and the last <c>.</c>-separated word of a test project's directory (<c>Shop.AppHost.UnitTests</c>).</summary>
    private static readonly string[] TestDirectories = ["test", "tests", "unittests", "integrationtests", "functionaltests", "e2etests"];

    /// <summary>Packages and SDKs only a test project references: a test SDK, a test framework, or Aspire's testing builder.</summary>
    private static readonly string[] TestPackages =
    [
        "Microsoft.NET.Test.Sdk", "MSTest.Sdk", "MSTest", "MSTest.TestFramework", "xunit", "xunit.v3", "xunit.core", "NUnit", "TUnit",
        "Aspire.Hosting.Testing",
    ];

    /// <summary>The directory of <paramref name="file"/> (<c>.</c> for one at the root), as the Rust SDK's <c>parent</c> says it.</summary>
    public static string Parent(string file)
    {
        var slash = file.LastIndexOf('/');
        return slash <= 0 ? "." : file[..slash];
    }

    /// <summary>The last segment of <paramref name="file"/>.</summary>
    public static string Basename(string file) => file[(file.LastIndexOf('/') + 1)..];

    /// <summary>Whether <paramref name="file"/> is under a directory of tests (<c>tests/</c>, <c>Shop.AppHost.Tests/</c>).</summary>
    public static bool InTestDirectory(string file)
    {
        var segments = file.Split('/');
        return segments.Take(segments.Length - 1).Any(segment =>
        {
            var lower = Characters.AsciiLowercase(segment);
            var last = lower[(lower.LastIndexOf('.') + 1)..];
            return TestDirectories.Contains(lower) || (lower.Contains('.', StringComparison.Ordinal) && TestDirectories.Contains(last));
        });
    }

    /// <summary>The directory of the nearest project file at or above <paramref name="file"/>'s, among <paramref name="projects"/> by directory; <c>.</c> when none is.</summary>
    public static string ProjectDirectory(SortedDictionary<string, List<string>> projects, string file)
    {
        var directory = Parent(file);
        while (true)
        {
            if (projects.ContainsKey(directory))
            {
                return directory;
            }

            if (directory is "." or "")
            {
                return ".";
            }

            directory = Parent(directory);
        }
    }

    /// <summary>
    /// Whether the project <paramref name="file"/> belongs to (the nearest project file at or above its directory) is a test
    /// project: it sets <c>IsTestProject</c>, or references a test SDK or framework. <paramref name="known"/> remembers
    /// each project file's answer.
    /// </summary>
    public static bool InTestProject(Func<string, string?> read, SortedDictionary<string, List<string>> projects, string file, Dictionary<string, bool> known)
    {
        if (!projects.TryGetValue(ProjectDirectory(projects, file), out var found))
        {
            return false;
        }

        return found.Any(project =>
        {
            if (!known.TryGetValue(project, out var test))
            {
                test = read(project) is { } text && TestProject(text);
                known[project] = test;
            }

            return test;
        });
    }

    /// <summary>Whether a project file's text is a test project's.</summary>
    public static bool TestProject(string text)
    {
        text = WithoutComments(text);
        var set = text.Split("<IsTestProject>").Skip(1).Any(rest => rest.Split('<')[0].Trim() is var value && Characters.EqualsIgnoringAsciiCase(value, "true"));
        bool Named(string name) => TestPackages.Any(package => Characters.EqualsIgnoringAsciiCase(name.Trim(), package));
        // `<Project Sdk="MSTest.Sdk/3.6.0">`, or `<Sdk Name="MSTest.Sdk" />`.
        var sdk = Elements(text, "Project").Select(attributes => Attribute(attributes, "Sdk")).OfType<string>()
            .Concat(Elements(text, "Sdk").Select(attributes => Attribute(attributes, "Name")).OfType<string>())
            .Any(value => value.Split(';').Any(each => Named(each.Split('/')[0])));
        var package = Elements(text, "PackageReference").Select(attributes => Attribute(attributes, "Include")).OfType<string>().Any(Named);
        return set || sdk || package;
    }

    /// <summary>The attributes of each <c>&lt;name …&gt;</c> element of an MSBuild file, as written.</summary>
    public static List<string> Elements(string text, string name)
    {
        var open = "<" + name;
        var found = new List<string>();
        var from = 0;
        while (true)
        {
            var at = text.IndexOf(open, from, StringComparison.Ordinal);
            if (at < 0)
            {
                return found;
            }

            from = at + open.Length;
            var rest = text[from..];
            // `<ProjectReference` isn't `<Project`.
            if (Characters.First(rest) is { } next && (Characters.IsWhitespace(next) || next == '>' || next == '/'))
            {
                var end = rest.IndexOf('>', StringComparison.Ordinal);
                if (end >= 0)
                {
                    found.Add(rest[..end]);
                }
            }
        }
    }

    /// <summary>The value of attribute <paramref name="name"/> among an element's <paramref name="attributes"/>.</summary>
    public static string? Attribute(string attributes, string name)
    {
        var rest = attributes;
        while (true)
        {
            var at = rest.IndexOf(name, StringComparison.Ordinal);
            if (at < 0)
            {
                return null;
            }

            var before = Characters.Last(rest[..at]);
            var after = rest[(at + name.Length)..].TrimStart();
            if ((before is null || Characters.IsWhitespace(before.Value)) && after.StartsWith('='))
            {
                var value = after[1..].TrimStart();
                if (value.Length == 0 || (value[0] != '"' && value[0] != '\''))
                {
                    return null;
                }

                var quote = value[0];
                value = value[1..];
                var end = value.IndexOf(quote, StringComparison.Ordinal);
                return end < 0 ? null : value[..end];
            }

            rest = rest[(at + name.Length)..];
        }
    }

    /// <summary>An MSBuild file's text without its <c>&lt;!-- … --&gt;</c> comments, which declare nothing.</summary>
    public static string WithoutComments(string text)
    {
        var kept = new StringBuilder(text.Length);
        var rest = text;
        while (rest.IndexOf("<!--", StringComparison.Ordinal) is var start and >= 0)
        {
            kept.Append(rest, 0, start);
            var end = rest.IndexOf("-->", start + 4, StringComparison.Ordinal);
            rest = end < 0 ? "" : rest[(end + 3)..];
        }

        kept.Append(rest);
        return kept.ToString();
    }

    /// <summary>
    /// The <paramref name="name"/> files (<c>Directory.Build.props</c>) MSBuild imports into a project in
    /// <paramref name="directory"/>, among <paramref name="files"/>, outermost first: the nearest at or above it, and each
    /// further one above that the one below it imports.
    /// </summary>
    public static List<string> Imported(IReadOnlyCollection<string> files, string directory, string name, Func<string, string?> read)
    {
        var found = new List<string>();
        var from = (string?)directory;
        while (from is { } start)
        {
            from = null;
            var at = start;
            string? file;
            while (true)
            {
                var candidate = at is "." or "" ? name : $"{at}/{name}";
                if (files.Contains(candidate))
                {
                    file = candidate;
                    break;
                }

                if (at is "." or "")
                {
                    file = null;
                    break;
                }

                at = Parent(at);
            }

            if (file is null || read(file) is not { } contents)
            {
                break;
            }

            var text = WithoutComments(contents);
            // Only an import no condition applies to is certain.
            var continues = Elements(text, "Import").Any(attributes => attributes.Contains(name, StringComparison.Ordinal) && !attributes.Contains("Condition", StringComparison.Ordinal));
            if (at is not ("." or "") && continues)
            {
                from = Parent(at);
            }

            found.Add(text);
        }

        found.Reverse();
        return found;
    }

    /// <summary>
    /// The conditional compilation symbols MSBuild files define, in import order: each <c>&lt;DefineConstants&gt;</c> that
    /// no condition (its own, its property group's or a <c>&lt;Choose&gt;</c>'s) applies to, outside a target, adding to
    /// the earlier ones when it names <c>$(DefineConstants)</c> and replacing them otherwise.
    /// </summary>
    public static List<string> DefinedSymbols(IEnumerable<string> texts)
    {
        var symbols = new List<string>();
        foreach (var source in texts)
        {
            var text = WithoutElements(WithoutElements(WithoutComments(source), "Choose"), "Target");
            foreach (var group in text.Split("<PropertyGroup").Skip(1))
            {
                var openEnd = group.IndexOf('>', StringComparison.Ordinal);
                if (openEnd < 0 || group[..openEnd].Contains("Condition", StringComparison.Ordinal))
                {
                    continue;
                }

                var body = group[openEnd..].Split("</PropertyGroup")[0];
                foreach (var element in body.Split("<DefineConstants").Skip(1))
                {
                    var end = element.IndexOf('>', StringComparison.Ordinal);
                    if (end < 0 || element[..end].Contains("Condition", StringComparison.Ordinal))
                    {
                        continue;
                    }

                    // `<DefineConstants />` sets none.
                    var value = element[..end].EndsWith('/') ? "" : element[(end + 1)..].Split('<')[0];
                    if (!value.Contains("$(DefineConstants)", StringComparison.Ordinal))
                    {
                        symbols.Clear();
                    }

                    foreach (var symbol in value.Split([';', ',']).Select(each => each.Trim()))
                    {
                        if (symbol.Length > 0 && !symbol.Contains("$(", StringComparison.Ordinal) && !symbols.Contains(symbol))
                        {
                            symbols.Add(symbol);
                        }
                    }
                }
            }
        }

        return symbols;
    }

    /// <summary>An MSBuild file's text without its <paramref name="name"/> elements (<c>&lt;Choose&gt;…&lt;/Choose&gt;</c>), nested ones included.</summary>
    private static string WithoutElements(string text, string name)
    {
        var (open, close) = ("<" + name, "</" + name);
        var kept = new StringBuilder(text.Length);
        var rest = text;
        while (rest.IndexOf(open, StringComparison.Ordinal) is var start and >= 0)
        {
            var after = rest[(start + open.Length)..];
            if (!(Characters.First(after) is { } next && (Characters.IsWhitespace(next) || next == '>')))
            {
                kept.Append(rest, 0, start + open.Length);
                rest = after;
                continue;
            }

            kept.Append(rest, 0, start);
            // A self-closing element (`<Target Name="BeforeBuild" />`) has no close.
            var tagClose = after.IndexOf('>', StringComparison.Ordinal);
            var tagEnd = tagClose < 0 ? rest.Length : start + open.Length + tagClose + 1;
            if (rest[..tagEnd].EndsWith("/>", StringComparison.Ordinal))
            {
                rest = rest[tagEnd..];
                continue;
            }

            // The matching close, past any nested element of the same name.
            var depth = 1;
            var at = start + open.Length;
            while (true)
            {
                var nextOpen = rest.IndexOf(open, at, StringComparison.Ordinal);
                var nextClose = rest.IndexOf(close, at, StringComparison.Ordinal);
                if (nextClose < 0)
                {
                    at = rest.Length;
                    break;
                }

                if (nextOpen >= 0 && nextOpen < nextClose)
                {
                    depth++;
                    at = nextOpen + open.Length;
                }
                else
                {
                    depth--;
                    var closeEnd = rest.IndexOf('>', nextClose);
                    at = closeEnd < 0 ? rest.Length : closeEnd + 1;
                    if (depth == 0)
                    {
                        break;
                    }
                }
            }

            rest = rest[at..];
        }

        kept.Append(rest);
        return kept.ToString();
    }

    /// <summary>
    /// The <c>Include</c> of each <c>&lt;ProjectReference&gt;</c> of a project file, and whether it makes a project
    /// resource type of it (it doesn't with <c>IsAspireProjectResource="false"</c>).
    /// </summary>
    public static List<(string Include, bool Resource)> References(string project) =>
        [.. Elements(WithoutComments(project), "ProjectReference")
            .Select(attributes => (Include: Attribute(attributes, "Include"), Resource: !attributes.Contains("IsAspireProjectResource=\"false\"", StringComparison.Ordinal)))
            .Where(reference => reference.Include is not null)
            .Select(reference => (reference.Include!, reference.Resource))];
}
