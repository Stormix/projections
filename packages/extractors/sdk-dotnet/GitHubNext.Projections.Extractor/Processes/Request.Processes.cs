using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace GitHubNext.Projections.Extractor;

public sealed partial class Request
{
    /// <summary>
    /// The variables every tool's base environment copies from this process when it has them: the search path, the
    /// Windows directory, the temporary directory the runner gives the extractor, the toolchain caches the runner
    /// gives every extractor (Go's build and module caches, Cargo's target directory, and the list of those it set),
    /// and on Windows the machine's locations and settings the runner gives every extractor and the empty stand-ins
    /// for the user's data folders it gives one unless the definition grants the real ones; and, offline, the
    /// ecosystems' offline variables the runner sets.
    /// </summary>
    private static readonly string[] BaseVariables =
    [
        "PATH",
        "SystemRoot",
        "TMPDIR",
        "TMP",
        "TEMP",
        "GOCACHE",
        "GOMODCACHE",
        "CARGO_TARGET_DIR",
        "PROJECTIONS_TOOLCHAIN_CACHES",
        "SystemDrive",
        "windir",
        "ProgramFiles",
        "ProgramFiles(x86)",
        "ProgramW6432",
        "CommonProgramFiles",
        "CommonProgramFiles(x86)",
        "CommonProgramW6432",
        "ProgramData",
        "ALLUSERSPROFILE",
        "PROCESSOR_ARCHITECTURE",
        "PROCESSOR_ARCHITEW6432",
        "PATHEXT",
        "ComSpec",
        "NUMBER_OF_PROCESSORS",
        "OS",
        "APPDATA",
        "LOCALAPPDATA",
        // Set only offline (--offline), by the runner, so the tools an extractor runs download nothing where they can.
        "CARGO_NET_OFFLINE",
        "GOPROXY",
        "GONOPROXY",
        "npm_config_offline",
        "YARN_ENABLE_OFFLINE_MODE",
        "COREPACK_ENABLE_NETWORK",
        "PIP_NO_INDEX",
        "UV_OFFLINE",
        "COMPOSER_DISABLE_NETWORK",
        "MAVEN_ARGS",
        "GIT_NO_LAZY_FETCH",
    ];

    /// <summary>The variables tools read from this process, when not this process's own (for tests).</summary>
    private IReadOnlyDictionary<string, string>? processEnvironment;

    /// <summary>
    /// The most a tool may write to stdout: what the extractor itself may write, the definition's
    /// <c>execution.maxOutputBytes</c> (<see cref="Contract.DefaultStdout" /> unless it says otherwise, never more than
    /// <see cref="Contract.MaxStdout" />). A tool whose output becomes the extraction can't usefully write more, and the
    /// setting that raises one raises both.
    /// </summary>
    [JsonIgnore]
    public int MaxToolOutput
    {
        get
        {
            if (ExecutionSettings()?["maxOutputBytes"] is JsonValue value && value.TryGetValue<ulong>(out var bytes))
            {
                return (int)Math.Clamp(bytes, 1, (ulong)Contract.MaxStdout);
            }

            return Contract.DefaultStdout;
        }
    }

    /// <summary>The names of the environment variables the definition grants its tools (<c>execution.environment</c>).</summary>
    /// <exception cref="InvalidOperationException"><c>execution.environment</c> isn't an array of strings.</exception>
    [JsonIgnore]
    public IReadOnlyList<string> GrantedVariables
    {
        get
        {
            var granted = ExecutionSettings()?["environment"];
            if (granted is null)
            {
                return [];
            }

            if (granted is not JsonArray names || names.Any(name => name?.GetValueKind() != System.Text.Json.JsonValueKind.String))
            {
                throw new InvalidOperationException("The definition's execution.environment must be an array of variable names");
            }

            return [.. names.Select(name => name!.GetValue<string>())];
        }
    }

    /// <summary>
    /// Fails unless the run is trusted (<c>--trust</c>): call it immediately before running ecosystem tools or
    /// repository code. <see cref="Run(ToolCommand, bool)" /> calls it unless told the tool needs no trust.
    /// </summary>
    /// <exception cref="InvalidOperationException">The run isn't trusted.</exception>
    public void RequireTrust()
    {
        if (!Capabilities.Trusted)
        {
            var id = Projection.Definition["id"] is JsonValue value && value.TryGetValue<string>(out var named) ? named : "Extractor";
            throw new InvalidOperationException($"{id} executes ecosystem tools or repository code; review it and pass --trust.");
        }
    }

    /// <summary>
    /// The environment a tool runs with: the base one (a UTF-8 locale, UTC, and <c>PATH</c>, <c>SystemRoot</c>, the
    /// temporary directory and toolchain caches the runner gives the extractor, and on Windows its machine locations
    /// and user folder stand-ins) plus each of <paramref name="names" />
    /// this process has, all with this process's values.
    /// </summary>
    public IReadOnlyDictionary<string, string> ToolEnvironment(IEnumerable<string> names)
    {
        ArgumentNullException.ThrowIfNull(names);
        var comparer = OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal;
        var environment = new Dictionary<string, string>(comparer)
        {
            ["LANG"] = "C.UTF-8",
            ["LC_ALL"] = "C.UTF-8",
            ["TZ"] = "UTC",
        };
        foreach (var name in BaseVariables.Concat(names))
        {
            if (ProcessVariable(name) is { } value)
            {
                environment[name] = value;
            }
        }

        return environment;
    }

    /// <summary>
    /// Runs <paramref name="command" /> in the runner's supervision, after checking trust (unless
    /// <paramref name="requireTrust" /> is <see langword="false" />, for a tool that runs no repository code): in the
    /// project's directory unless it names another, with <see cref="ToolEnvironment" /> of the
    /// <see cref="GrantedVariables" /> and its own variables over them, and stdout bounded by
    /// <see cref="MaxToolOutput" />.
    /// </summary>
    /// <returns>Its stdout, and the end of its stderr.</returns>
    /// <exception cref="InvalidOperationException">
    /// The run isn't trusted, the definition's grants are malformed, or the command sets both stdins.
    /// </exception>
    /// <exception cref="ToolNotStartedException">The tool didn't start.</exception>
    /// <exception cref="ToolFailedException">The tool exited with a status other than 0.</exception>
    /// <exception cref="ToolOutputTooLargeException">The tool wrote more to stdout than the extraction may read.</exception>
    /// <exception cref="ToolException">The tool's stdout isn't UTF-8.</exception>
    public ToolOutput Run(ToolCommand command, bool requireTrust = true)
    {
        ArgumentNullException.ThrowIfNull(command);
        if (requireTrust)
        {
            RequireTrust();
        }

        var environment = new Dictionary<string, string>(ToolEnvironment(GrantedVariables), OperatingSystem.IsWindows() ? StringComparer.OrdinalIgnoreCase : StringComparer.Ordinal);
        foreach (var (name, value) in command.Environment)
        {
            environment[name] = value;
        }

        var extraction = MaxToolOutput;
        // The command's own cap, when it is lower than the extraction's and so the limit the tool is held to.
        var capped = command.MaxStdout < extraction;
        var limit = capped ? command.MaxStdout!.Value : extraction;
        int? extractionLimit = capped ? extraction : null;
        var directory = command.WorkingDirectory ?? System.IO.Path.Join(RevisionRoot(), ProjectOfRevision());
        return command.Purposed(() => ToolRunner.Run(command.Tool, command.Arguments, directory, command.Input(), environment, limit, extractionLimit));
    }

    /// <summary>Runs <paramref name="tool" /> with <paramref name="arguments" /> as <see cref="Run(ToolCommand, bool)" /> does, after checking trust.</summary>
    /// <returns>Its stdout, and the end of its stderr.</returns>
    public ToolOutput Run(string tool, params IEnumerable<string> arguments) => Run(new ToolCommand(tool, arguments));

    /// <summary>This request with tools reading <paramref name="environment" /> in place of this process's variables.</summary>
    internal Request WithProcessEnvironment(IReadOnlyDictionary<string, string> environment)
    {
        processEnvironment = environment;
        return this;
    }

    /// <summary>The value this process has for the variable <paramref name="name" />, if any.</summary>
    private string? ProcessVariable(string name)
    {
        if (processEnvironment is null)
        {
            return System.Environment.GetEnvironmentVariable(name);
        }

        return processEnvironment.TryGetValue(name, out var value) ? value : null;
    }

    /// <summary>The definition's <c>execution</c> settings, when it has them.</summary>
    private JsonObject? ExecutionSettings() => Projection.Definition["execution"] as JsonObject;
}
