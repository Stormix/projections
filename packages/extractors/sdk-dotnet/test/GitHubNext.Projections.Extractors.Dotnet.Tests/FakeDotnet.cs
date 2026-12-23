using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractors.Dotnet.Tests;

/// <summary>
/// A repository with <c>App.csproj</c>, an installed prebuilt helper, and a fake <c>dotnet</c> that records each run's
/// arguments, environment and stdin, and answers as the test configures it (what <c>nuget locals</c>,
/// <c>msbuild -version</c>, the build and the helper write, and whether they fail): a shell script on Unix, and on
/// Windows a batch file that runs the recording program (<c>GitHubNext.Projections.Extractors.Dotnet.Recorder</c>).
/// </summary>
internal sealed class FakeDotnet : IDisposable
{
    /// <summary>As <c>dotnet build</c> reports a Windows-only project off Windows, with the SDK's path before it.</summary>
    internal const string Netsdk1100 = "/usr/share/dotnet/sdk/8.0.100/Sdks/Microsoft.NET.Sdk/targets/Microsoft.NET.Sdk.FrameworkReferenceResolution.targets(90,5): error NETSDK1100: To build a project targeting Windows on this operating system, set the EnableWindowsTargeting property to true.";

    /// <summary>What a successful build reports.</summary>
    private const string Results = """{"Properties":{},"Items":{}}""";

    /// <summary>What a successful helper writes.</summary>
    private const string HelperOutput = """{"protocolVersion":0,"schema":"api/v0","entities":[],"relationships":[],"metadata":{}}""";

    /// <summary>Where the fake keeps its answers and records its runs.</summary>
    private readonly string fake;

    /// <summary>A fixture named <paramref name="name" />, whose fake is the recording program when <paramref name="recorder" /> (always on Windows).</summary>
    internal FakeDotnet(string name, bool recorder = false)
    {
        Root = Directory.CreateTempSubdirectory($"dotnet-support-{name}-").FullName;
        Repository = Path.Join(Root, "repository");
        Directory.CreateDirectory(Repository);
        File.WriteAllText(Path.Join(Repository, "App.csproj"), "<Project />");
        var helpers = Path.Join(Root, "collectors", "helpers", "dotnet");
        Directory.CreateDirectory(helpers);
        Helper = Path.Join(helpers, DotnetHelper.HelperAssembly);
        File.WriteAllText(Helper, "");
        fake = Path.Join(Root, "fake");
        Directory.CreateDirectory(fake);
        Executable = OperatingSystem.IsWindows() ? WindowsScript() : recorder ? UnixRecorderScript() : UnixScript();
    }

    /// <summary>The fixture's directory, which holds all of it.</summary>
    internal string Root { get; }

    /// <summary>The examined revision's root.</summary>
    internal string Repository { get; }

    /// <summary>The installed prebuilt helper.</summary>
    internal string Helper { get; }

    /// <summary>The fake <c>dotnet</c>, an absolute path.</summary>
    internal string Executable { get; }

    /// <summary>The variables the definition grants, which this process has.</summary>
    internal Dictionary<string, string> User { get; } = new(StringComparer.Ordinal);

    /// <summary>What <c>dotnet nuget locals</c> reports when the repository configures a folder.</summary>
    internal string? RepositoryPackages { get; set; }

    /// <summary>Whether the build leaves a named pipe where MSBuild writes its results (on Unix).</summary>
    internal bool ResultsPipe { get; set; }

    /// <summary>Whether the build leaves its results file read-only (on Unix).</summary>
    internal bool ResultsReadOnly { get; set; }

    /// <summary>What a failing <c>dotnet nuget locals</c> writes to stderr.</summary>
    internal string? FailedNuget { get; set; }

    /// <summary>The version <c>dotnet msbuild -version</c> reports.</summary>
    internal string Msbuild { get; set; } = "17.11.48.46605";

    /// <summary>The evaluated target framework properties.</summary>
    internal string Frameworks { get; set; } = "";

    /// <summary>The evaluated singular target framework.</summary>
    internal string Framework { get; set; } = "";

    /// <summary>What a failing <c>dotnet build</c> writes to stdout.</summary>
    internal string? FailedBuild { get; set; }

    /// <summary>
    /// Whether the project is Windows-only: its build without EnableWindowsTargeting fails with NETSDK1100, and with it
    /// writes <see cref="WindowsFailure" />, if any.
    /// </summary>
    internal bool Windows { get; set; }

    /// <summary>What the build with EnableWindowsTargeting writes when it fails too.</summary>
    internal string? WindowsFailure { get; set; }

    /// <summary>What the helper writes to stdout when it succeeds; an empty extraction unless set.</summary>
    internal string? HelperWrites { get; set; }

    /// <summary>What the helper writes to stderr when it fails.</summary>
    internal string? FailedHelper { get; set; }

    /// <summary>What each kind of run (<c>nuget</c>, <c>msbuild</c>, <c>build</c>, <c>helper</c>) writes to stderr when it succeeds.</summary>
    internal Dictionary<string, string> Warnings { get; } = new(StringComparer.Ordinal);

    /// <summary>The JSON of the request <see cref="Request" /> made last.</summary>
    internal string? LastRequest { get; private set; }

    /// <summary>Top-level fields the request has besides those the protocol defines.</summary>
    internal JsonObject Envelope { get; } = [];

    /// <summary>What <c>dotnet</c> and the helper wrote to stderr, and what a failed build said, errors first.</summary>
    internal StringWriter Diagnostics { get; } = new();

    /// <summary>The project's path as the build names it.</summary>
    internal string Project => Path.Join(Repository, "App.csproj");

    /// <summary>What <paramref name="contract" />'s built-in reads with <paramref name="inputs" /> (by default, App.csproj with this <c>dotnet</c>).</summary>
    internal HelperRead Collect(HelperContract contract, JsonObject? inputs = null, bool installed = true, bool keepReceivedJson = true, bool facts = false)
    {
        Configure();
        inputs ??= new JsonObject { ["project"] = "App.csproj", ["dotnet"] = Executable };
        return DotnetHelper.Read(Request(inputs, contract.Id, keepReceivedJson: keepReceivedJson), contract, Helper, facts, installed, Diagnostics);
    }

    /// <summary>A request in the repository for a definition of <paramref name="extractor" /> with <paramref name="inputs" />, granting <see cref="User" />.</summary>
    internal Extractor.Request Request(JsonObject inputs, string extractor, bool trusted = true, bool keepReceivedJson = true)
    {
        var definition = new JsonObject
        {
            ["id"] = "api",
            ["extractor"] = extractor,
            ["inputs"] = inputs,
            ["execution"] = new JsonObject { ["environment"] = new JsonArray([.. User.Keys.Select(name => JsonValue.Create(name))]) },
        };
        var request = new JsonObject
        {
            ["protocolVersion"] = 0,
            ["projection"] = new JsonObject { ["id"] = "api", ["definition"] = definition },
            ["repository"] = new JsonObject
            {
                ["mode"] = "materialized",
                ["root"] = Repository,
                ["revision"] = new JsonObject { ["kind"] = "commit", ["ref"] = "HEAD", ["commit"] = "0123", ["dirty"] = false },
            },
            ["capabilities"] = new JsonObject { ["trusted"] = trusted, ["network"] = false },
        };
        foreach (var (name, value) in Envelope)
        {
            request[name] = value?.DeepClone();
        }

        var environment = new Dictionary<string, string>(User);
        if (OperatingSystem.IsWindows())
        {
            // cmd.exe runs the fake.
            foreach (var name in new[] { "PATH", "SystemRoot", "ComSpec" })
            {
                if (Environment.GetEnvironmentVariable(name) is { } value)
                {
                    environment[name] = value;
                }
            }
        }

        LastRequest = request.ToJsonString();
        return Extractor.Request.Read(LastRequest, keepReceivedJson).WithProcessEnvironment(environment);
    }

    /// <summary>Each run's argv, the fake <c>dotnet</c> first.</summary>
    internal List<List<string>> Runs() => [.. Numbers().Select(run => (List<string>)[Executable, .. File.ReadAllLines(Path.Join(fake, $"argv.{run}"))])];

    /// <summary>Each run's environment.</summary>
    internal List<Dictionary<string, string>> Environments() =>
        [.. Numbers().Select(run => File.ReadAllLines(Path.Join(fake, $"env.{run}"))
            .Where(line => line.IndexOf('=', StringComparison.Ordinal) > 0)
            .Select(line => line.Split('=', 2))
            .GroupBy(pair => pair[0], StringComparer.Ordinal)
            .ToDictionary(group => group.Key, group => group.Last()[1], StringComparer.Ordinal))];

    /// <summary>What the helper's run (the <paramref name="run" />th, from 1) read on stdin.</summary>
    internal string Stdin(int run) => File.ReadAllText(Path.Join(fake, $"stdin.{run}"));

    public void Dispose()
    {
        Diagnostics.Dispose();
        try
        {
            Directory.Delete(Root, recursive: true);
        }
        catch (IOException)
        {
            // A temporary directory left behind is harmless.
        }
    }

    /// <summary>The numbers of the runs so far, from 1.</summary>
    private IEnumerable<int> Numbers()
    {
        var count = Path.Join(fake, "count");
        return Enumerable.Range(1, File.Exists(count) ? int.Parse(File.ReadAllText(count).Trim(), System.Globalization.CultureInfo.InvariantCulture) : 0);
    }

    /// <summary>Writes the fake's answers for the next run.</summary>
    private void Configure()
    {
        File.WriteAllText(Path.Join(fake, "results.json"), Results);
        Mark("results.pipe", ResultsPipe);
        Mark("results.read-only", ResultsReadOnly);

        Answer("msbuild", $"MSBuild version {Msbuild}\n{Msbuild}\n", Warnings.GetValueOrDefault("msbuild"));
        Answer("frameworks", new JsonObject { ["Properties"] = new JsonObject { ["TargetFramework"] = Framework, ["TargetFrameworks"] = Frameworks } }.ToJsonString());
        if (FailedNuget is not null)
        {
            Answer("nuget", "", FailedNuget, 1);
        }
        else
        {
            Answer("nuget", RepositoryPackages is null ? null : $"global-packages: {RepositoryPackages}/\n", Warnings.GetValueOrDefault("nuget"));
        }
        Answer("helper", FailedHelper is null ? HelperWrites ?? HelperOutput : "", FailedHelper ?? Warnings.GetValueOrDefault("helper"), FailedHelper is null ? 0 : 1);
        if (Windows)
        {
            Answer("build", $"{Netsdk1100} [{Project}]\n", code: 1);
            Answer("build-windows", WindowsFailure, WindowsFailure is null ? Warnings.GetValueOrDefault("build") : null, WindowsFailure is null ? 0 : 1);
        }
        else
        {
            Answer("build", FailedBuild, FailedBuild is null ? Warnings.GetValueOrDefault("build") : null, FailedBuild is null ? 0 : 1);
            Answer("build-windows", null);
        }
    }

    /// <summary>Leaves the marker file <paramref name="name" /> for the script when <paramref name="set" />, else removes it.</summary>
    private void Mark(string name, bool set)
    {
        if (set)
        {
            File.WriteAllText(Path.Join(fake, name), "");
        }
        else
        {
            File.Delete(Path.Join(fake, name));
        }
    }

    /// <summary>What the fake writes for <paramref name="run" />: <paramref name="stdout" /> (else its default), <paramref name="stderr" /> and its exit code.</summary>
    private void Answer(string run, string? stdout, string? stderr = null, int code = 0)
    {
        void Write(string extension, string? content)
        {
            var file = Path.Join(fake, $"{run}.{extension}");
            if (content is null)
            {
                File.Delete(file);
            }
            else
            {
                File.WriteAllText(file, content);
            }
        }

        Write("out", stdout);
        Write("err", stderr);
        Write("code", code == 0 ? null : $"{code}\n");
    }

    private string UnixScript()
    {
        var script = Path.Join(Root, "dotnet");
        File.WriteAllText(script, $$"""
            #!/bin/sh
            fake='{{fake}}'
            n=0
            if [ -f "$fake/count" ]; then read n < "$fake/count"; fi
            n=$((n + 1))
            echo "$n" > "$fake/count"
            : > "$fake/argv.$n"
            for argument in "$@"; do printf '%s\n' "$argument" >> "$fake/argv.$n"; done
            /usr/bin/env > "$fake/env.$n"
            case "$1" in
              nuget) run=$1 ;;
              msbuild)
                run=msbuild
                for argument in "$@"; do
                  if [ "$argument" = "-getProperty:TargetFramework,TargetFrameworks" ]; then run=frameworks; fi
                done ;;
              build)
                run=build
                for argument in "$@"; do
                  if [ "$argument" = "-p:EnableWindowsTargeting=true" ]; then run=build-windows; fi
                done ;;
              *) run=helper; /bin/cat > "$fake/stdin.$n" ;;
            esac
            code=0
            if [ -f "$fake/$run.code" ]; then read code < "$fake/$run.code"; fi
            if [ -f "$fake/$run.out" ]; then
              /bin/cat "$fake/$run.out"
            elif [ "$run" = nuget ]; then
              printf 'global-packages: %s/\n' "$DOTNET_CLI_HOME/.nuget/packages"
            elif [ "$code" = 0 ] && [ "$run" != msbuild ] && [ "$run" != helper ]; then
              results=
              for argument in "$@"; do
                case "$argument" in -getResultOutputFile:*) results=${argument#-getResultOutputFile:} ;; esac
              done
              if [ -n "$results" ]; then
                if [ -f "$fake/results.pipe" ]; then /usr/bin/mkfifo "$results"; else /bin/cat "$fake/results.json" > "$results"; fi
                if [ -f "$fake/results.read-only" ]; then /bin/chmod 444 "$results"; fi
                echo "Build succeeded."
              else
                /bin/cat "$fake/results.json"
              fi
            fi
            if [ -f "$fake/$run.err" ]; then /bin/cat "$fake/$run.err" >&2; fi
            exit "$code"

            """);
        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        return script;
    }

    /// <summary>
    /// The fake as a Windows batch file, which runs the recording program (<see cref="Recorder" />) on the .NET that runs
    /// the tests. It passes its arguments on with <c>%*</c>, the command line as the caller wrote it, rather than
    /// cmd.exe's <c>%1</c>, which splits an argument at <c>=</c>, <c>;</c> and <c>,</c>: dotnet's own parsing then gives the
    /// recorder the argv a real <c>dotnet.exe</c> receives. (cmd.exe still reads <c>&amp;</c>, <c>|</c>, <c>&lt;</c>,
    /// <c>&gt;</c> and <c>^</c> outside quotes, which the tests' arguments don't have.)
    /// </summary>
    private string WindowsScript()
    {
        var script = Path.Join(Root, "dotnet.cmd");
        var (muxer, recorder) = Recorder();
        File.WriteAllText(script, $"""
            @"{muxer}" "{recorder}" "{fake}" %*
            @exit /b %ERRORLEVEL%

            """.ReplaceLineEndings("\r\n"));
        return script;
    }

    /// <summary>The fake as a shell script that runs the recording program (<see cref="Recorder" />), as Windows runs it.</summary>
    private string UnixRecorderScript()
    {
        var script = Path.Join(Root, "dotnet");
        var (muxer, recorder) = Recorder();
        File.WriteAllText(script, $"""
            #!/bin/sh
            exec '{muxer}' '{recorder}' '{fake}' "$@"

            """);
        if (!OperatingSystem.IsWindows())
        {
            File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        return script;
    }

    /// <summary>
    /// The <c>dotnet</c> that runs the tests (the muxer of the runtime they run on, which finds that runtime beside
    /// itself whatever <c>DOTNET_ROOT</c> the extraction sets) and the recording program built beside them.
    /// </summary>
    private static (string Muxer, string Recorder) Recorder()
    {
        var root = Path.GetFullPath(Path.Join(System.Runtime.InteropServices.RuntimeEnvironment.GetRuntimeDirectory(), "..", "..", ".."));
        var muxer = Path.Join(root, OperatingSystem.IsWindows() ? "dotnet.exe" : "dotnet");
        var recorder = Path.Join(AppContext.BaseDirectory, "GitHubNext.Projections.Extractors.Dotnet.Recorder.dll");
        Assert.True(File.Exists(muxer), $"The tests' dotnet is at {muxer}");
        Assert.True(File.Exists(recorder), $"The recording fake is built at {recorder}");
        return (muxer, recorder);
    }
}
