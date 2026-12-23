using System.Text.Json.Nodes;
using GitHubNext.Projections.Extractor;

namespace GitHubNext.Projections.Extractors.Dotnet;

/// <summary>
/// What one .NET built-in produces from the shared helper: its ID (which the helper reads, whatever the ID of the
/// definition that runs it), the schema of its extraction, whether it composes an application (loading a factory from an
/// assembly instead of compiling a public API), and the check its extraction must pass.
/// </summary>
/// <param name="Id">The built-in's ID: <c>dotnet-public-api</c>, <c>dotnet-di</c> or <c>efcore-schema</c>.</param>
/// <param name="Schema">The schema of its extraction.</param>
/// <param name="Composition">Whether it loads a factory from an assembly instead of compiling a public API.</param>
/// <param name="Validate">Checks an extraction it reads, throwing when it isn't valid.</param>
internal sealed record HelperContract(string Id, string Schema, bool Composition, Action<JsonObject> Validate);

/// <summary>What <see cref="DotnetHelper.Read" /> read.</summary>
internal enum HelperReadKind
{
    /// <summary>
    /// An extraction to emit as it is: a pre-exported snapshot, the empty one of a revision without what the inputs name,
    /// one that skips a Windows-only project, or, when facts weren't asked for, the helper's.
    /// </summary>
    Extraction,

    /// <summary>The facts the helper wrote, unchecked, which the built-in's stages draw its extraction from.</summary>
    Facts,
}

/// <summary>What <see cref="DotnetHelper.Read" /> read: an extraction, or the facts the helper wrote.</summary>
/// <param name="Kind">Which of them it is.</param>
/// <param name="Value">The extraction (an object) or the facts, as JSON.</param>
internal sealed record HelperRead(HelperReadKind Kind, JsonNode? Value);

/// <summary>
/// The .NET built-ins' orchestration around the prebuilt helper (<c>Projections.Dotnet.dll</c>): the project built with
/// the repository's own <c>dotnet</c>, the helper run on that <c>dotnet</c> with the extractor request on stdin, and their
/// failures reported. The helper ships no third-party code: it borrows Roslyn from the SDK that built the project and
/// reads dependency injection and EF Core from the application's own assemblies. It ships prebuilt
/// (framework-dependent, .NET 8 or newer); extraction never restores or builds it.
/// </summary>
internal static class DotnetHelper
{
    /// <summary>The prebuilt helper's entry assembly, run as <c>dotnet Projections.Dotnet.dll</c>.</summary>
    internal const string HelperAssembly = "Projections.Dotnet.dll";

    /// <summary>Turns off NuGet's vulnerability audit for extraction builds and restores.</summary>
    internal const string NoAudit = "-p:NuGetAudit=false";

    /// <summary>
    /// Lets a Windows-only project (a <c>net8.0-windows</c> target, <c>UseWPF</c> or <c>UseWindowsForms</c>) build or
    /// restore on Linux and macOS, where the SDK otherwise refuses it with <see cref="WindowsOnlyCode" />. Only such a
    /// project gets it: it also makes a restore download the Windows targeting packs, which an offline cache or a private
    /// feed may not have.
    /// </summary>
    internal const string WindowsTargeting = "-p:EnableWindowsTargeting=true";

    /// <summary>
    /// The .NET SDK error that says a project targets Windows, which this operating system can't build or restore without
    /// <see cref="WindowsTargeting" />.
    /// </summary>
    internal const string WindowsOnlyCode = "NETSDK1100";

    /// <summary>The largest MSBuild results file the helper reads.</summary>
    internal const long MaxBuildResults = 256L * 1024 * 1024;

    /// <summary>
    /// The variable naming what the helper reads (<c>Constants.ExtractorVariable</c> in the helper): the contract's
    /// built-in, whatever the ID of the definition that runs it, since an extension that composes a built-in's library is
    /// a custom extractor with an ID of its own.
    /// </summary>
    internal const string ExtractorVariable = "PROJECTIONS_DOTNET_EXTRACTOR";

    /// <summary>
    /// The variable asking the helper for facts (<c>Constants.OutputVariable</c> in the helper), when it is
    /// <see cref="FactsOutput" />, rather than the extraction it draws itself.
    /// </summary>
    internal const string OutputVariable = "PROJECTIONS_DOTNET_OUTPUT";

    /// <summary>The <see cref="OutputVariable" /> that asks for facts.</summary>
    internal const string FactsOutput = "facts";

    /// <summary>
    /// The variable naming the prebuilt helper's entry assembly, which a built-in's program gets from the Projections that
    /// ships both; without it the helper is the one beside the library (<see cref="HelperBeside" />).
    /// </summary>
    internal const string HelperVariable = "PROJECTIONS_DOTNET_HELPER";

    /// <summary>The directory beside the library's assembly that holds the helper it ships with.</summary>
    internal const string HelperBeside = "projections-dotnet-helper";

    /// <summary>
    /// The prebuilt helper's entry assembly: <see cref="HelperVariable" /> when set, else the one in
    /// <see cref="HelperBeside" /> beside this program, and whether it is an installed distribution's.
    /// </summary>
    internal static (string Path, bool Installed) Locate() =>
        Environment.GetEnvironmentVariable(HelperVariable) is { Length: > 0 } named
            ? (named, true)
            : (Path.Join(AppContext.BaseDirectory, HelperBeside, HelperAssembly), true);

    /// <summary>
    /// MSBuild switches (17.8+, .NET SDK 8.0.100+) that make the project's real build report its compiler invocation as
    /// JSON on stdout.
    /// </summary>
    internal static readonly string[] DesignTime =
    [
        "-t:Build",
        "-p:ProvideCommandLineArgs=true",
        "-getItem:CscCommandLineArgs",
        "-getProperty:RoslynTargetsPath",
        "-getProperty:MSBuildProjectDirectory",
    ];

    /// <summary>
    /// MSBuild switches that make an application build report its output assembly and project directory, used by the
    /// host and design-time conventions.
    /// </summary>
    internal static readonly string[] Composition = ["-t:Build", "-getProperty:TargetPath", "-getProperty:MSBuildProjectDirectory"];

    /// <summary>Whether a definition with <paramref name="inputs" /> runs tools (and so needs trust): unless it reads a snapshot.</summary>
    internal static bool RequiresTrust(JsonNode? inputs) => inputs is not JsonObject named || !named.ContainsKey("snapshot");

    /// <summary>
    /// What the helper reads for <paramref name="contract" />'s built-in from the project the request's definition names:
    /// an extraction to emit as it is (a pre-exported snapshot, the empty one of a revision without the declared snapshot,
    /// project or assembly, one that skips a Windows-only project the SDK can't build here), else the helper's output: its
    /// facts, unchecked, when <paramref name="facts" />, else its extraction, checked.
    /// </summary>
    /// <param name="request">
    /// The extractor request, read keeping its JSON as received (<c>keepReceivedJson: true</c>), which the helper reads.
    /// </param>
    /// <param name="contract">What the built-in produces.</param>
    /// <param name="helperPath">The prebuilt helper's entry assembly (<see cref="HelperAssembly" />).</param>
    /// <param name="facts">Whether the helper writes facts, which the built-in's stages draw its extraction from.</param>
    /// <param name="installed">
    /// Whether the helper is an installed distribution's rather than a source checkout's, for the message when it is
    /// missing (<see cref="MissingHelper" />).
    /// </param>
    /// <param name="diagnostics">
    /// Where what <c>dotnet</c> and the helper write to stderr goes, and what a failed build said, errors first; stderr
    /// unless given.
    /// </param>
    internal static HelperRead Read(Request request, HelperContract contract, string helperPath, bool facts, bool installed = true, TextWriter? diagnostics = null)
    {
        HelperRead Parse(JsonNode? value)
        {
            var extraction = DotnetValues.Exported(value, contract.Schema);
            contract.Validate(extraction);
            return new HelperRead(HelperReadKind.Extraction, extraction);
        }

        // A revision without the declared snapshot, project or assembly (before it was added) describes nothing.
        HelperRead Absent() => Parse(DotnetValues.Extraction(contract.Schema));

        if (DotnetValues.Has(request, "snapshot"))
        {
            var snapshot = DotnetValues.Input(request, "snapshot");
            return Checked(Snapshot, null, () => request.SubjectExists(DotnetValues.Anchor(request, snapshot)))
                ? Checked(Snapshot, snapshot, () => Parse(DotnetValues.ReadJson(request, snapshot)))
                : Absent();
        }

        request.RequireTrust();
        // Validates inputs.dotnet before anything else runs.
        Dotnet.ExecutableOf(request);
        var configuration = DotnetValues.Input(request, "configuration", "Release");
        var root = request.Root;
        if (DotnetValues.Has(request, "project"))
        {
            var named = DotnetValues.Input(request, "project");
            if (!Checked(Project, null, () => request.SubjectExists(DotnetValues.Anchor(request, named))))
            {
                return Absent();
            }
        }

        var project = DotnetValues.Has(request, "project")
            ? Checked(Project, null, () => RepositoryPaths.Resolve(root, DotnetValues.Input(request, "project")))
            : null;
        if (!contract.Composition && project is null)
        {
            throw Extractor.Extractor.Fail($"{contract.Id} requires inputs.project: set it to the .NET project to build");
        }

        if (contract.Composition && AssemblyAbsent(request, contract, project))
        {
            return Absent();
        }

        if (!File.Exists(helperPath))
        {
            throw Extractor.Extractor.Fail(
                installed
                    ? "This Projections distribution was built without the prebuilt .NET helper: install a complete distribution"
                    : "The prebuilt .NET helper is missing from this source checkout: publish it with node packages/extractors/dotnet-support/scripts/publish.mjs",
                MissingHelper(helperPath, installed));
        }

        // The helper reads the request as the runner sent it, every field included: an application's own factory may
        // read it. Without it, nothing is built.
        var received = request.ReceivedJson;
        var scratch = Directory.CreateTempSubdirectory(".projections-dotnet-").FullName;
        try
        {
            return Run(request, received, contract, helperPath, facts, diagnostics ?? Console.Error, scratch, configuration, project, Parse);
        }
        catch (Exception error) when (Chains.Requirement(error) is not null)
        {
            throw Dotnet.Reported(error);
        }
        finally
        {
            Remove(scratch);
        }
    }

    /// <summary>The summary of a snapshot that can't be read.</summary>
    internal const string Snapshot = "The snapshot can't be read: fix the file inputs.snapshot names, or export it again";

    /// <summary>The summary of an <c>inputs.project</c> that isn't a project of the repository.</summary>
    internal const string Project = "inputs.project isn't a file in the repository: set it to the .NET project to build";

    /// <summary>The summary of an <c>inputs.assembly</c> that isn't an assembly of the repository.</summary>
    internal const string Assembly = "inputs.assembly isn't a path in the repository: set it to the application's assembly";

    /// <summary>
    /// What <paramref name="read" /> gives, its failure reported for <paramref name="summary" />, its message the first
    /// error's, at <paramref name="path" /> when given; a failure the extractor reported is kept, so the more precise one
    /// wins.
    /// </summary>
    private static T Checked<T>(string summary, string? path, Func<T> read)
    {
        try
        {
            return read();
        }
        catch (Exception error) when (error is not (ExtractorFailedException or OperationCanceledException))
        {
            throw Extractor.Extractor.Fail(summary, new Diagnostic { Message = error.Message, Path = path });
        }
    }

    /// <summary>
    /// Why the prebuilt helper at <paramref name="helperPath" /> isn't there: an installed distribution built without it,
    /// or a source checkout that hasn't published it.
    /// </summary>
    internal static string MissingHelper(string helperPath, bool installed) => installed
        ? $"This Projections distribution was built without the prebuilt .NET helper ({helperPath} is missing). Install a complete distribution, or rebuild Projections with the .NET 8 SDK available; extraction never builds or restores the helper"
        : $"The prebuilt .NET helper is missing from this source checkout ({helperPath}). Publish it explicitly with `node packages/extractors/dotnet-support/scripts/publish.mjs` (requires the .NET 8 SDK and NuGet access once); extraction never builds or restores the helper";

    /// <summary>
    /// Writes <paramref name="text" /> to <paramref name="diagnostics" /> as a line, unless it is empty, without the
    /// credentials of any URL in it (a package feed's, in a restore's warning).
    /// </summary>
    internal static void Diagnose(TextWriter diagnostics, string text)
    {
        text = DotnetOutput.WithoutCredentials(text);
        if (text.Length == 0)
        {
            return;
        }

        diagnostics.Write(text);
        if (!text.EndsWith('\n'))
        {
            diagnostics.Write('\n');
        }
    }

    /// <summary>Whether the failed <c>dotnet</c> command in <paramref name="error" />'s chain refused a Windows-only project (<see cref="WindowsOnlyCode" />).</summary>
    internal static bool WindowsOnly(Exception error) =>
        BuildFailure.ReportedErrors(error).Any(said => said.StartsWith($"{WindowsOnlyCode}: ", StringComparison.Ordinal));

    /// <summary>
    /// The limitation that skips the Windows-only <paramref name="project" /> whose build or restore with
    /// <see cref="WindowsTargeting" /> failed too, naming its first error: still <see cref="WindowsOnlyCode" /> when the
    /// project overrides the property, or what else it failed with, such as a Windows targeting pack its feeds don't have.
    /// </summary>
    internal static string WindowsSkip(string project, Exception error)
    {
        var first = BuildFailure.ReportedErrors(error).FirstOrDefault();
        return first switch
        {
            // Its message says to set EnableWindowsTargeting, which was already done.
            { } said when said.StartsWith(WindowsOnlyCode, StringComparison.Ordinal) =>
                $"Skipped {project} ({WindowsOnlyCode}): it targets Windows, which this operating system can't build it for even with EnableWindowsTargeting.",
            { } said => $"Skipped {project} ({said}): it targets Windows, and building it on this operating system with EnableWindowsTargeting failed.",
            null => $"Skipped {project}: it targets Windows, and building it on this operating system with EnableWindowsTargeting failed.",
        };
    }

    /// <summary>
    /// Whether the selected SDK's MSBuild supports <c>-getResultOutputFile</c> (MSBuild 17.10, .NET SDK 8.0.300). Older
    /// SDKs report results on stdout.
    /// </summary>
    internal static bool ResultsToFile(Request request, string directory, Dotnet dotnet)
    {
        var output = dotnet.Run(request, directory, ["msbuild", "-version", "-nologo"], null);
        var version = (Text.Lines(output).LastOrDefault() ?? "").Trim();
        var parts = version.Split('.');
        return Text.Unsigned(parts[0]) is { } major and <= uint.MaxValue
            && parts.Length > 1
            && Text.Unsigned(parts[1]) is { } minor and <= uint.MaxValue
            && (major, minor).CompareTo((17UL, 10UL)) >= 0;
    }

    /// <summary>
    /// Checks a composition built-in's inputs: the assembly (by default, with a project, the build's
    /// <c>$(TargetPath)</c>), the factory, the context and the environment; whether the assembly it names without a
    /// project is absent from the revision.
    /// </summary>
    private static bool AssemblyAbsent(Request request, HelperContract contract, string? project)
    {
        if (project is null || DotnetValues.Has(request, "assembly"))
        {
            var assembly = DotnetValues.Input(request, "assembly");
            if (project is not null)
            {
                Checked(Assembly, null, () => RepositoryPaths.Normalize(assembly));
            }
            else
            {
                if (!Checked(Assembly, null, () => request.SubjectExists(DotnetValues.Anchor(request, assembly))))
                {
                    return true;
                }

                Checked(Assembly, null, () => RepositoryPaths.Resolve(request.Root, assembly));
            }
        }

        // Without an explicit factory, the helper uses the application's own host (and, for EF Core, design-time
        // factories), as `dotnet ef` does.
        var type = DotnetValues.Has(request, "factoryType");
        if (type != DotnetValues.Has(request, "factoryMethod"))
        {
            throw Extractor.Extractor.Fail(
                "inputs.factoryType and inputs.factoryMethod go together: set both, or neither to use the application's host",
                $"{contract.Id} requires inputs.factoryType and inputs.factoryMethod together, or neither to use the application's host");
        }

        if (type)
        {
            DotnetValues.Input(request, "factoryType");
            DotnetValues.Input(request, "factoryMethod");
        }

        foreach (var name in new[] { "context", "environment" })
        {
            if (DotnetValues.Has(request, name))
            {
                DotnetValues.Input(request, name);
            }
        }

        return false;
    }

    /// <summary>
    /// Builds <paramref name="project" />, when there is one, in <paramref name="scratch" />, then runs the helper with the
    /// request (<paramref name="received" />) on stdin.
    /// </summary>
    private static HelperRead Run(
        Request request,
        ReadOnlyMemory<byte> received,
        HelperContract contract,
        string helperPath,
        bool facts,
        TextWriter diagnostics,
        string scratch,
        string configuration,
        string? project,
        Func<JsonNode?, HelperRead> parse)
    {
        var root = request.Root;
        var artifacts = Path.Join(scratch, "application");
        Directory.CreateDirectory(artifacts);
        var dotnet = Dotnet.Create(request, scratch, diagnostics);
        string[] flags =
        [
            // An audit warning about a vulnerable package fails an older revision under TreatWarningsAsErrors, and says
            // nothing about its structure.
            NoAudit,
            "-p:UseSharedCompilation=false",
            "-nodeReuse:false",
            "--disable-build-servers",
            "--nologo",
            "--verbosity",
            "quiet",
        ];
        if (project is not null)
        {
            // The project as the definition names it, for a failure that names no other.
            var projectName = DotnetValues.Input(request, "project");
            dotnet.UsePackages(request, Path.GetDirectoryName(project) ?? root, scratch);
            List<string> arguments =
            [
                "build",
                project,
                "--artifacts-path",
                artifacts,
                "--configuration",
                configuration,
                "-p:CopyLocalLockFileAssemblies=true",
                .. flags,
            ];
            if (DotnetValues.Has(request, "framework"))
            {
                arguments.AddRange(["--framework", DotnetValues.Input(request, "framework")]);
            }
            else
            {
                string evaluated;
                try
                {
                    evaluated = dotnet.RunUnabridged(request, root,
                    [
                        "msbuild", project, "-nologo", "-nodeReuse:false",
                        $"-p:Configuration={configuration}", $"-p:ArtifactsPath={artifacts}",
                        "-p:CopyLocalLockFileAssemblies=true", "-p:UseSharedCompilation=false", NoAudit,
                        "-getProperty:TargetFramework,TargetFrameworks",
                    ], null);
                }
                catch (Exception error)
                {
                    throw BuildFailure.Build(request, projectName, error, diagnostics);
                }

                var start = evaluated.StartsWith('{') ? 0 : evaluated.IndexOf("\n{", StringComparison.Ordinal) + 1;
                if (start == 0 && !evaluated.StartsWith('{'))
                {
                    throw new InvalidOperationException("MSBuild did not report target framework properties");
                }

                var properties = DotnetValues.ParseJson(evaluated[start..])?["Properties"]
                    ?? throw new InvalidOperationException("MSBuild did not report target framework properties");
                var single = properties["TargetFramework"]?.GetValue<string>()
                    ?? throw new InvalidOperationException("MSBuild did not report TargetFramework");
                var plural = properties["TargetFrameworks"]?.GetValue<string>()
                    ?? throw new InvalidOperationException("MSBuild did not report TargetFrameworks");
                var frameworks = plural.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                if (single.Length == 0 && frameworks.Length == 1)
                {
                    arguments.AddRange(["--framework", frameworks[0]]);
                }
            }

            // The successful build reports what the helper needs as JSON: for the public API, its exact csc arguments and
            // compiler location, which the helper replays with that SDK's Roslyn instead of re-evaluating MSBuild.
            arguments.AddRange(contract.Composition ? Composition : DesignTime);
            var build = Path.Join(scratch, "build.json");
            // The compiler arguments grow with the project; where MSBuild can write them to a file, they are not bounded
            // by the tool stdout limit.
            var toFile = !contract.Composition && ResultsToFile(request, root, dotnet);
            if (toFile)
            {
                arguments.Add($"-getResultOutputFile:{build}");
            }

            string output;
            try
            {
                output = dotnet.RunUnabridged(request, root, arguments, null);
            }
            catch (Exception error) when (!contract.Composition && WindowsOnly(error))
            {
                // A Windows-only project the SDK refuses on this operating system compiles with EnableWindowsTargeting,
                // so its public API is read; any other project builds without it, since it makes a restore download the
                // Windows targeting packs, which the feeds may not have. An application's services and model need it to
                // run, which the Windows desktop runtime it needs can't here, so they keep the SDK's error.
                arguments.Add(WindowsTargeting);
                try
                {
                    output = dotnet.RunUnabridged(request, root, arguments, null);
                }
                catch (Exception retried)
                {
                    // Its limitation is told from all the retry said.
                    var limitation = WindowsSkip(projectName, retried);
                    return parse(DotnetValues.Extraction(contract.Schema, new JsonObject { ["limitations"] = new JsonArray(limitation) }));
                }
            }
            catch (Exception error)
            {
                throw BuildFailure.Build(request, projectName, error, diagnostics);
            }

            if (toFile)
            {
                if (RepositoryPaths.RegularFileLength(build) is not { } length)
                {
                    throw new InvalidOperationException("MSBuild did not write the requested build results");
                }

                if (length > MaxBuildResults)
                {
                    throw new InvalidOperationException($"MSBuild build results exceed {Text.Number(MaxBuildResults)} bytes");
                }
            }
            else
            {
                File.WriteAllText(build, output);
            }

            dotnet.Environment["PROJECTIONS_DOTNET_BUILD"] = build;
        }

        dotnet.Environment["PROJECTIONS_DOTNET_ARTIFACTS"] = artifacts;
        dotnet.Environment[ExtractorVariable] = contract.Id;
        if (facts)
        {
            dotnet.Environment[OutputVariable] = FactsOutput;
        }

        // The prebuilt framework-dependent helper runs directly on the repository's own .NET installation; it is never
        // restored or built here.
        string written;
        try
        {
            written = dotnet.RunUnabridged(request, root, [helperPath], received);
        }
        catch (Exception error)
        {
            // Its summary is found in what it said as the runner kept it, before anything is taken out of that; the
            // failure names its exception's type, and what it said goes to the run's log.
            throw DotnetOutput.HelperFailure(error, diagnostics);
        }

        var value = DotnetValues.ParseJson(written);
        return facts ? new HelperRead(HelperReadKind.Facts, value) : parse(value);
    }

    /// <summary>Removes the private build directory <paramref name="scratch" />, as far as it can.</summary>
    private static void Remove(string scratch)
    {
        try
        {
            Directory.Delete(scratch, recursive: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // A file a build still holds stays in the temporary directory, outside the examined revision.
        }
    }
}
