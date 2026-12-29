using System.Text;
using System.Text.Json;

namespace GitHubNext.Projections.Extractor.Tests;

public sealed class PathsTests : IDisposable
{
    private readonly string root = Directory.CreateTempSubdirectory("projections-paths-").FullName;

    public void Dispose()
    {
        // Windows won't delete a read-only file, as git writes its objects; a junction, which isn't, the tests remove first.
        var files = new EnumerationOptions { RecurseSubdirectories = true, AttributesToSkip = FileAttributes.ReparsePoint };
        foreach (var file in Directory.EnumerateFiles(root, "*", files))
        {
            File.SetAttributes(file, FileAttributes.Normal);
        }

        Directory.Delete(root, recursive: true);
    }

    /// <summary>
    /// Removes the junction <paramref name="path" /> as a link: a recursive delete removes it too but then throws, as it
    /// first tries to unmount it as a volume.
    /// </summary>
    private static void RemoveJunction(string path)
    {
        if (Directory.Exists(path) && File.GetAttributes(path).HasFlag(FileAttributes.ReparsePoint))
        {
            Directory.Delete(path);
        }
    }

    [Theory]
    [InlineData("packages/app", "src/./index.ts", "packages/app/src/index.ts")]
    [InlineData("packages/app", "../shared/x.ts", "packages/shared/x.ts")]
    [InlineData("packages/app", "../..", "")]
    [InlineData("", "a//b/", "a/b")]
    public void AProjectsPathIsJoinedLexically(string project, string relative, string expected) =>
        Assert.Equal(expected, RepositoryPaths.Join(project, relative));

    [Theory]
    [InlineData("packages/app", "../../../x")]
    [InlineData("", "/etc/passwd")]
    [InlineData("", "a\0b")]
    public void APathNeverLeavesTheRepository(string project, string relative)
    {
        var refused = Assert.Throws<ExtractorInputException>(() => RepositoryPaths.Join(project, relative));
        Assert.Equal($"Path must stay within the repository: {relative}", refused.Message);
        Assert.Equal(relative, refused.Path);
    }

    [Theory]
    [InlineData("src/index.ts", null)]
    [InlineData("src/a:b.ts", "Windows doesn't allow ':' in file names")]
    [InlineData("a\u001bb", "Windows doesn't allow '\\u{1b}' in file names")]
    [InlineData("notes./a.txt", "Windows drops a trailing dot or space from file names")]
    [InlineData("src/Aux.tar.gz", "Aux is a reserved device name on Windows")]
    [InlineData("COM²", "COM² is a reserved device name on Windows")]
    [InlineData("COM10", null)]
    public void WindowsSaysWhyItCantCreateAName(string name, string? reason) =>
        Assert.Equal(reason, RepositoryPaths.WindowsReason(name));

    [Fact]
    public void AProjectsFileIsReadFromTheRevision()
    {
        Write("packages/app/src/a.txt", "café\n");
        Write("packages/shared/b.txt", "shared");
        var request = Request("""{"project": "packages/app"}""");

        Assert.Equal("café\n", request.ReadText("src/./a.txt"));
        Assert.Equal("shared"u8.ToArray(), request.ReadBytes("../shared/b.txt"));
        Assert.Equal(Path.Join(root, "packages", "app", "src"), request.ResolvePath("src"));
    }

    [Fact]
    public void ANamedPipeIsNotReadAsAFile()
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }

        // Opened without waiting for a writer, it is refused rather than read as empty.
        using (var mkfifo = System.Diagnostics.Process.Start("mkfifo", Path.Join(root, "pipe")))
        {
            mkfifo.WaitForExit();
        }

        Assert.Throws<IOException>(() => RepositoryPaths.ReadFile(Path.Join(root, "pipe"), 100));
        Assert.Throws<IOException>(() => Request("{}").ReadBytes("pipe"));
    }

    [Fact]
    public void ARegularFilesLengthIsReadWithoutFollowingASymlinkOrWaitingOnAPipe()
    {
        Write("results.json", new string('x', 42));
        Directory.CreateDirectory(Path.Join(root, "folder"));

        Assert.Equal(42, RepositoryPaths.RegularFileLength(Path.Join(root, "results.json")));
        Assert.Null(RepositoryPaths.RegularFileLength(Path.Join(root, "results.json") + "\0/missing"));
        Assert.Null(RepositoryPaths.RegularFileLength(Path.Join(root, "folder")));
        Assert.Null(RepositoryPaths.RegularFileLength(Path.Join(root, "missing.json")));
        if (!OperatingSystem.IsWindows())
        {
            using (var mkfifo = System.Diagnostics.Process.Start("mkfifo", Path.Join(root, "pipe")))
            {
                mkfifo.WaitForExit();
            }

            Assert.Null(RepositoryPaths.RegularFileLength(Path.Join(root, "pipe")));
        }

        // Last: a system that doesn't let the tests create symlinks skips the rest.
        Symlink("link.json", Path.Join(root, "results.json"));
        Assert.Null(RepositoryPaths.RegularFileLength(Path.Join(root, "link.json")));
    }

    [Fact]
    public void AFileIsReadWithinItsBound()
    {
        Write("big.txt", new string('x', 100));
        var request = Request("{}");

        Assert.Equal(100, request.ReadBytes("big.txt", maxBytes: 100).Length);
        Assert.Throws<IOException>(() => request.ReadBytes("big.txt", maxBytes: 99));
    }

    [Fact]
    public void TextThatIsNotUtf8IsRefused()
    {
        File.WriteAllBytes(Path.Join(root, "latin1.txt"), [0x63, 0x61, 0x66, 0xe9]);

        var refused = Assert.Throws<IOException>(() => Request("{}").ReadText("latin1.txt"));
        Assert.Equal("Cannot read UTF-8 extractor input latin1.txt", refused.Message);
    }

    [Fact]
    public void ASymlinkIsNeverTraversed()
    {
        Write("real/a.txt", "a");
        Symlink("link", "real");
        var request = Request("{}");

        var refused = Assert.Throws<ExtractorInputException>(() => request.ReadText("link/a.txt"));
        Assert.Equal("Extractor input may not traverse symlinks: link/a.txt", refused.Message);
        Assert.Throws<ExtractorInputException>(() => request.ReadText("link"));
        Assert.Equal(Path.Join(root, "link"), RepositoryPaths.Resolve(root, "link", allowFinalSymlink: true));
    }

    [Fact]
    public void AFileIsOpenedWithoutFollowingASymlinkSwappedInForIt()
    {
        Write("real.txt", "a");
        Symlink("swapped.txt", "real.txt");

        using (NoFollow.OpenRead(Path.Join(root, "real.txt")))
        {
        }

        Assert.Throws<IOException>(() => NoFollow.OpenRead(Path.Join(root, "swapped.txt")));
        // A directory opens on Unix and is refused as one; Windows refuses to open it at all.
        Assert.Throws<IOException>(() => NoFollow.OpenRead(root));
    }

    [Fact]
    public void AFileIsOpenedBeneathTheRootWithoutFollowingASymlinkedDirectory()
    {
        Write("real/nested/a.txt", "a");
        Symlink("swapped", "real");

        using (NoFollow.OpenBeneath(root, "real/nested/a.txt"))
        {
        }

        // As if `swapped` had become a symlink after the path was checked: it is never followed.
        Assert.Throws<IOException>(() => NoFollow.OpenBeneath(root, "swapped/nested/a.txt"));
        Assert.Throws<IOException>(() => NoFollow.OpenBeneath(root, "real/nested"));
    }

    [Fact]
    public void ADirectoryAtTheEndOfAPathBeneathTheRootIsNotARegularFile()
    {
        Write("real/nested/a.txt", "a");

        var refused = Assert.Throws<IOException>(() => NoFollow.OpenBeneath(root, "real/nested"));
        Assert.Equal($"Not a regular file: {Path.Join(root, "real", "nested")}", refused.Message);
    }

    [Fact]
    public void AFileIsNeverReadThroughAJunctionOutOfTheRoot()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Junctions are Windows'");
        var outside = Directory.CreateTempSubdirectory("projections-outside-").FullName;
        try
        {
            File.WriteAllText(Path.Join(outside, "secret.txt"), "outside");
            Write("real/a.txt", "a");
            // A junction needs no privilege to create, unlike a symlink.
            var start = new System.Diagnostics.ProcessStartInfo("cmd") { RedirectStandardOutput = true, RedirectStandardError = true };
            start.ArgumentList.Add("/c");
            start.ArgumentList.Add("mklink");
            start.ArgumentList.Add("/J");
            start.ArgumentList.Add(Path.Join(root, "real", "junction"));
            start.ArgumentList.Add(outside);
            using (var mklink = System.Diagnostics.Process.Start(start)!)
            {
                mklink.WaitForExit();
                Assert.Equal(0, mklink.ExitCode);
            }

            Assert.Equal("outside", File.ReadAllText(Path.Join(root, "real", "junction", "secret.txt")));

            // A junction in the middle of the path is refused, never followed.
            var refused = Assert.Throws<IOException>(() => NoFollow.OpenBeneath(root, "real/junction/secret.txt"));
            Assert.Equal(
                $"Cannot open {Path.Join(root, "real", "junction", "secret.txt")}: {Path.Join(root, "real", "junction")} is a symlink or not a directory",
                refused.Message);
            Assert.Throws<IOException>(() => RepositoryPaths.ReadFileBeneath(root, "real/junction/secret.txt", 100));
            Assert.Throws<IOException>(() => NoFollow.OpenBeneath(root, "real/junction"));
            Assert.Equal("a"u8.ToArray(), RepositoryPaths.ReadFileBeneath(root, "real/a.txt", 100));
        }
        finally
        {
            RemoveJunction(Path.Join(root, "real", "junction"));
            Directory.Delete(outside, recursive: true);
        }
    }

    [Fact]
    public void ADirectoryTurnedIntoAMountPointWhileTheWalkHoldsItIsNeverFollowed()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Mount points are Windows'");
        var outside = Directory.CreateTempSubdirectory("projections-outside-").FullName;
        try
        {
            File.WriteAllText(Path.Join(outside, "secret.txt"), "outside");
            Write("held/secret.txt", "inside");
            var held = Path.Join(root, "held");
            var swapped = false;
            NoFollow.AfterDirectoryChecked = directory =>
            {
                if (directory != held || swapped)
                {
                    return;
                }

                // The walk holds `held` without delete sharing, so it can't be renamed or removed: another process empties
                // it and makes it a mount point in place, after the walk checked it and before it opens the file.
                File.Delete(Path.Join(held, "secret.txt"));
                MountPoint.Set(held, outside);
                swapped = true;
            };
            try
            {
                // A walk that opened the file by its path from the root would follow `held` out of the root and read
                // "outside"; opened relative to the handle it holds, `held` is still the empty directory it checked.
                Assert.Throws<IOException>(() => RepositoryPaths.ReadFileBeneath(root, "held/secret.txt", 100));
            }
            finally
            {
                NoFollow.AfterDirectoryChecked = null;
            }

            Assert.True(swapped);
            Assert.Equal("outside", File.ReadAllText(Path.Join(held, "secret.txt")));
        }
        finally
        {
            RemoveJunction(Path.Join(root, "held"));
            Directory.Delete(outside, recursive: true);
        }
    }

    [Fact]
    public void ACommitsTreeListsItsFilesNotItsSubmodules()
    {
        Write("a.txt", "a");
        Git("init", "-q");
        Git("add", "a.txt");
        Git("update-index", "--add", "--cacheinfo", "160000,0123456789012345678901234567890123456789,vendor/lib");
        var tree = Git("write-tree").Trim();
        var git = JsonSerializer.Serialize(new { directory = Path.Join(root, ".git"), tree });

        Assert.Equal(["a.txt"], Request($$"""{"git": {{git}}}""").Files());
    }

    [Fact]
    public void ACommitGivenAsGitObjectsIsReadFromThem()
    {
        Write("app/a.txt", "a");
        Write("app/big.txt", "0123456789");
        Write("app/c.txt", "c");
        Write("other.txt", "other");
        Git("init", "-q");
        Git("add", ".");
        // A symbolic link to a.txt, and a submodule: listed and skipped as Git lists them.
        Write("link.target", "a.txt");
        Git("update-index", "--add", "--cacheinfo", "120000," + Git("hash-object", "-w", "link.target").Trim() + ",app/link");
        File.Delete(Path.Join(root, "link.target"));
        Git("update-index", "--add", "--cacheinfo", "160000,0123456789012345678901234567890123456789,app/vendor");
        var tree = Git("write-tree").Trim();
        // Nothing of the revision is on disk: it is read from the objects alone.
        foreach (var file in new[] { "app/a.txt", "app/big.txt", "app/c.txt", "other.txt" })
        {
            File.Delete(Path.Join(root, file));
        }

        var git = JsonSerializer.Serialize(new { directory = Path.Join(root, ".git"), tree });
        var request = ObjectsRequest($$"""{"git": {{git}}, "project": "app", "scope": ["app"]}""");

        Assert.Equal(["a.txt", "big.txt", "c.txt", "link"], request.Files());
        Assert.Equal("a", request.ReadText("a.txt"));
        var large = Assert.Throws<IOException>(() => request.ReadBytes("big.txt", maxBytes: 4));
        Assert.Equal("Cannot read extractor input app/big.txt: exceeds 4 bytes", large.Message);
        // The reads after it stay in step.
        Assert.Equal("c", request.ReadText("c.txt"));
        Assert.Equal("0123456789", request.ReadText("big.txt"));
        var link = Assert.Throws<IOException>(() => request.ReadText("link"));
        Assert.Equal("Not a regular file: app/link", link.Message);
        var submodule = Assert.Throws<ExtractorInputException>(() => request.ReadText("vendor"));
        Assert.Equal("app/vendor is not a file of the examined revision (it doesn't exist, or Git ignores it)", submodule.Message);
        var outside = Assert.Throws<ExtractorInputException>(() => request.ReadText("../other.txt"));
        Assert.StartsWith("The extractor read other.txt, outside its declared scope (app)", outside.Message, StringComparison.Ordinal);
        Assert.True(request.SubjectExists("a.txt"));
        Assert.False(request.SubjectExists("gone.txt"));
    }

    /// <summary>A request for a commit of the repository in <see cref="root" /> given as Git objects, its repository with <paramref name="repository" />'s fields.</summary>
    private static Request ObjectsRequest(string repository)
    {
        var fields = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(repository)!;
        fields["mode"] = JsonSerializer.SerializeToElement("git-objects");
        fields["revision"] = JsonSerializer.SerializeToElement(new { kind = "commit", @ref = "HEAD", commit = "0123", dirty = false });
        return JsonSerializer.Deserialize<Request>($$$"""
            {"protocolVersion": 0, "projection": {"id": "p", "definition": {"id": "p"}},
             "repository": {{{JsonSerializer.Serialize(fields)}}}, "capabilities": {"trusted": false, "network": false}}
            """)!;
    }

    [Fact]
    public void ADanglingSymlinkIsASymlinkNotAMissingFile()
    {
        Symlink("gone", "nowhere");

        var refused = Assert.Throws<ExtractorInputException>(() => RepositoryPaths.Resolve(root, "gone", allowMissing: true));
        Assert.Equal("Extractor input may not traverse symlinks: gone", refused.Message);
    }

    [Fact]
    public void AFileTheRunnerDidNotListIsNotTheRevisions()
    {
        Write("tracked.txt", "kept");
        Write("ignored.txt", "not the revision's");
        Write("dist/app.js", "built");
        var listing = Path.Join(root, "..", Path.GetFileName(root) + ".files.json");
        File.WriteAllText(listing, """["tracked.txt"]""");
        try
        {
            var files = JsonSerializer.Serialize(new { file = listing });
            var request = Request($$"""{"files": {{files}}, "buildOutputs": ["dist/app.js"]}""");

            Assert.Equal("kept", request.ReadText("tracked.txt"));
            Assert.Equal("built", request.ReadText("dist/app.js"));
            var refused = Assert.Throws<ExtractorInputException>(() => request.ReadText("ignored.txt"));
            Assert.Equal("ignored.txt is not a file of the examined revision (it doesn't exist, or Git ignores it)", refused.Message);
        }
        finally
        {
            File.Delete(listing);
        }
    }

    [Fact]
    public void AFileOutsideTheScopeIsRefused()
    {
        Write("src/a.txt", "a");
        Write("srcx/b.txt", "b");
        var request = Request("""{"scope": ["src"]}""");

        Assert.Equal("a", request.ReadText("src/a.txt"));
        var refused = Assert.Throws<ExtractorInputException>(() => request.ReadText("srcx/b.txt"));
        Assert.StartsWith("The extractor read srcx/b.txt, outside its declared scope (src)", refused.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void ARequestWithoutARootCantBeRead()
    {
        var request = JsonSerializer.Deserialize<Request>("""
            {"protocolVersion": 0, "projection": {"id": "p", "definition": {"id": "p"}},
             "repository": {"mode": "git-objects", "revision": {"kind": "commit", "ref": "HEAD", "commit": "0123", "dirty": false}},
             "capabilities": {"trusted": false, "network": false}}
            """)!;

        var refused = Assert.Throws<InvalidOperationException>(() => request.ReadText("a.txt"));
        Assert.Contains("no repository.root", refused.Message, StringComparison.Ordinal);
    }

    private void Write(string relative, string text)
    {
        var path = Path.Join(root, relative);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, text, new UTF8Encoding(encoderShouldEmitUTF8Identifier: false));
    }

    /// <summary>What <c>git</c> with <paramref name="arguments"/> writes, run in <see cref="root" />.</summary>
    private string Git(params string[] arguments)
    {
        var start = new System.Diagnostics.ProcessStartInfo("git") { WorkingDirectory = root, RedirectStandardOutput = true };
        foreach (var argument in arguments)
        {
            start.ArgumentList.Add(argument);
        }

        using var git = System.Diagnostics.Process.Start(start)!;
        var output = git.StandardOutput.ReadToEnd();
        git.WaitForExit();
        Assert.Equal(0, git.ExitCode);
        return output;
    }

    private void Symlink(string name, string target)
    {
        try
        {
            File.CreateSymbolicLink(Path.Join(root, name), target);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            Assert.Skip($"This system doesn't let the tests create symlinks: {error.Message}");
        }
    }

    /// <summary>A request for the revision in <see cref="root" />, its repository with <paramref name="repository" />'s fields.</summary>
    private Request Request(string repository)
    {
        var fields = JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(repository)!;
        fields["mode"] = JsonSerializer.SerializeToElement("materialized");
        fields["root"] = JsonSerializer.SerializeToElement(root);
        fields["revision"] = JsonSerializer.SerializeToElement(new { kind = "commit", @ref = "HEAD", commit = "0123", dirty = false });
        return JsonSerializer.Deserialize<Request>($$$"""
            {"protocolVersion": 0, "projection": {"id": "p", "definition": {"id": "p"}},
             "repository": {{{JsonSerializer.Serialize(fields)}}}, "capabilities": {"trusted": false, "network": false}}
            """)!;
    }

    [Fact]
    public void AFileTheRunnerStillHoldsOpenForWritingIsRead()
    {
        var file = Path.Combine(Path.GetTempPath(), $"projections-files-{Guid.NewGuid():N}.json");
        try
        {
            // As the runner holds its temporary files open while the extractor runs.
            using var held = new FileStream(file, FileMode.CreateNew, FileAccess.ReadWrite, FileShare.ReadWrite | FileShare.Delete);
            held.Write("[\"a.cs\"]"u8);
            held.Flush();

            Assert.Equal("[\"a.cs\"]"u8.ToArray(), SharedFile.ReadAllBytes(file));
            if (OperatingSystem.IsWindows())
            {
                Assert.Throws<IOException>(() => File.ReadAllBytes(file));
            }
        }
        finally
        {
            File.Delete(file);
        }
    }
}
