using System.Text;

namespace GitHubNext.Projections.Extractor;

public sealed partial class Request
{
    /// <summary>The revision's own files, once listed.</summary>
    private HashSet<string>? revisionFiles;

    /// <summary>
    /// <paramref name="relative" />, a path in the project, as a repository-relative <c>/</c>-separated path: <c>..</c>
    /// may leave the project, but never the repository.
    /// </summary>
    /// <exception cref="ExtractorInputException">The path leaves the repository.</exception>
    public string RepositoryPath(string relative) => RepositoryPaths.Join(ProjectOfRevision(), relative);

    /// <summary>
    /// Where <paramref name="relative" />, a path in the project, is on disk: in the revision's directory, reached
    /// through directories alone, never a symlink, and existing unless <paramref name="allowMissing" />. Use it for a
    /// directory to run a tool in; read files with <see cref="ReadBytes" /> or <see cref="ReadText" />.
    /// </summary>
    /// <exception cref="ExtractorInputException">The path leaves the repository, traverses a symlink, or doesn't exist.</exception>
    /// <exception cref="InvalidOperationException">The request has no <c>repository.root</c>.</exception>
    public string ResolvePath(string relative, bool allowMissing = false) =>
        RepositoryPaths.Resolve(RevisionRoot(), RepositoryPath(relative), allowFinalSymlink: false, allowMissing);

    /// <summary>
    /// The bytes of <paramref name="relative" />, a file of the revision (a path in the project), at most
    /// <paramref name="maxBytes" />. It is never read through a symlink, and only when it is one of the revision's own
    /// files: within the declared scope, and among its files (a file Git ignores in a checkout isn't one).
    /// </summary>
    /// <exception cref="ExtractorInputException">The path is refused, saying why.</exception>
    /// <exception cref="IOException">The file can't be read, or holds more than <paramref name="maxBytes" />.</exception>
    /// <exception cref="InvalidOperationException">The request has no <c>repository.root</c>.</exception>
    public byte[] ReadBytes(string relative, int maxBytes = RepositoryPaths.MaxReadBytes)
    {
        var normalized = ReadableInScope(relative);
        var objects = Repository.Mode == GitObjectsMode;
        if (!objects)
        {
            // A symlink is refused before the listing is read, so the refusal says why; Git objects refuse one when read.
            _ = RepositoryPaths.Resolve(RevisionRoot(), normalized);
        }

        if (!RevisionFiles().Contains(normalized))
        {
            throw new ExtractorInputException(
                $"{normalized} is not a file of the examined revision (it doesn't exist, or Git ignores it)", relative);
        }

        if (objects)
        {
            return GitObjects().Read(normalized, maxBytes);
        }

        // The checked path is opened from the revision's root down, so no component swapped for a symlink meanwhile is
        // followed.
        return RepositoryPaths.ReadFileBeneath(RevisionRoot(), normalized, maxBytes);
    }

    /// <summary>The <c>repository.mode</c> in which the runner gives a commit as Git objects, with nothing on disk.</summary>
    private const string GitObjectsMode = "git-objects";

    /// <summary>The examined commit's Git objects, in <c>git-objects</c> mode, opened once.</summary>
    private GitObjectReader? gitObjects;

    /// <summary>The examined commit's Git objects (<see cref="Repository.Git"/>), opened when first read.</summary>
    /// <exception cref="InvalidOperationException">The request names no Git objects, or Git can't list them.</exception>
    private GitObjectReader GitObjects()
    {
        lock (_objectsLock)
        {
            if (gitObjects is null)
            {
                var git = Repository.Git ?? throw new InvalidOperationException("A git-objects request names no repository.git");
                gitObjects = GitObjectReader.Open(git.Directory, git.Tree);
            }

            return gitObjects;
        }
    }

    /// <summary>Held while the request opens its Git objects, so readers asking at once share one.</summary>
    private readonly Lock _objectsLock = new();

    /// <summary>
    /// <paramref name="relative" />, a UTF-8 file of the revision (a path in the project, at most
    /// <see cref="RepositoryPaths.MaxReadBytes" />), read as <see cref="ReadBytes" /> reads it. A leading byte order
    /// mark is kept.
    /// </summary>
    /// <exception cref="ExtractorInputException">The path is refused, saying why.</exception>
    /// <exception cref="IOException">The file can't be read, is too large, or isn't UTF-8.</exception>
    /// <exception cref="InvalidOperationException">The request has no <c>repository.root</c>.</exception>
    public string ReadText(string relative)
    {
        var bytes = ReadBytes(relative);
        try
        {
            return StrictUtf8.GetString(bytes);
        }
        catch (DecoderFallbackException error)
        {
            throw new IOException($"Cannot read UTF-8 extractor input {relative}", error);
        }
    }

    /// <summary>UTF-8 that refuses invalid bytes rather than replacing them.</summary>
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    /// <summary>The examined revision's root directory, absolute (<see cref="RepositoryRoot"/>).</summary>
    private string RevisionRoot()
    {
        var root = RepositoryRoot;
        if (!System.IO.Path.IsPathFullyQualified(root))
        {
            throw new InvalidOperationException($"The extractor request's repository.root must be absolute, not {root}");
        }

        return System.IO.Path.GetFullPath(root);
    }

    /// <summary>The definition's project (<see cref="Project"/>).</summary>
    private string ProjectOfRevision() => Project;

    /// <summary>
    /// The repository-relative path of <paramref name="relative" /> (in the project), when it is one of the revision's
    /// files the extractor may read: within the declared scope.
    /// </summary>
    private string ReadableInScope(string relative)
    {
        var normalized = RepositoryPath(relative);
        if (Repository.Scope is { } scope)
        {
            var paths = scope.Select(RepositoryPaths.Normalize).ToList();
            if (!paths.Any(path => normalized == path || normalized.StartsWith(path + "/", StringComparison.Ordinal)))
            {
                throw new ExtractorInputException(
                    $"The extractor read {normalized}, outside its declared scope ({string.Join(", ", paths)}); declare it in the definition's scope",
                    relative);
            }
        }

        return normalized;
    }

    /// <summary>
    /// The revision's own files, repository-relative, with the build outputs the definition declares: what
    /// <see cref="Files"/> lists, before it narrows them to the project and the scope.
    /// </summary>
    private HashSet<string> RevisionFiles()
    {
        if (revisionFiles is { } files)
        {
            return files;
        }

        var listed = new HashSet<string>(Own(), StringComparer.Ordinal);
        listed.UnionWith((Repository.BuildOutputs ?? []).Select(RepositoryPaths.Normalize));
        return revisionFiles = listed;
    }
}
