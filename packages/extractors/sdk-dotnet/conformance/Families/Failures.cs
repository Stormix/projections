using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractor.Conformance;

/// <summary>
/// A failures case: an extractor run as
/// <see cref="Extractor.RunAsync(Func{Request, Task{Extraction}}, bool, Summaries)"/> runs one, on the case's request,
/// that warns and then fails as the case says, or throws its exception, each message's the one around the next's. Its
/// answer is the failure report it wrote on stdout and its exit code.
/// </summary>
internal static class FailuresFamily
{
    /// <summary>How many characters of what a failed tool wrote a failures case's <c>quote</c> keeps.</summary>
    private const int QuotedChars = 60;

    internal static JsonNode? Answer(JsonObject testCase)
    {
        using var stdout = new MemoryStream();
        using var stderr = new StringWriter();
        var exit = Extractor.RunAsync(
                request => Task.FromResult(Failing(request, testCase)),
                () => Request.Read(testCase["stdin"]!.ToJsonString()),
                stdout,
                stderr,
                testCase["summaries"]?.GetValue<string>() == "messages" ? Summaries.Messages : Summaries.Sdk)
            .GetAwaiter()
            .GetResult();
        return new JsonObject { ["exit"] = exit, ["report"] = JsonNode.Parse(stdout.ToArray()), ["stderr"] = stderr.ToString() };
    }

    private static Extraction Failing(Request request, JsonObject testCase)
    {
        foreach (var warning in testCase["warnings"]?.AsArray() ?? [])
        {
            request.Warn(ProtocolFamily.Diagnostic(warning));
        }

        if (testCase["fail"] is JsonArray fail)
        {
            throw Extractor.Fail(fail[0]!.GetValue<string>(), fail.Count > 1 ? ProtocolFamily.Diagnostic(fail[1]) : null);
        }

        if (testCase["tools"] is JsonArray tools)
        {
            throw Wrapped(request, testCase, tools);
        }

        var messages = testCase["raise"]!.AsArray().Select(message => message!.GetValue<string>()).ToList();
        Exception? raised = null;
        for (var index = messages.Count - 1; index >= 0; index--)
        {
            raised = new InvalidOperationException(messages[index], raised);
        }

        throw raised!;
    }

    /// <summary>The exception a failures case's tool ends with, run as an extractor runs one (<see cref="Request.Run(ToolCommand, bool)"/>), for its purpose.</summary>
    private static ToolException ToolError(Request request, JsonNode tool)
    {
        List<string> command = tool["command"] is JsonArray argv
            ? [.. argv.Select(word => word!.GetValue<string>())]
            // .NET runs no command line itself, nor an argument list through a shell: sh -c runs one.
            : ["sh", "-c", tool["shell"]!.GetValue<string>()];
        try
        {
            request.Run(new ToolCommand(command[0], command.Skip(1))
            {
                Purpose = tool["purpose"]?.GetValue<string>(),
                MaxStdout = tool["maxStdout"]?.GetValue<int>(),
            });
        }
        catch (ToolException failed)
        {
            return failed;
        }

        throw new InvalidOperationException($"the tool {tool.ToJsonString()} succeeded");
    }

    /// <summary>A failures case's tools' exception, through each of its <c>wrap</c> in turn.</summary>
    private static Exception Wrapped(Request request, JsonObject testCase, JsonArray tools)
    {
        var errors = tools.Select(tool => ToolError(request, tool!)).ToList();
        Exception error = errors[0];
        foreach (var wrap in testCase["wrap"]?.AsArray() ?? [])
        {
            var given = wrap!.AsObject();
            if (given["aggregate"] is JsonObject aggregate)
            {
                var padding = Enumerable.Range(0, aggregate["padding"]!.GetValue<int>()).Select(Exception (_) => new InvalidOperationException(""));
                error = new AggregateException(padding.Concat(errors));
            }
            else if (given["stage"] is JsonValue stage)
            {
                var raised = error;
                try
                {
                    new Pipeline<object>(new Stage<object>(stage.GetValue<string>(), _ => throw raised)).RunAsync(new object()).GetAwaiter().GetResult();
                }
                catch (StageFailedException failed)
                {
                    error = failed;
                }
            }
            else
            {
                error = Raised(given, error, errors[0]);
            }
        }

        return error;
    }

    /// <summary>
    /// <paramref name="error"/> as a <c>cause</c>, <c>same</c>, <c>dashed</c>, <c>repeat</c>, <c>quote</c> or <c>embed</c> wrap raises it; a quote is of
    /// what the first tool, <paramref name="tool"/>, wrote, wherever its exception now is.
    /// </summary>
    private static InvalidOperationException Raised(JsonObject wrap, Exception error, ToolException tool)
    {
        if (wrap["cause"] is JsonValue cause)
        {
            return new InvalidOperationException(cause.GetValue<string>(), error);
        }

        if (wrap["dashed"] is JsonValue dashed)
        {
            return new InvalidOperationException($"{dashed.GetValue<string>()} - {error.Message}", error);
        }

        if (wrap["same"] is not null)
        {
            return new InvalidOperationException(error.Message, error);
        }

        if (wrap["repeat"] is JsonValue repeat)
        {
            return new InvalidOperationException($"{repeat.GetValue<string>()}: {error.Message}", error);
        }

        if (wrap["quote"] is JsonValue quote)
        {
            var wrote = tool is ToolFailedException failed ? System.Text.Encoding.UTF8.GetString(failed.Stderr.Span) : throw new InvalidOperationException("a quoted tool didn't fail");
            return new InvalidOperationException($"{quote.GetValue<string>()}: {wrote[..Math.Min(wrote.Length, QuotedChars)]}", error);
        }

        return new InvalidOperationException($"{wrap["embed"]!.GetValue<string>()} ({error.Message})", error);
    }
}
