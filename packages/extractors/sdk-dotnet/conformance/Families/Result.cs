using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractor.Conformance;

/// <summary>
/// A result case: an extractor run as a process of its own through <see cref="Extractor.Run(Func{Request, Extraction}, bool, Summaries)"/>,
/// on the case's request naming a result file, that prints around publishing, runs its child, then fails or returns
/// its extraction. Its answer is its exit code and what it wrote to stdout; the runner reads its result.
/// </summary>
internal static class ResultFamily
{
    /// <summary>The environment variable that hands the case to the extractor this driver runs as.</summary>
    private const string Case = "PROJECTIONS_CONFORMANCE_CASE";

    /// <summary>The argument that runs this driver as the case's extractor.</summary>
    internal const string Argument = "--result";

    internal static JsonNode? Answer(JsonObject testCase)
    {
        var start = new ProcessStartInfo(Environment.ProcessPath!)
        {
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            UseShellExecute = false,
        };
        // Run with `dotnet`, the driver is its assembly.
        if (Path.GetFileNameWithoutExtension(Environment.ProcessPath) == "dotnet")
        {
            start.ArgumentList.Add(typeof(ResultFamily).Assembly.Location);
        }

        start.ArgumentList.Add(Argument);
        start.Environment[Case] = testCase.ToJsonString();
        using var process = Process.Start(start) ?? throw new InvalidOperationException("the extractor didn't start");
        process.StandardInput.Write(testCase["stdin"]!.ToJsonString());
        process.StandardInput.Close();
        var stdout = process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        return new JsonObject { ["exit"] = process.ExitCode, ["stdout"] = stdout };
    }

    /// <summary>The case's extractor, run as this process: its exit code.</summary>
    internal static int Publishing()
    {
        var testCase = JsonNode.Parse(Environment.GetEnvironmentVariable(Case)!)!.AsObject();
        var code = Extractor.Run(_ =>
        {
            if (testCase["print"]?["before"]?.GetValue<string>() is { } before)
            {
                Console.Out.WriteLine(before);
            }

            if (testCase["child"]?["command"]?.AsArray() is { } command)
            {
                var child = new ProcessStartInfo(command[0]!.GetValue<string>()) { UseShellExecute = false };
                foreach (var argument in command.Skip(1))
                {
                    child.ArgumentList.Add(argument!.GetValue<string>());
                }

                using var running = Process.Start(child) ?? throw new InvalidOperationException("the child didn't start");
                running.WaitForExit();
            }

            if (testCase["fail"]?.GetValue<string>() is { } summary)
            {
                throw Extractor.Fail(summary);
            }

            var fields = new JsonObject
            {
                ["protocolVersion"] = Contract.ProtocolVersion,
                ["schema"] = Contract.DefaultSchema,
                ["entities"] = testCase["entities"]?.DeepClone() ?? new JsonArray(),
                ["relationships"] = new JsonArray(),
            };
            return fields.Deserialize<Extraction>() ?? throw new InvalidOperationException("the extraction is null");
        });
        if (testCase["print"]?["after"]?.GetValue<string>() is { } after)
        {
            Console.Out.WriteLine(after);
        }

        return code;
    }
}
