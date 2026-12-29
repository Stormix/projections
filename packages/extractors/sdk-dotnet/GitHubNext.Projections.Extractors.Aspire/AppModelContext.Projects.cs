using System.Text;
using GitHubNext.Projections.Extractors.Aspire.Lexing;
using GitHubNext.Projections.Extractors.Aspire.Model;

namespace GitHubNext.Projections.Extractors.Aspire;

/// <summary>The hosts stage's reading of AppHost projects: their files, references and directives.</summary>
public sealed partial class AppModelContext
{
    /// <summary>An AppHost in <paramref name="directory"/>: its project file, if it has one, and the projects that file references.</summary>
    private AppHost AppHostIn(HashSet<string> listed, IReadOnlyList<string> files, SortedDictionary<string, List<string>> projects, string directory)
    {
        var project = files.FirstOrDefault(file => file.EndsWith(".csproj", StringComparison.Ordinal) && MsBuild.Parent(file) == directory);
        string label;
        if (project is not null)
        {
            label = MsBuild.Basename(project);
            while (label.EndsWith(".csproj", StringComparison.Ordinal))
            {
                label = label[..^".csproj".Length];
            }
        }
        else
        {
            label = directory == "." ? "AppHost" : MsBuild.Basename(directory);
        }

        var app = new AppHost { Directory = directory, Label = label, Project = project };
        foreach (var (each, found) in projects)
        {
            if (found.Count == 1)
            {
                app.ProjectFiles[each] = found[0];
            }
        }

        if (project is not null)
        {
            var text = ReadSource(project, "An AppHost's project file can't be read: fix it");
            // The symbols its `#if`s read: what the project file, and the `Directory.Build.props` and `.targets` imported
            // around it, define.
            var texts = MsBuild.Imported(listed, directory, "Directory.Build.props", TryRead);
            texts.Add(text);
            texts.AddRange(MsBuild.Imported(listed, directory, "Directory.Build.targets", TryRead));
            app.Symbols = new Symbols(MsBuild.DefinedSymbols(texts));
            foreach (var (reference, resource) in MsBuild.References(text))
            {
                if (resource)
                {
                    AddProject(app, reference);
                }
                else
                {
                    AddReference(app, reference);
                }
            }
        }

        return app;
    }

    /// <summary>
    /// The other C# files of an AppHost's project (none for a file-based AppHost, which is one file), whose helper methods
    /// its calls are followed into: those that name a builder or resource builder type, as a helper's parameters do, or
    /// that declare an enum or extension members, which the catalogs its names come from are.
    /// </summary>
    private List<(string File, string Source)> HelperSources(
        IReadOnlyList<string> files,
        SortedDictionary<string, List<string>> projects,
        AppHost app,
        List<(string File, string Source)> read,
        Func<string, bool> excluded)
    {
        if (app.Project is null)
        {
            return [];
        }

        var prefix = app.Directory == "." ? "" : app.Directory + "/";
        var helpers = new List<(string, string)>();
        foreach (var file in files)
        {
            if (!file.EndsWith(".cs", StringComparison.Ordinal) || !file.StartsWith(prefix, StringComparison.Ordinal) || excluded(file))
            {
                continue;
            }

            // Not a project nested in the AppHost's directory.
            if (read.Any(each => each.File == file) || MsBuild.ProjectDirectory(projects, file) != app.Directory)
            {
                continue;
            }

            if (TryRead(file) is not { } source)
            {
                continue;
            }

            var names = source.Contains("IDistributedApplicationBuilder", StringComparison.Ordinal)
                || source.Contains("IResourceBuilder", StringComparison.Ordinal)
                || Declares(source, "enum", next => Characters.IsWhitespace(next))
                || Declares(source, "extension", next => next is '(' or '<');
            if (names)
            {
                helpers.Add((file, source));
            }
        }

        return helpers;
    }

    /// <summary>
    /// Whether <paramref name="source"/> has the keyword <paramref name="word"/> as a word, followed (after any whitespace,
    /// but for <c>enum</c>) by a character <paramref name="next"/> accepts.
    /// </summary>
    private static bool Declares(string source, string word, Func<int, bool> next)
    {
        var from = 0;
        while (source.IndexOf(word, from, StringComparison.Ordinal) is var at and >= 0)
        {
            from = at + word.Length;
            var before = Characters.Last(source[..at]);
            var rest = source[(at + word.Length)..];
            var following = Characters.First(word == "enum" ? rest : rest.TrimStart());
            if ((before is null || !(Characters.IsAlphanumeric(before.Value) || before == '_')) && following is { } character && next(character))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>The <c>#:project</c> directives of a file-based AppHost.</summary>
    private static void ProjectDirectives(AppHost app, string source)
    {
        foreach (var line in source.Split('\n'))
        {
            var trimmed = line.Trim();
            if (trimmed.StartsWith("#:project", StringComparison.Ordinal))
            {
                AddProject(app, trimmed["#:project".Length..].Trim());
            }
        }
    }

    /// <summary>Records a project an AppHost references without making it a resource, whose constants it may name.</summary>
    private static void AddReference(AppHost app, string reference)
    {
        var path = app.ProjectFile(Evaluator.Join(app.Directory, reference));
        var directory = path.EndsWith("proj", StringComparison.Ordinal) ? MsBuild.Parent(path) : path;
        if (!app.References.Contains(directory))
        {
            app.References.Add(directory);
        }
    }

    /// <summary>
    /// Records the <c>Projects.*</c> class Aspire generates for a referenced project: its file name with <c>_</c> for each
    /// character a C# identifier can't hold.
    /// </summary>
    private static void AddProject(AppHost app, string reference)
    {
        AddReference(app, reference);
        var path = app.ProjectFile(Evaluator.Join(app.Directory, reference));
        var file = MsBuild.Basename(path);
        var stem = file.EndsWith(".csproj", StringComparison.Ordinal) ? file[..^".csproj".Length] : file;
        var type = new StringBuilder();
        foreach (var rune in stem.EnumerateRunes())
        {
            type.Append(Characters.IsAlphanumeric(rune.Value) || rune.Value == '_' ? rune.ToString() : "_");
        }

        if (type.Length > 0 && char.IsAsciiDigit(type[0]))
        {
            type.Insert(0, '_');
        }

        app.Projects[type.ToString()] = path;
    }
}
