using System.Diagnostics;
using System.Text;
using System.Text.Json;

namespace GitHubNext.Projections.Extractor;

public sealed partial class Request
{
    private IReadOnlyList<string>? _files;

    /// <summary>
    /// The project's files in the examined revision: project-relative, <c>/</c>-separated and in byte order, only those
    /// in <c>repository.scope</c> when it declares one. They are the revision's own files, what Git lists for it (a
    /// commit's tree; in the working tree, tracked files and untracked ones it doesn't ignore), and the build output the
    /// definition declares (<c>repository.buildOutputs</c>), even where Git ignores it. The runner lists them before any
    /// prepare step runs (<c>repository.files</c>), so they are the same in every workspace mode, and installed
    /// dependencies and generated files are never among them, though they stay on disk to read by path. List the
    /// revision's files with this rather than walking <see cref="Root"/> or running <c>git ls-files</c> yourself, which
    /// fails in a copy.
    /// </summary>
    public IReadOnlyList<string> Files()
    {
        // Listed from the repository's root, so a revision from before a nested project existed has no files in it.
        var names = new List<string>(Own());
        names.AddRange(Repository.BuildOutputs ?? []);
        var prefix = Project.Length == 0 ? "" : Project + "/";
        return [.. names
            .Where(path => path.StartsWith(prefix, StringComparison.Ordinal) && InScope(path))
            .Select(path => path[prefix.Length..])
            .Distinct(StringComparer.Ordinal)
            .Order(ByteOrder.Instance)];
    }

    /// <summary><see cref="Files"/>, listed once for the subject checks.</summary>
    private IReadOnlyList<string> Listing() => _files ??= Files();

    /// <summary>Whether a repository-relative <paramref name="path"/> is within the declared scope, when there is one.</summary>
    private bool InScope(string path) =>
        Repository.Scope is not { } scope
        || scope.Any(entry => path == entry || path.StartsWith(entry + "/", StringComparison.Ordinal));

    /// <summary>The revision's own files: the runner's listing, else the commit's tree, a copy walked or what Git lists.</summary>
    private IEnumerable<string> Own()
    {
        if (Repository.Files?.File is { } listing)
        {
            return Listed(listing);
        }

        if (Repository.Git is not null)
        {
            return GitObjects().Files;
        }

        var root = RepositoryRoot;
        return Repository.Mode == "materialized" ? Walk(root, "") : GitListed(root);
    }

    /// <summary>The revision's files the runner listed in <paramref name="file"/>: a JSON array of paths.</summary>
    private static List<string> Listed(string file)
    {
        List<string>? names = null;
        try
        {
            names = JsonSerializer.Deserialize<List<string>>(SharedFile.ReadAllBytes(file));
        }
        catch (JsonException)
        {
            // Reported below, as for any other listing that isn't an array of paths.
        }

        if (names is null || names.Contains(null!))
        {
            throw new FormatException(Messages.Say(Messages.FileListNotPaths, ("file", file)));
        }

        return names;
    }

    /// <summary>Files and symlinks under <paramref name="directory"/>, <c>/</c>-separated, without following symlinked directories.</summary>
    private static IEnumerable<string> Walk(string directory, string prefix)
    {
        foreach (var entry in new DirectoryInfo(directory).EnumerateFileSystemInfos())
        {
            var name = prefix + entry.Name;
            var linked = entry.LinkTarget is not null;
            if (entry is DirectoryInfo && !linked)
            {
                foreach (var nested in Walk(entry.FullName, name + "/"))
                {
                    yield return nested;
                }
            }
            else if (entry is FileInfo || linked)
            {
                yield return name;
            }
        }
    }

    /// <summary>What Git lists in the checkout <paramref name="directory"/>: tracked files that are still there, and untracked ones it doesn't ignore.</summary>
    private static IEnumerable<string> GitListed(string directory)
    {
        var listed = GitNames(directory, ["-c", "core.fsmonitor=false", "ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
        // A tracked file deleted from the working tree is listed too, and a nested repository as `name/`.
        return listed.Where(name => !name.EndsWith('/') && IsFileOrLink(Path.Combine(directory, name)));
    }

    private static bool IsFileOrLink(string path)
    {
        var info = new FileInfo(path);
        return info.Exists || info.LinkTarget is not null;
    }

    /// <summary>The NUL-separated names Git writes for <paramref name="arguments"/>, run in <paramref name="directory"/>.</summary>
    private static string[] GitNames(string directory, string[] arguments)
    {
        var start = new ProcessStartInfo("git")
        {
            WorkingDirectory = directory,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            StandardOutputEncoding = Encoding.UTF8,
        };
        foreach (var argument in arguments)
        {
            start.ArgumentList.Add(argument);
        }

        using var git = Process.Start(start) ?? throw new InvalidOperationException("Git didn't start");
        var stderr = git.StandardError.ReadToEndAsync();
        var output = git.StandardOutput.ReadToEnd();
        git.WaitForExit();
        if (git.ExitCode != 0)
        {
            throw new InvalidOperationException($"git {string.Join(' ', arguments)} failed in {directory}: {stderr.Result.Trim()}");
        }

        return output.Split('\0', StringSplitOptions.RemoveEmptyEntries);
    }
}
