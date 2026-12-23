using System.Text;
using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;

namespace GitHubNext.Projections.Extractors.Dotnet.Tests;

public sealed class DotnetHelperTests
{
    /// <summary>A package feed's credential, which no output may show.</summary>
    private const string FeedSecret = "s3cr3t-token";

    private const string CredentialedFeed = $"http://user:{FeedSecret}@feed.example/v3/index.json";

    private static readonly HelperContract Api = new("dotnet-public-api", "api/v0", Composition: false, _ => { });

    // The fake helper output's schema; only the orchestration is under test.
    private static readonly HelperContract Services = new("dotnet-di", "api/v0", Composition: true, _ => { });

    /// <summary>The variable that names the user's home where the tests run.</summary>
    private static readonly string Home = OperatingSystem.IsWindows() ? "USERPROFILE" : "HOME";

    [Theory]
    [InlineData("", "net8.0", "net8.0")]
    [InlineData("", " net8.0 ; ", "net8.0")]
    [InlineData("", "net8.0;net9.0", null)]
    [InlineData("net8.0", "", null)]
    [InlineData("net8.0", "net8.0", null)]
    [InlineData("", "", null)]
    public void APluralFrameworkIsSelectedOnlyWhenItHasOneEntry(string framework, string frameworks, string? selected)
    {
        foreach (var contract in new[] { Api, Services, new HelperContract("efcore-schema", "api/v0", Composition: true, _ => { }) })
        {
            using var fake = new FakeDotnet("framework") { Framework = framework, Frameworks = frameworks };
            fake.Collect(contract);
            var build = fake.Runs().First(argv => argv[1] == "build");
            var index = build.IndexOf("--framework");
            if (selected is null)
            {
                Assert.Equal(-1, index);
            }
            else
            {
                Assert.True(index >= 0);
                Assert.Equal(selected, build[index + 1]);
            }
        }
    }

    [Fact]
    public void AnInstalledHelperRunsPrebuiltWithoutRestoringOrBuildingIt()
    {
        using var fake = new FakeDotnet("installed");

        fake.Collect(Api);

        var runs = fake.Runs();
        Assert.Equal(["nuget", "msbuild", "msbuild", "build", fake.Helper], runs.Select(argv => argv[1]));
        var build = runs[3];
        Assert.EndsWith("App.csproj", build[2], StringComparison.Ordinal);
        Assert.Contains(DotnetHelper.NoAudit, build);
        // It would make the restore download the Windows targeting packs, which only a Windows-only project needs.
        Assert.DoesNotContain(DotnetHelper.WindowsTargeting, build);
        // Build output goes outside the checkout, so a stopped run leaves nothing there.
        var artifacts = build[build.IndexOf("--artifacts-path") + 1];
        Assert.False(NativePaths.StartsWith(artifacts, fake.Root), artifacts);
        // The public API build reports its compiler invocation.
        Assert.All(DotnetHelper.DesignTime, flag => Assert.Contains(flag, build));
        Assert.Equal([fake.Executable, fake.Helper], runs[4]);
        Assert.DoesNotContain(runs.SelectMany(argv => argv), argument => argument.Contains("Projections.Dotnet.csproj", StringComparison.Ordinal) || argument is "restore" or "publish");
        // The helper reads the request on stdin, and what to read from its environment.
        Assert.Equal("api", JsonNode.Parse(fake.Stdin(5))!["projection"]!["id"]!.GetValue<string>());
        var helper = fake.Environments()[4];
        Assert.Equal("dotnet-public-api", helper[DotnetHelper.ExtractorVariable]);
        Assert.Equal(artifacts, helper["PROJECTIONS_DOTNET_ARTIFACTS"]);
    }

    [Fact]
    public void EveryDotnetCommandTurnsOffTheSdksFirstRunChangesToTheMachine()
    {
        using var fake = new FakeDotnet("first-run");
        // A definition granting the variables, in any spelling Windows treats as theirs, doesn't turn the changes back on.
        foreach (var (name, _) in Dotnet.FirstRun)
        {
            fake.User[name] = "1";
            fake.User[name.ToLowerInvariant()] = "1";
        }

        fake.Collect(Api);

        var (runs, environments) = (fake.Runs(), fake.Environments());
        Assert.Equal(["nuget", "msbuild", "msbuild", "build"], runs.Take(4).Select(argv => argv[1]));
        Assert.EndsWith(DotnetHelper.HelperAssembly, runs[4][1], StringComparison.Ordinal);
        foreach (var environment in environments)
        {
            foreach (var (name, value) in Dotnet.FirstRun)
            {
                var spellings = environment.Where(variable => string.Equals(variable.Key, name, StringComparison.OrdinalIgnoreCase)).ToList();
                // Windows' environment holds one spelling of a name.
                Assert.Equal(OperatingSystem.IsWindows() ? 1 : 2, spellings.Count);
                Assert.All(spellings, spelling => Assert.Equal(value, spelling.Value));
            }
        }
    }

    [Fact]
    public void CompositionNeedsOnlyTheProjectAndPairsFactoryInputs()
    {
        using var fake = new FakeDotnet("composition");

        fake.Collect(Services);

        var runs = fake.Runs();
        var build = runs.First(argv => argv[1] == "build");
        // The application build reports its assembly.
        Assert.All(DotnetHelper.Composition, flag => Assert.Contains(flag, build));
        Assert.DoesNotContain(build, argument => argument.StartsWith("-getItem", StringComparison.Ordinal));
        // Small property results stay on stdout.
        Assert.DoesNotContain(runs, argv => argv[1] == "msbuild" && argv.Contains("-version"));
        var error = Assert.ThrowsAny<Exception>(() => fake.Collect(Services, new JsonObject { ["project"] = "App.csproj", ["factoryType"] = "App.Adapter" }));
        Assert.Contains("together, or neither", error.Message, StringComparison.Ordinal);
        error = Assert.ThrowsAny<Exception>(() => fake.Collect(Services, new JsonObject { ["factoryType"] = "App.Adapter", ["factoryMethod"] = "Services" }));
        Assert.Contains("inputs.assembly", error.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AFailedHelperLeadsWithItsExceptionWhateverCameBeforeAndAfterIt()
    {
        using var fake = new FakeDotnet("helper-failure");
        const string requested = "System.Diagnostics.DiagnosticSource, Version=11.0.0.0, Culture=neutral, PublicKeyToken=cc7b13ffcd2ddd51";
        const string summary = $"""
            System.TypeInitializationException: The type initializer for 'OpenTelemetry.Sdk' threw an exception.
            Caused by System.IO.FileLoadException: Could not load file or assembly '{requested}'.
            Requested assembly: {requested}
            """;
        var trace = Repeat("   at Projections.Dotnet.Hosting.RunEntryPoint(Assembly application, String[] args)\n", 80);
        var logs = Repeat("info: Microsoft.Hosting.Lifetime[0] The application wrote this while starting.\n", 60);
        fake.FailedHelper = $"{logs}Projections.Dotnet trace:\n{summary}\n{trace}Projections.Dotnet failure:\n{summary}\n";

        var failure = Assert.IsType<ExtractorFailedException>(Assert.ThrowsAny<Exception>(() => fake.Collect(Api)));
        var error = fake.Diagnostics.ToString();

        Assert.Equal("The .NET helper failed with System.TypeInitializationException", failure.Summary);
        // The run's log has all the helper said, then its summary leading as much of the trace as fits, and where the
        // rest is.
        Assert.StartsWith(logs, error, StringComparison.Ordinal);
        var cut = error[error.LastIndexOf("exited with", StringComparison.Ordinal)..];
        Assert.Contains(summary, cut, StringComparison.Ordinal);
        Assert.Contains("Hosting.RunEntryPoint", cut, StringComparison.Ordinal);
        Assert.DoesNotContain("The application wrote this", cut, StringComparison.Ordinal);
        Assert.Contains("more lines of output omitted; the whole error is in the run's log]", cut, StringComparison.Ordinal);
    }

    [Fact]
    public void AFailedHelpersSummarySurvivesATraceLongerThanTheStderrKept()
    {
        using var fake = new FakeDotnet("helper-trace");
        const string summary = """
            System.AggregateException: One or more errors occurred.
            Caused by System.InvalidOperationException: The application's factory failed.
            """;
        const string frame = "   at Projections.Dotnet.Composition.Collect(String extractor, String root)\n";
        var written = $"Projections.Dotnet trace:\n{summary}\n{Repeat(frame, 2 * Contract.MaxStderr / frame.Length)}Projections.Dotnet failure:\n{summary}\n";
        // The SDK keeps the end of the helper's stderr, which the trace cuts its own marker from.
        Assert.DoesNotContain("Projections.Dotnet trace:", written[^Contract.MaxStderr..], StringComparison.Ordinal);
        fake.FailedHelper = written;

        Assert.ThrowsAny<ExtractorFailedException>(() => fake.Collect(Api));
        var error = fake.Diagnostics.ToString();

        var shown = error.IndexOf(summary, StringComparison.Ordinal);
        Assert.True(shown >= 0, $"the summary leads: {error}");
        // As much of the trace as fits follows.
        Assert.Contains("Composition.Collect", error[shown..], StringComparison.Ordinal);
        Assert.Contains("more lines of output omitted", error, StringComparison.Ordinal);
    }

    [Fact]
    public void ApplicationRestoresReuseTheUsersNugetPackagesFolder()
    {
        Assert.Equal((Path.Join("/users/me", ".nuget", "packages"), true), RestorePackages([(Home, "/users/me")]));
        Assert.Equal(
            (Path.Join("/cli", ".nuget", "packages"), true),
            RestorePackages([(Home, "/users/me"), ("DOTNET_CLI_HOME", "/cli")]));
        var (isolated, _) = RestorePackages([]);
        Assert.Contains(".projections-dotnet-", isolated, StringComparison.Ordinal);
    }

    [Fact]
    public void TheRepositorysNugetConfigurationWinsOverTheUsersFolder()
    {
        // nuget.config sets globalPackagesFolder: NuGet chooses, so nothing is set.
        Assert.Equal(((string?)null, true), RestorePackages([(Home, "/users/me")], "/repository/packages"));
        // An explicit NUGET_PACKAGES overrides configuration, as in NuGet itself.
        Assert.Equal(("/ci/nuget", false), RestorePackages([(Home, "/users/me"), ("NUGET_PACKAGES", "/ci/nuget")], "/repository/packages"));
    }

    [Fact]
    public void ConcurrentExtractionsShareNugetsLocks()
    {
        // NuGet's default scratch (and so its lock folder) is under each extraction's private temporary directory or CLI
        // home; this one is inside the packages folder, so it is the same for every extraction using that folder.
        Assert.Equal(Path.Join("/users/me", ".nuget", "packages", ".projections-scratch"), Scratch([(Home, "/users/me")]));
        // An empty NUGET_PACKAGES names no folder.
        Assert.Equal(Path.Join("/users/me", ".nuget", "packages", ".projections-scratch"), Scratch([(Home, "/users/me"), ("NUGET_PACKAGES", "")]));
        // A granted scratch folder wins.
        Assert.Equal("/ci/scratch", Scratch([(Home, "/users/me"), ("NUGET_SCRATCH", "/ci/scratch")]));
        // One packages folder has one lock folder, with a home or without.
        Assert.Equal(Path.Join("/ci/nuget", ".projections-scratch"), Scratch([("NUGET_PACKAGES", "/ci/nuget")]));
        Assert.Equal(Path.Join("/ci/nuget", ".projections-scratch"), Scratch([(Home, "/users/me"), ("NUGET_PACKAGES", "/ci/nuget")]));
        // Without either, packages are private, so there are no locks to share.
        Assert.Null(Scratch([]));
    }

    [Theory]
    [InlineData("17.11.48.46605", true)]
    [InlineData("17.8.43.35803", false)]
    public void CompilerArgumentsGoToAFileWhereMsbuildSupportsIt(string msbuild, bool toFile)
    {
        using var fake = new FakeDotnet("results") { Msbuild = msbuild };

        fake.Collect(Api);

        var build = fake.Runs().First(argv => argv[1] == "build");
        Assert.Equal(toFile, build.Any(argument => argument.StartsWith("-getResultOutputFile:", StringComparison.Ordinal)));
        Assert.EndsWith("build.json", fake.Environments()[^1]["PROJECTIONS_DOTNET_BUILD"], StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(true, "This Projections distribution was built without the prebuilt .NET helper (")]
    [InlineData(false, "The prebuilt .NET helper is missing from this source checkout (")]
    public void AMissingPrebuiltHelperFailsExplicitly(bool installed, string message)
    {
        using var fake = new FakeDotnet("incomplete");
        File.Delete(fake.Helper);

        var error = Assert.IsType<ExtractorFailedException>(Assert.ThrowsAny<Exception>(() => fake.Collect(Api, installed: installed)));

        Assert.Equal(
            installed
                ? "This Projections distribution was built without the prebuilt .NET helper: install a complete distribution"
                : "The prebuilt .NET helper is missing from this source checkout: publish it with node packages/extractors/dotnet-support/scripts/publish.mjs",
            error.Summary);
        Assert.StartsWith(message + fake.Helper, error.First?.Message, StringComparison.Ordinal);
        Assert.EndsWith("extraction never builds or restores the helper", error.First?.Message, StringComparison.Ordinal);
        Assert.Empty(fake.Runs());
    }

    [Fact]
    public void AMissingDotnetReportsTheRuntimeRequirement()
    {
        using var fake = new FakeDotnet("missing");
        var missing = Path.Join(fake.Root, "no-dotnet", "dotnet");

        var error = Assert.IsType<ExtractorFailedException>(
            Assert.ThrowsAny<Exception>(() => fake.Collect(Api, new JsonObject { ["project"] = "App.csproj", ["dotnet"] = missing })));

        // The requirement is the shared summary; what couldn't be run is its first error, in the run's log.
        Assert.Equal(Dotnet.DotnetMissing, error.Summary);
        Assert.StartsWith(
            $".NET extraction requires the repository's .NET SDK (8.0 or newer); `{missing}` could not be run. Install it in CI (for example with actions/setup-dotnet) or set inputs.dotnet to its executable: Could not start {missing}",
            error.First?.Message,
            StringComparison.Ordinal);
    }

    [Fact]
    public void AMissingSdkLeadsWithTheVersionGlobalJsonRequests()
    {
        // As `dotnet nuget` reports it, the SDK among the reasons a command couldn't load.
        const string said = "dotnet exited with exit code 155: The command could not be loaded, possibly because:\n  * You intended to execute a .NET application:\n      The application 'nuget' does not exist or is not a managed .dll or .exe.\n  * You intended to execute a .NET SDK command:\n      A compatible .NET SDK was not found.\n\nRequested SDK version: 10.0.0\nglobal.json file: /tmp/x/global.json\n\nLearn about SDK resolution:\nhttps://aka.ms/dotnet/sdk-not-found\n";

        var error = Dotnet.SdkNotFound(new ContextException("Extractor tool dotnet failed", new InvalidOperationException(said)));

        Assert.StartsWith("A compatible .NET SDK was not found: the repository's global.json requests SDK 10.0.0.", error.Message, StringComparison.Ordinal);
        // What dotnet said is kept.
        Assert.Contains("The application 'nuget' does not exist", error.Message, StringComparison.Ordinal);
        var other = new InvalidOperationException("dotnet exited with exit code 1: error CS0246");
        Assert.Same(other, Dotnet.SdkNotFound(other));
    }

    [Fact]
    public void AFailedBuildNamesItsErrorsBeforeTheWarningsAfterThem()
    {
        using var fake = new FakeDotnet("errors");
        // MSBuild names files by their absolute paths in the workspace.
        var r = fake.Repository;
        string Error(string name) =>
            $"{r}/src/Api/Handlers.cs(12,9): error CS0103: The name '{name}' does not exist in the current context [{r}/src/Api/Api.csproj]\n";
        string Warning(int index) =>
            $"{r}/src/Api/Model{index}.cs(4,17): warning CA1822: Member 'Run' does not access instance data and can be marked as static [{r}/src/Api/Api.csproj]\n";
        // As a large project's build fails: its errors early, then thousands of analyzer warnings and the summary.
        var output = new StringBuilder("  Determining projects to restore...\n");
        foreach (var index in Enumerable.Range(0, 300))
        {
            output.Append(Error($"value{index}"));
        }

        foreach (var index in Enumerable.Range(0, 4000))
        {
            output.Append(Warning(index));
        }

        output.Append("Build FAILED.\n");
        // MSBuild's summary repeats them.
        output.Append(Error("value0"));
        fake.FailedBuild = output.ToString();

        // Reported as the extractor protocol's failure: the project, how many errors, and the first, located, and since a
        // name doesn't exist, that the repository may generate it. Its paths are the workspace's, relative to the project.
        var failed = Assert.Throws<ExtractorFailedException>(() => fake.Collect(Api));

        Assert.StartsWith(
            "The build of src/Api/Api.csproj failed with 300 errors: a name its sources use doesn't exist, which the repository may generate before it builds",
            failed.Summary,
            StringComparison.Ordinal);
        Assert.Equal("src/Api/Handlers.cs:12:9 CS0103: The name 'value0' does not exist in the current context", failed.First!.ToString());
        // What the build said, errors first, stays on stderr.
        var shown = fake.Diagnostics.ToString();
        const string exited = "exited with exit code 1: ";
        var said = shown[(shown.IndexOf(exited, StringComparison.Ordinal) + exited.Length)..];
        Assert.StartsWith(Error("value0").TrimEnd(), said, StringComparison.Ordinal);
        Assert.Contains("error CS0103: The name 'value1' does not exist", said, StringComparison.Ordinal);
        // It fits whole.
        Assert.DoesNotContain("[earlier output omitted]", said, StringComparison.Ordinal);
        Assert.Contains(" more errors, ", said, StringComparison.Ordinal);
        Assert.Contains(" warnings and 1 other line omitted]\n", said, StringComparison.Ordinal);
        // Then how the output ended.
        Assert.EndsWith("Build FAILED.", said.TrimEnd(), StringComparison.Ordinal);
        Assert.True(Encoding.UTF8.GetByteCount(said) < 3 * 1024, said);
    }

    [Fact]
    public void AWindowsOnlyProjectBuildsAgainWithWindowsTargeting()
    {
        using var fake = new FakeDotnet("windows") { Windows = true };

        fake.Collect(Api);

        var runs = fake.Runs();
        Assert.Equal([false, true], runs.Where(argv => argv[1] == "build").Select(argv => argv.Contains(DotnetHelper.WindowsTargeting)));
        // The helper reads the build.
        Assert.EndsWith(DotnetHelper.HelperAssembly, runs[^1][1], StringComparison.Ordinal);
    }

    [Fact]
    public void AWindowsOnlyProjectThatStillCannotBeBuiltIsSkippedWithALimitation()
    {
        // A project that overrides EnableWindowsTargeting (TreatAsLocalProperty) still refuses this operating system.
        using var fake = new FakeDotnet("windows-refused") { Windows = true, WindowsFailure = $"{FakeDotnet.Netsdk1100} [/r/App.csproj]\n" };

        var read = fake.Collect(Api);

        Assert.Equal(HelperReadKind.Extraction, read.Kind);
        Assert.Empty(read.Value!["entities"]!.AsArray());
        Assert.Equal(
            """["Skipped App.csproj (NETSDK1100): it targets Windows, which this operating system can't build it for even with EnableWindowsTargeting."]""",
            read.Value!["metadata"]!["limitations"]!.ToJsonString(Unescaped));
        // Nothing was built to read.
        Assert.DoesNotContain(fake.Runs(), argv => argv[1].EndsWith(DotnetHelper.HelperAssembly, StringComparison.Ordinal));

        // Building it with EnableWindowsTargeting needs the Windows targeting packs, which the feeds may not have.
        fake.WindowsFailure = "/r/App.csproj : error NU1101: Unable to find package Microsoft.WindowsDesktop.App.Ref. No packages exist with this id in source(s): offline [/r/App.csproj]\n";
        read = fake.Collect(Api);

        Assert.Equal(
            "Skipped App.csproj (NU1101: Unable to find package Microsoft.WindowsDesktop.App.Ref. No packages exist with this id in source(s): offline): it targets Windows, and building it on this operating system with EnableWindowsTargeting failed.",
            read.Value!["metadata"]!["limitations"]![0]!.GetValue<string>());

        // The first error, even past the end of its output that the failure's message keeps.
        fake.WindowsFailure = $"{fake.WindowsFailure}{Repeat("  Determining projects to restore...\n", 200)}/r/App.csproj : error NU1102: Unable to find package Later.\n";
        read = fake.Collect(Api);

        Assert.StartsWith("Skipped App.csproj (NU1101: ", read.Value!["metadata"]!["limitations"]![0]!.GetValue<string>(), StringComparison.Ordinal);
    }

    [Fact]
    public void AnApplicationThatTargetsWindowsKeepsTheSdksError()
    {
        // Its services and model are read by running it, which the Windows desktop runtime it needs can't off Windows.
        using var fake = new FakeDotnet("windows-application") { Windows = true };

        var error = Assert.ThrowsAny<Exception>(() => fake.Collect(Services));

        Assert.Contains("NETSDK1100: To build a project targeting Windows", error.Message, StringComparison.Ordinal);
        Assert.Single(fake.Runs(), argv => argv[1] == "build");
    }

    [Fact]
    public void ASourcePathTheCompilerReportedRelativeIsResolvedAgainstTheProjectThatBuiltIt()
    {
        using var fake = new FakeDotnet("relative");
        // With `GenerateFullPaths=false`, the file is relative to the project's directory.
        fake.FailedBuild = $"Program.cs(12,9): error CS0103: The name 'value' does not exist in the current context [{fake.Repository}/src/Api/Api.csproj]\n";

        var failed = Assert.Throws<ExtractorFailedException>(() => fake.Collect(Api));

        Assert.Equal("src/Api/Program.cs", failed.First!.Path);
    }

    [Fact]
    public void ASnapshotIsReadWithoutTrustAndAMissingOneIsAbsent()
    {
        using var fake = new FakeDotnet("snapshot");
        File.WriteAllText(Path.Join(fake.Repository, "api.json"), """{"protocolVersion":0,"schema":"api/v0","entities":[{"id":"type:A","kind":"type"}],"relationships":[]}""");
        var inputs = new JsonObject { ["snapshot"] = "api.json" };
        Assert.False(DotnetHelper.RequiresTrust(inputs));

        var read = DotnetHelper.Read(fake.Request(inputs, Api.Id, trusted: false), Api, fake.Helper, facts: true);

        Assert.Equal(HelperReadKind.Extraction, read.Kind);
        Assert.Equal("type:A", read.Value!["entities"]![0]!["id"]!.GetValue<string>());
        var absent = DotnetHelper.Read(fake.Request(new JsonObject { ["snapshot"] = "old.json" }, Api.Id, trusted: false), Api, fake.Helper, facts: true);
        Assert.Empty(absent.Value!["entities"]!.AsArray());
        Assert.Empty(fake.Runs());
    }

    [Fact]
    public void ARevisionWithoutTheProjectDescribesNothing()
    {
        using var fake = new FakeDotnet("absent");

        var read = fake.Collect(Api, new JsonObject { ["project"] = "Later.csproj", ["dotnet"] = fake.Executable });

        Assert.Equal(HelperReadKind.Extraction, read.Kind);
        Assert.Empty(read.Value!["entities"]!.AsArray());
        Assert.Empty(fake.Runs());
    }

    [Fact]
    public void WhatDotnetAndTheHelperWriteToStderrGoesToTheDiagnostics()
    {
        using var fake = new FakeDotnet("stderr");
        foreach (var run in new[] { "nuget", "msbuild", "build", "helper" })
        {
            fake.Warnings[run] = $"{run} said this on stderr";
        }

        fake.Collect(Api);

        var diagnostics = fake.Diagnostics.ToString();
        Assert.All(fake.Warnings.Values, said => Assert.Contains(said + "\n", diagnostics, StringComparison.Ordinal));
    }

    [Fact]
    public void WhatDotnetWritesToStderrGoesToTheDiagnosticsWithoutAFeedsCredentials()
    {
        using var fake = new FakeDotnet("stderr-credentials");
        fake.Warnings["build"] = $"warning NU1803: You are running the 'restore' operation with an 'HTTP' source, '{CredentialedFeed}'.";

        fake.Collect(Api);

        var diagnostics = fake.Diagnostics.ToString();
        Assert.DoesNotContain(FeedSecret, diagnostics, StringComparison.Ordinal);
        Assert.Contains("'http://feed.example/v3/index.json'", diagnostics, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("D:\\")]
    public void AReportedPackagesFolderAtARootKeepsItsSeparator(string root) =>
        // `/` isn't an empty, relative path, nor `D:\` a drive-relative one: the folders inside a root stay inside it.
        Assert.Equal(root, Dotnet.ReportedFolder($"info : ignored\nglobal-packages: {root}\n"));

    [Fact]
    public void AReadOnlyPackagesFolderLeavesNugetsLocksAndHttpCacheToIt()
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }

        // A cache prepared beforehand and mounted read-only can't hold lock files or an HTTP cache, even when an earlier
        // extraction made their folders.
        using var fake = new FakeDotnet("read-only-packages");
        var packages = Path.Join(fake.Root, "read-only-packages");
        string[] folders = [Path.Join(packages, ".projections-scratch"), Path.Join(packages, ".projections-http-cache"), packages];
        foreach (var folder in folders)
        {
            Directory.CreateDirectory(folder);
            File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        }

        fake.User["NUGET_PACKAGES"] = packages;
        try
        {
            fake.Collect(Api);
        }
        finally
        {
            foreach (var folder in folders.Reverse())
            {
                File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            }
        }

        var build = fake.Environments()[fake.Runs().FindIndex(argv => argv[1] == "build")];
        Assert.Null(build.GetValueOrDefault("NUGET_SCRATCH"));
        Assert.Null(build.GetValueOrDefault("NUGET_HTTP_CACHE_PATH"));
        Assert.Equal(packages, build.GetValueOrDefault("NUGET_PACKAGES"));
    }

    [Fact]
    public void WithoutSharedLocksTheHttpCacheStaysNugetsOwn()
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }

        // Only the lock folder can't be written: restores sharing the HTTP cache would write it under locks of their own.
        using var fake = new FakeDotnet("unshared-locks");
        var packages = Path.Join(fake.Root, "packages");
        var locks = Path.Join(packages, ".projections-scratch");
        Directory.CreateDirectory(locks);
        File.SetUnixFileMode(locks, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        fake.User["NUGET_PACKAGES"] = packages;
        try
        {
            fake.Collect(Api);
        }
        finally
        {
            File.SetUnixFileMode(locks, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        var build = fake.Environments()[fake.Runs().FindIndex(argv => argv[1] == "build")];
        Assert.Null(build.GetValueOrDefault("NUGET_SCRATCH"));
        Assert.Null(build.GetValueOrDefault("NUGET_HTTP_CACHE_PATH"));
    }

    [Fact]
    public void OnlyTheFoldersExtractionChoosesAreTried()
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }

        // The HTTP cache is granted elsewhere, so a read-only `.projections-http-cache` doesn't cost the shared locks.
        using var fake = new FakeDotnet("granted-http-cache");
        var packages = Path.Join(fake.Root, "packages");
        var unused = Path.Join(packages, ".projections-http-cache");
        Directory.CreateDirectory(unused);
        File.SetUnixFileMode(unused, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        fake.User["NUGET_PACKAGES"] = packages;
        fake.User["NUGET_HTTP_CACHE_PATH"] = "/ci/http";
        try
        {
            fake.Collect(Api);
        }
        finally
        {
            File.SetUnixFileMode(unused, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        var build = fake.Environments()[fake.Runs().FindIndex(argv => argv[1] == "build")];
        Assert.Equal(Path.Join(packages, ".projections-scratch"), build.GetValueOrDefault("NUGET_SCRATCH"));
    }

    [Fact]
    public void NugetsHttpCacheGoesWithThePackagesFolder()
    {
        static string? Cache((string Name, string Value)[] user)
        {
            using var fake = new FakeDotnet("http-cache");
            foreach (var (name, value) in user)
            {
                fake.User[name] = value;
            }

            fake.Collect(Api);
            var build = fake.Runs().FindIndex(argv => argv[1] == "build");
            return fake.Environments()[build].GetValueOrDefault("NUGET_HTTP_CACHE_PATH");
        }

        // Its locks are the packages folder's, so it is too: by default it is the user's own on Windows.
        Assert.Equal(Path.Join("/users/me", ".nuget", "packages", ".projections-http-cache"), Cache([(Home, "/users/me")]));
        Assert.Equal(Path.Join("/ci/nuget", ".projections-http-cache"), Cache([("NUGET_PACKAGES", "/ci/nuget")]));
        // A granted one applies as it is.
        Assert.Equal("/ci/http", Cache([(Home, "/users/me"), ("NUGET_HTTP_CACHE_PATH", "/ci/http")]));
    }

    [Fact]
    public void ARunForFactsReturnsWhatTheHelperGatheredAsItIs()
    {
        // A facts document has none of an extraction's fields: it reaches the extractor library unchecked.
        const string gathered = """{"factsVersion":0,"gatherer":{"name":"projections-dotnet","version":"1"},"facts":[]}""";
        using var fake = new FakeDotnet("facts") { HelperWrites = gathered };

        var read = fake.Collect(Api, facts: true);

        Assert.Equal(HelperReadKind.Facts, read.Kind);
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse(gathered), read.Value), read.Value?.ToJsonString());
    }

    [Fact]
    public void AFailedHelpersSummaryRightAfterTheStderrItsEndWasCutFromStaysFirst()
    {
        // The runner keeps the end of stderr from inside a line; the summary's marker is the first whole line after it.
        using var fake = new FakeDotnet("helper-cut");
        const string summary = "System.InvalidOperationException: the model could not be read";
        fake.FailedHelper = $"{Repeat("x", 2 * Contract.MaxStderr)}\n{DotnetOutput.FailureMarker}\n{summary}\n";

        Assert.ThrowsAny<ExtractorFailedException>(() => fake.Collect(Api));

        // It leads what the run's log says, rather than following the note that earlier output was left out.
        Assert.Contains($": {summary}", fake.Diagnostics.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void AHelpersExceptionIsReportedByItsTypeAndItsMessageStaysInTheLog()
    {
        using var fake = new FakeDotnet("helper-type");
        const string summary = "System.InvalidOperationException: Login failed: Password=pj-canary-dotnet;";
        fake.FailedHelper = $"app log\n{DotnetOutput.FailureMarker}\n{summary}\n";

        var error = Assert.ThrowsAny<Exception>(() => fake.Collect(Api));

        var failure = Assert.IsType<ExtractorFailedException>(error);
        Assert.Equal("The .NET helper failed with System.InvalidOperationException", failure.Summary);
        Assert.StartsWith("System.InvalidOperationException: Login failed:", failure.First?.Message, StringComparison.Ordinal);
        Assert.DoesNotContain("pj-canary", failure.Summary, StringComparison.Ordinal);
        // The run's log keeps all the helper said, its summary first.
        Assert.Contains(summary, fake.Diagnostics.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("System.InvalidOperationException: More than one DbContext was found", "The .NET helper failed with System.InvalidOperationException")]
    [InlineData("Outer+Nested`1: it failed", "The .NET helper failed with Outer+Nested`1")]
    [InlineData("\u2160Exception: a letter number", "The .NET helper failed with \u2160Exception")]
    [InlineData("\U00010400Exception: a letter past the basic plane", "The .NET helper failed with \U00010400Exception")]
    [InlineData("Login failed for user 'sa': the password was wrong", "The .NET helper failed")]
    [InlineData(": no type", "The .NET helper failed")]
    [InlineData("no separator at all", "The .NET helper failed")]
    public void AHelpersFailureNamesOnlyAnExceptionType(string first, string summary) => Assert.Equal(summary, DotnetOutput.HelperFailed(first));

    [Theory]
    [InlineData("", "")]
    [InlineData("   ", "")]
    [InlineData("", "Projections.Dotnet trace:\nSystem.Exception: traced\n   at App.Main()\n")]
    public void AHelperWhoseSummaryHasNoLineKeepsItsFailure(string summary, string before)
    {
        using var fake = new FakeDotnet("helper-empty");
        fake.FailedHelper = $"{before}{DotnetOutput.FailureMarker}\n{summary}\n";

        var error = Assert.IsType<ExtractorFailedException>(Assert.ThrowsAny<Exception>(() => fake.Collect(Api)));
        Assert.Equal(DotnetOutput.HelperStopped, error.Summary);
    }

    [Fact]
    public void AHelperWhoseSummaryLineIsCutToBlanksKeepsAllItSaid()
    {
        using var fake = new FakeDotnet("helper-blanks");
        fake.FailedHelper = $"{DotnetOutput.FailureMarker}\n{Repeat(" ", DotnetOutput.Line + 1)}System.Exception: original error\n";

        var error = Assert.IsType<ExtractorFailedException>(Assert.ThrowsAny<Exception>(() => fake.Collect(Api)));

        Assert.Equal(DotnetOutput.HelperStopped, error.Summary);
        Assert.Contains("original error", error.First?.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AnErrorWithAnApplicationsOwnCodeIsAnError()
    {
        var error = new ToolFailedException(
            "dotnet",
            1,
            Encoding.UTF8.GetBytes(
                "/r/App.csproj : error MissingVersion: Example has no version. [/r/App.csproj]\n"
                + "/r/App.csproj : error ERR_CONFIG: The configuration is broken. [/r/App.csproj]\n"),
            ReadOnlyMemory<byte>.Empty);

        Assert.Equal(["MissingVersion: Example has no version.", "ERR_CONFIG: The configuration is broken."], BuildFailure.ReportedErrors(error));
    }

    [Fact]
    public void AWarningThatSaysErrorIsNoError()
    {
        static Exception Failed(string stdout) => new ToolFailedException("dotnet", 1, Encoding.UTF8.GetBytes(stdout), ReadOnlyMemory<byte>.Empty);

        // The first error, not a warning before it that mentions one.
        var error = Failed(
            "/r/App.csproj : warning NU1801: An error occurred while retrieving package metadata for 'Example'.\n"
            + "/r/App.csproj : error NU1101: Unable to find package Example. [/r/App.csproj]\n");
        Assert.StartsWith("Skipped App.csproj (NU1101: Unable to find package Example.)", DotnetHelper.WindowsSkip("App.csproj", error), StringComparison.Ordinal);

        // A warning quoting NETSDK1100 isn't the SDK refusing the project.
        Assert.False(DotnetHelper.WindowsOnly(Failed(
            "/r/App.csproj : warning MSB3277: error NETSDK1100: To build a project targeting Windows, set it.\n"
            + "/r/Program.cs(1,1): error CS0103: The name 'x' does not exist in the current context [/r/App.csproj]\n")));
        Assert.True(DotnetHelper.WindowsOnly(Failed($"{FakeDotnet.Netsdk1100} [/r/App.csproj]\n")));
    }

    [Fact]
    public void ReadOnlyBuildResultsAreRead()
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }

        // The helper only reads them.
        using var fake = new FakeDotnet("results-read-only") { ResultsReadOnly = true };

        fake.Collect(Api);

        Assert.EndsWith(DotnetHelper.HelperAssembly, fake.Runs()[^1][1], StringComparison.Ordinal);
    }

    [Fact]
    public void AStderrKeptFromInsideAFeedsCredentialsDoesNotShowThem()
    {
        // The runner keeps the end of stderr, which here starts inside the credentials, past the `://` that marks them.
        using var fake = new FakeDotnet("stderr-cut-credentials");
        var credentials = Repeat("credential-", 20);
        var after = new StringBuilder("@feed.example/v3/index.json is unreachable.\n");
        while (after.Length < Contract.MaxStderr - 150)
        {
            after.Append("warning: more\n");
        }

        fake.Warnings["build"] = $"warning NU1801: http://user:{credentials}{after}";

        fake.Collect(Api);

        var diagnostics = fake.Diagnostics.ToString();
        Assert.Contains("warning: more\n", diagnostics, StringComparison.Ordinal);
        Assert.DoesNotContain("credential-credential", diagnostics, StringComparison.Ordinal);
    }

    [Fact]
    public void BuildResultsThatAreNotARegularFileAreNotRead()
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }

        // A named pipe would keep the helper waiting for a writer.
        using var fake = new FakeDotnet("results-pipe") { ResultsPipe = true };

        var error = Assert.ThrowsAny<Exception>(() => fake.Collect(Api));

        Assert.Contains("MSBuild did not write the requested build results", error.Message, StringComparison.Ordinal);
        Assert.DoesNotContain(fake.Runs(), argv => argv[1].EndsWith(DotnetHelper.HelperAssembly, StringComparison.Ordinal));
    }

    [Fact]
    public void AFailedCommandWithoutErrorLinesSaysNothingOfAFeedsCredentials()
    {
        // The configuration probe, which isn't a build, and a build whose output names no error both fall back to what
        // the command said.
        using var probe = new FakeDotnet("probe-credentials") { FailedNuget = $"Unable to load the service index for source {CredentialedFeed}.\n" };
        using var build = new FakeDotnet("build-credentials") { FailedBuild = $"Unable to load the service index for source {CredentialedFeed}.\n" };

        foreach (var fake in new[] { probe, build })
        {
            var error = Assert.ThrowsAny<Exception>(() => fake.Collect(Api));
            var said = $"{error}\n{fake.Diagnostics}";

            Assert.DoesNotContain(FeedSecret, said, StringComparison.Ordinal);
            Assert.Contains("Unable to load the service index for source http://feed.example/v3/index.json.", error.Message, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void AnInputPathWithDotSegmentsNamesTheFileItReaches()
    {
        using var fake = new FakeDotnet("dot-segments");
        Directory.CreateDirectory(Path.Join(fake.Repository, "src"));
        File.WriteAllText(Path.Join(fake.Repository, "src", "App.csproj"), "<Project />");

        var read = fake.Collect(Api, new JsonObject { ["project"] = "src/./App.csproj", ["dotnet"] = fake.Executable });

        Assert.Equal(HelperReadKind.Extraction, read.Kind);
        var build = fake.Runs().First(argv => argv[1] == "build");
        Assert.Equal(Path.Join(fake.Repository, "src", "App.csproj"), build[2]);

        Directory.CreateDirectory(Path.Join(fake.Repository, "bin"));
        File.WriteAllText(Path.Join(fake.Repository, "bin", "App.dll"), "");
        fake.Collect(Services, new JsonObject { ["assembly"] = "bin//./App.dll", ["dotnet"] = fake.Executable });

        Assert.EndsWith(DotnetHelper.HelperAssembly, fake.Runs()[^1][1], StringComparison.Ordinal);

        File.WriteAllText(Path.Join(fake.Repository, "src", "api.json"), """{"protocolVersion":0,"schema":"api/v0","entities":[{"id":"type:A","kind":"type"}],"relationships":[]}""");
        var snapshot = DotnetHelper.Read(fake.Request(new JsonObject { ["snapshot"] = "src/./api.json" }, Api.Id, trusted: false), Api, fake.Helper, facts: true);

        Assert.Single(snapshot.Value!["entities"]!.AsArray());
    }

    [Fact]
    public void TheHelperReadsTheRequestAsTheRunnerSentIt()
    {
        using var fake = new FakeDotnet("envelope");
        fake.Envelope["futureField"] = new JsonObject { ["kept"] = true };
        fake.Envelope["protocolVersion"] = JsonNode.Parse("0.0");

        fake.Collect(Api);

        // Byte for byte: the protocol version as 0.0, which the helper reads as 0, and the field this SDK doesn't model.
        var stdin = fake.Stdin(5);
        Assert.Equal(fake.LastRequest, stdin);
        Assert.Contains("\"futureField\":{\"kept\":true}", stdin, StringComparison.Ordinal);
        Assert.Contains("\"protocolVersion\":0.0", stdin, StringComparison.Ordinal);
    }

    [Fact]
    public void ARequestReadWithoutKeepingItsJsonIsRefusedBeforeAnythingRuns()
    {
        using var fake = new FakeDotnet("not-kept");

        var error = Assert.Throws<InvalidOperationException>(() => fake.Collect(Api, keepReceivedJson: false));

        Assert.Contains("keepReceivedJson: true", error.Message, StringComparison.Ordinal);
        Assert.Empty(fake.Runs());
    }

    [Fact]
    public void ARepositorysConfiguredPackagesFolderSharesNugetsLocksWithoutAHome()
    {
        // nuget.config sets a globalPackagesFolder that parallel extractions share: they share its scratch folder too,
        // and NuGet still chooses the packages folder.
        using var fake = new FakeDotnet("configured-scratch") { RepositoryPackages = "/repository/packages" };

        fake.Collect(Api);

        var runs = fake.Runs();
        var environments = fake.Environments();
        Assert.Equal("nuget", runs[0][1]);
        Assert.All(environments.Skip(1), environment =>
        {
            // As NuGet reports it, with its trailing separator.
            Assert.Equal(Path.Join("/repository/packages/", ".projections-scratch"), environment.GetValueOrDefault("NUGET_SCRATCH"));
            Assert.Null(environment.GetValueOrDefault("NUGET_PACKAGES"));
        });
    }

    [Theory]
    [InlineData("/x")]
    [InlineData("../x")]
    [InlineData("src/../../x")]
    [InlineData(@"C:\src\App.csproj", true)]
    [InlineData(@"..\App.csproj", true)]
    [InlineData(@"src\..\..\App.csproj", true)]
    public void AnInputPathOutsideTheRepositoryIsRefusedRatherThanAbsent(string path, bool windows = false)
    {
        if (windows && !OperatingSystem.IsWindows())
        {
            return;
        }

        using var fake = new FakeDotnet("outside");

        var errors = new[]
        {
            Assert.ThrowsAny<Exception>(() => fake.Collect(Api, new JsonObject { ["project"] = path, ["dotnet"] = fake.Executable })),
            Assert.ThrowsAny<Exception>(() => fake.Collect(Services, new JsonObject { ["assembly"] = path, ["dotnet"] = fake.Executable })),
            Assert.ThrowsAny<Exception>(() => DotnetHelper.Read(fake.Request(new JsonObject { ["snapshot"] = path }, Api.Id, trusted: false), Api, fake.Helper, facts: true)),
        };

        Assert.All(errors, error =>
        {
            // The input's failure, its first error the subject check's, or the path rules' on Windows, quoting the path as
            // written.
            var failure = Assert.IsType<ExtractorFailedException>(error);
            Assert.Contains(path, failure.First?.Message, StringComparison.Ordinal);
        });
        Assert.Empty(fake.Runs());
    }

    [Fact]
    public void TheRecordingFakeReceivesTheArgvDotnetDoes()
    {
        // The fake Windows runs, here run as Unix runs it: a Windows-only project, built again with
        // EnableWindowsTargeting, whose arguments hold the `=`, `;` and `,` cmd.exe's parameters would split at.
        using var fake = new FakeDotnet("recorder", recorder: true) { Windows = true };
        const string framework = "net8.0;x=y,z";

        fake.Collect(Api, new JsonObject { ["project"] = "App.csproj", ["dotnet"] = fake.Executable, ["framework"] = framework });

        var runs = fake.Runs();
        Assert.Equal(["nuget", "msbuild", "build", "build", fake.Helper], runs.Select(argv => argv[1]));
        var (build, retry) = (runs[2], runs[3]);
        Assert.Contains(DotnetHelper.NoAudit, build);
        Assert.Equal(framework, build[build.IndexOf("--framework") + 1]);
        Assert.Equal([.. build, DotnetHelper.WindowsTargeting], retry);
        Assert.Equal("api", JsonNode.Parse(fake.Stdin(5))!["projection"]!["id"]!.GetValue<string>());
        Assert.Equal("dotnet-public-api", fake.Environments()[4][DotnetHelper.ExtractorVariable]);
    }

    /// <summary>JSON without escapes beyond what it requires, for comparing messages.</summary>
    private static readonly System.Text.Json.JsonSerializerOptions Unescaped = new() { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    private static string Repeat(string text, int count) => string.Concat(Enumerable.Repeat(text, count));

    /// <summary>The build's NUGET_PACKAGES, if any, and whether NuGet was asked about the repository.</summary>
    private static (string? Packages, bool Asked) RestorePackages((string Name, string Value)[] user, string? repository = null)
    {
        using var fake = new FakeDotnet("packages") { RepositoryPackages = repository };
        foreach (var (name, value) in user)
        {
            fake.User[name] = value;
        }

        fake.Collect(Api);

        var runs = fake.Runs();
        var environment = fake.Environments()[runs.FindIndex(argv => argv[1] == "build")];
        // HOME reaches the build only as granted.
        Assert.Equal(user.FirstOrDefault(variable => variable.Name == "HOME").Value, environment.GetValueOrDefault("HOME"));
        return (environment.GetValueOrDefault("NUGET_PACKAGES"), runs.Any(argv => argv[1] == "nuget"));
    }

    /// <summary>The NUGET_SCRATCH every run had, which is the same for all of them.</summary>
    private static string? Scratch((string Name, string Value)[] user)
    {
        using var fake = new FakeDotnet("scratch");
        foreach (var (name, value) in user)
        {
            fake.User[name] = value;
        }

        fake.Collect(Api);

        // The restores share one scratch folder; commands before them (the configuration probe) take no locks.
        var scratch = fake.Environments().Select(environment => environment.GetValueOrDefault("NUGET_SCRATCH")).OfType<string>().Distinct().ToList();
        Assert.True(scratch.Count <= 1, string.Join(", ", scratch));
        return scratch.SingleOrDefault();
    }

    [Fact]
    public void AGivenExtractionKeepsEveryFieldAndRefusesOneTheProtocolDoesntHave()
    {
        var given = DotnetValues.GivenExtraction(JsonNode.Parse(
            """{"protocolVersion":0,"schema":"architecture/v0","entities":[{"id":"a","kind":"service","label":"A","confidence":"derived"}],"relationships":[]}"""));
        Assert.Equal("derived", Assert.Single(given.Entities).Confidence);

        Assert.ThrowsAny<System.Text.Json.JsonException>(() => DotnetValues.GivenExtraction(JsonNode.Parse(
            """{"protocolVersion":0,"schema":"architecture/v0","entities":[{"id":"a","kind":"service","label":"A","confidnce":"derived"}],"relationships":[]}""")));
    }
}
