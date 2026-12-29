using System.Diagnostics;
using System.Globalization;
using System.Text;

namespace GitHubNext.Projections.Extractor;

/// <summary>
/// The examined revision read from Git's object store, with nothing on disk (<c>repository.mode</c> <c>git-objects</c>):
/// its tree listed with <c>git ls-tree</c> when opened, and its blobs read on demand, one at a time, by one
/// <c>git cat-file --batch</c>, as the Rust SDK reads them (packages/extractors/sdk/src/source.rs). Git runs as the runner
/// runs it: no system or global configuration, hooks, pager, filesystem monitor, replacement objects, optional locks,
/// prompts or fetching of missing objects.
/// </summary>
internal sealed class GitObjectReader : IDisposable
{
    /// <summary>A symbolic link's mode in a Git tree: listed, as Git lists it, but never read.</summary>
    private const string SymlinkMode = "120000";

    /// <summary>The fewest hexadecimal digits a full Git object ID has (SHA-1's; SHA-256's has more).</summary>
    private const int MinObjectIdDigits = 40;

    /// <summary>The tree entry modes of a file: regular, executable, symlink. A submodule's gitlink isn't one.</summary>
    private static readonly string[] FileModes = ["100644", "100755", SymlinkMode];

    private readonly string _directory;
    private readonly string _tree;
    private readonly Dictionary<string, (string Mode, string Blob)> _entries;
    private readonly Lock _lock = new();
    private Process? _batch;

    private GitObjectReader(string directory, string tree, Dictionary<string, (string Mode, string Blob)> entries)
    {
        _directory = directory;
        _tree = tree;
        _entries = entries;
    }

    ~GitObjectReader()
    {
        Stop();
    }

    /// <summary>The tree's files, repository-relative.</summary>
    public IEnumerable<string> Files => _entries.Keys;

    /// <summary>Lists <paramref name="tree"/> in the Git directory <paramref name="directory"/>.</summary>
    /// <exception cref="InvalidOperationException">Git can't list it.</exception>
    /// <exception cref="InvalidDataException">The listing isn't one Git writes.</exception>
    public static GitObjectReader Open(string directory, string tree)
    {
        if (string.IsNullOrEmpty(directory))
        {
            throw new InvalidOperationException("A git-objects request names no repository.git.directory");
        }

        if (tree.Length < MinObjectIdDigits || !tree.All(char.IsAsciiHexDigit))
        {
            throw new InvalidOperationException("repository.git.tree must be a Git object ID");
        }

        using var git = Start(directory, ["ls-tree", "-r", "-z", "--full-tree", tree]);
        var stderr = git.StandardError.ReadToEndAsync();
        using var listing = new MemoryStream();
        git.StandardOutput.BaseStream.CopyTo(listing);
        git.WaitForExit();
        if (git.ExitCode != 0)
        {
            // What Git wrote is the run's log, never the failure the extractor reports.
            Console.Error.Write(stderr.Result);
            throw new InvalidOperationException(string.Create(CultureInfo.InvariantCulture, $"git exited with exit code {git.ExitCode}"));
        }

        string text;
        try
        {
            text = new UTF8Encoding(false, throwOnInvalidBytes: true).GetString(listing.ToArray());
        }
        catch (DecoderFallbackException error)
        {
            throw new InvalidDataException("Git tree paths are not UTF-8", error);
        }

        var entries = new Dictionary<string, (string Mode, string Blob)>(StringComparer.Ordinal);
        foreach (var line in text.Split('\0', StringSplitOptions.RemoveEmptyEntries))
        {
            var tab = line.IndexOf('\t', StringComparison.Ordinal);
            var record = tab < 0 ? [] : line[..tab].Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (record.Length != 3)
            {
                throw new InvalidDataException("Invalid Git tree entry");
            }

            var name = line[(tab + 1)..];
            var (mode, kind, blob) = (record[0], record[1], record[2]);
            if (kind != "blob" || !FileModes.Contains(mode) || (OperatingSystem.IsWindows() && RepositoryPaths.WindowsReason(name) is not null))
            {
                continue;
            }

            entries[name] = (mode, blob);
        }

        return new GitObjectReader(directory, tree, entries);
    }

    /// <summary>
    /// The bytes of the regular file <paramref name="relative"/> (repository-relative), at most <paramref name="maxBytes"/>;
    /// a symbolic link is refused, as reads never follow one.
    /// </summary>
    /// <exception cref="IOException">It isn't a regular file of the tree, or can't be read, or holds more than <paramref name="maxBytes"/>.</exception>
    public byte[] Read(string relative, int maxBytes)
    {
        if (!_entries.TryGetValue(relative, out var entry))
        {
            throw new IOException($"Cannot open extractor input {relative}");
        }

        if (entry.Mode == SymlinkMode)
        {
            throw new IOException($"Not a regular file: {relative}");
        }

        try
        {
            return Blob(entry.Blob, maxBytes);
        }
        catch (Exception error) when (error is IOException or InvalidDataException or InvalidOperationException)
        {
            throw new IOException($"Cannot read extractor input {relative}: {error.Message}", error);
        }
    }

    /// <summary>Ends the <c>git cat-file --batch</c>, if one runs.</summary>
    public void Dispose()
    {
        Stop();
        GC.SuppressFinalize(this);
    }

    /// <summary>The blob <paramref name="blob"/>, from the <c>git cat-file --batch</c> this reader keeps running.</summary>
    private byte[] Blob(string blob, int maxBytes)
    {
        lock (_lock)
        {
            _batch ??= Batch();
            var input = _batch.StandardInput;
            input.Write(blob + "\n");
            input.Flush();
            var output = _batch.StandardOutput.BaseStream;
            var header = Header(output).Split(' ', StringSplitOptions.RemoveEmptyEntries);
            if (header.Length != 3 || header[0] != blob || header[1] != "blob"
                || !long.TryParse(header[2], NumberStyles.None, CultureInfo.InvariantCulture, out var size))
            {
                throw new InvalidDataException($"Git object {blob} is missing from the tree {_tree}");
            }

            if (size > maxBytes)
            {
                // Consumed, so the next read stays in step.
                Skip(output, size + 1);
                throw new IOException(string.Create(CultureInfo.InvariantCulture, $"exceeds {maxBytes} bytes"));
            }

            var bytes = new byte[size + 1];
            output.ReadExactly(bytes);
            if (bytes[^1] != '\n')
            {
                throw new InvalidDataException($"Truncated Git object {blob}");
            }

            return bytes[..^1];
        }
    }

    /// <summary>The <c>git cat-file --batch</c> that reads blob IDs from its standard input.</summary>
    private Process Batch()
    {
        var git = Start(_directory, ["cat-file", "--batch"], input: true);
        // What it writes to stderr isn't the extractor's to log: read and left.
        git.ErrorDataReceived += (_, _) => { };
        git.BeginErrorReadLine();
        return git;
    }

    /// <summary>The line <paramref name="output"/> writes next, without its newline.</summary>
    private static string Header(Stream output)
    {
        var line = new List<byte>();
        while (true)
        {
            var next = output.ReadByte();
            if (next < 0)
            {
                throw new EndOfStreamException("git cat-file ended");
            }

            if (next == '\n')
            {
                return Encoding.UTF8.GetString([.. line]);
            }

            line.Add((byte)next);
        }
    }

    /// <summary>Reads and drops <paramref name="count"/> bytes of <paramref name="output"/>.</summary>
    private static void Skip(Stream output, long count)
    {
        var buffer = new byte[Math.Min(count, 81920)];
        while (count > 0)
        {
            var read = output.Read(buffer, 0, (int)Math.Min(count, buffer.Length));
            if (read <= 0)
            {
                throw new EndOfStreamException("git cat-file ended");
            }

            count -= read;
        }
    }

    /// <summary>Git with <paramref name="arguments"/>, configured as the runner configures it, its output read here.</summary>
    private static Process Start(string directory, string[] arguments, bool input = false)
    {
        var start = new ProcessStartInfo("git")
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            RedirectStandardInput = input,
            StandardInputEncoding = input ? new UTF8Encoding(false) : null,
            UseShellExecute = false,
        };
        foreach (var argument in (string[])["--git-dir", directory, "--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", .. arguments])
        {
            start.ArgumentList.Add(argument);
        }

        start.Environment["GIT_CONFIG_NOSYSTEM"] = "1";
        start.Environment["GIT_CONFIG_GLOBAL"] = OperatingSystem.IsWindows() ? "NUL" : "/dev/null";
        start.Environment["GIT_NO_REPLACE_OBJECTS"] = "1";
        start.Environment["GIT_OPTIONAL_LOCKS"] = "0";
        start.Environment["GIT_TERMINAL_PROMPT"] = "0";
        start.Environment["GIT_NO_LAZY_FETCH"] = "1";
        try
        {
            return Process.Start(start) ?? throw new InvalidOperationException("Could not start git, which reading the revision needs");
        }
        catch (System.ComponentModel.Win32Exception error)
        {
            throw new InvalidOperationException("Could not start git, which reading the revision needs", error);
        }
    }

    private void Stop()
    {
        var batch = Interlocked.Exchange(ref _batch, null);
        if (batch is null)
        {
            return;
        }

        try
        {
            batch.StandardInput.Close();
            batch.Kill();
            batch.WaitForExit();
        }
        catch (Exception error) when (error is InvalidOperationException or IOException or System.ComponentModel.Win32Exception)
        {
            // Already ended.
        }
        finally
        {
            batch.Dispose();
        }
    }
}
