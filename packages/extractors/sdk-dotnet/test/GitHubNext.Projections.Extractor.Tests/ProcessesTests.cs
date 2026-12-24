using System.Text.Json;

namespace GitHubNext.Projections.Extractor.Tests;

public sealed class ProcessesTests
{
    [Theory]
    [InlineData("tool.cmd")]
    [InlineData("tool.BAT")]
    [InlineData(@"C:\tools\tool.CmD")]
    public void ABatchArgumentWithShellSyntaxIsRefusedWithoutItsContents(string program)
    {
        foreach (var character in "\"%&|<>^!\r\n")
        {
            var error = Assert.Throws<ArgumentException>(() => ToolRunner.CheckBatchArguments(program, ["plain", $"private{character}value"]));

            Assert.StartsWith("Argument 2 of a batch file holds a character cmd.exe reads as syntax", error.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("private", error.Message, StringComparison.Ordinal);
        }
    }

    [Theory]
    [InlineData("tool.cmd")]
    [InlineData("tool.bat")]
    public void ABatchArgumentWithoutShellSyntaxIsAllowed(string program) =>
        ToolRunner.CheckBatchArguments(program, ["", "with spaces", "with\ttabs", @"C:\path with spaces\", "é"]);

    [Theory]
    [InlineData("tool.exe")]
    [InlineData("tool.cmd.exe")]
    [InlineData("tool")]
    public void ANativeProgramMayReceiveBatchSyntax(string program) =>
        ToolRunner.CheckBatchArguments(program, ["\"%&|<>^!\r\n"]);

    [Fact]
    public void ABareNameResolvedToABatchFileIsCheckedBeforeStarting()
    {
        if (!OperatingSystem.IsWindows())
        {
            return;
        }

        var directory = Directory.CreateTempSubdirectory("projections-batch-").FullName;
        try
        {
            File.WriteAllText(Path.Join(directory, "only-here.CMD"), "@exit /b 0\r\n");
            var environment = new Dictionary<string, string> { ["PATH"] = directory, ["PATHEXT"] = ".CMD" };
            var command = new ToolCommand("only-here", "plain", "private&value") { Environment = environment };

            var error = Assert.Throws<ArgumentException>(command.Run);

            Assert.StartsWith("Argument 2 of a batch file", error.Message, StringComparison.Ordinal);
            Assert.DoesNotContain("private", error.Message, StringComparison.Ordinal);
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public void AToolsOutputIsKept()
    {
        var output = Shell("echo hello", "echo a warning 1>&2").Run();

        Assert.Equal("hello", output.Stdout.TrimEnd());
        Assert.Equal("a warning", output.Stderr.TrimEnd());
    }

    [Fact]
    public void AFailedToolSaysWhy()
    {
        var failed = Assert.Throws<ToolFailedException>(() => Shell("echo progress", "echo error: it broke 1>&2", "exit 3").Run());

        Assert.Equal(3, failed.ExitCode);
        Assert.Equal("error: it broke", failed.Said.TrimEnd());
        Assert.EndsWith("exited with exit code 3: " + failed.Said, failed.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AToolReadsStdinGivenAsBytesAsTheyAre()
    {
        // The command runs with exactly its own environment, which has no PATH: findstr is named by its path.
        var command = Shell(OperatingSystem.IsWindows() ? $"{Path.Join(Environment.SystemDirectory, "findstr.exe")} x" : "cat");
        var bytes = "x marks the spot\n"u8.ToArray();

        var output = new ToolCommand(command.Tool, command.Arguments) { StdinBytes = bytes }.Run();

        Assert.Equal("x marks the spot", output.Stdout.TrimEnd());
        var both = new ToolCommand(command.Tool, command.Arguments) { StdinBytes = bytes, Stdin = "x" };
        Assert.Throws<InvalidOperationException>(both.Run);
    }

    [Fact]
    public void AToolOverItsLimitSaysHowMuchItWrote()
    {
        var command = Shell("echo " + new string('x', 3000));

        var over = Assert.Throws<ToolOutputTooLargeException>(() => new ToolCommand(command.Tool, command.Arguments) { MaxStdout = 1024 }.Run());
        Assert.Equal(1024, over.Limit);
        Assert.InRange(over.Written!.Value, 3001, 3002);
        // Run without a request, its own MaxStdout is the only limit, up to the most an extraction may read.
        Assert.Equal(Contract.MaxStdout, over.ExtractionLimit);
        Assert.Contains($"which its MaxStdout sets: set MaxStdout to at least {over.Written}", over.Message, StringComparison.Ordinal);
    }

    [Fact]
    public void AToolOverItsRunsOwnMaxStdoutIsToldToRaiseThatAndTheDefinitionsLimitOnlyWhenItMust()
    {
        var request = Request(trusted: true, """{"maxOutputBytes": 1000}""");
        ToolOutputTooLargeException Over(int bytes, int cap)
        {
            var command = Shell("echo " + new string('x', bytes));
            return Assert.Throws<ToolOutputTooLargeException>(() => request.Run(new ToolCommand(command.Tool, command.Arguments) { MaxStdout = cap }));
        }

        var own = Over(20, 10);
        var tool = Shell().Tool;
        var written = own.Written!.Value;
        Assert.Equal((10, (int?)1000), (own.Limit, own.ExtractionLimit));
        Assert.Equal(
            $"{tool} wrote {written} bytes ({written} bytes) to stdout, more than the command's limit of 10 bytes (10 bytes), which its MaxStdout sets: set MaxStdout to at least {written} (it may be up to the extraction's limit of 1000 bytes, 1000 bytes)",
            Extractor.Summary(own));
        var both = Over(2000, 10);
        Assert.EndsWith(
            $"which its MaxStdout sets: set MaxStdout and execution.maxOutputBytes to at least {both.Written} (execution.maxOutputBytes may be up to 134217728, 128 MiB)",
            Extractor.Summary(both),
            StringComparison.Ordinal);

        // A cap above the definition's limit doesn't bind.
        var definition = Over(2000, 5000);
        Assert.Equal((1000, (int?)null), (definition.Limit, definition.ExtractionLimit));
        Assert.Contains("set execution.maxOutputBytes to at least", Extractor.Summary(definition), StringComparison.Ordinal);
    }

    [Fact]
    public void AToolThatDoesNotExistDoesNotStart()
    {
        var missing = Path.Join(Path.GetTempPath(), "projections-no-such-tool");

        var error = Assert.Throws<ToolNotStartedException>(() => new ToolCommand(missing).Run());
        Assert.Equal($"Could not start {missing}", error.Message);
    }

    [Fact]
    public void AToolNamedWithoutAPathIsFoundOnTheToolsOwnPath()
    {
        if (OperatingSystem.IsWindows())
        {
            return;
        }

        var directory = Directory.CreateTempSubdirectory("projections-path-").FullName;
        try
        {
            var tool = Path.Join(directory, "only-here");
            File.WriteAllText(tool, "#!/bin/sh\nprintf found\n");
            File.SetUnixFileMode(tool, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            var path = new Dictionary<string, string> { ["PATH"] = directory };

            Assert.Equal("found", new ToolCommand("only-here") { Environment = path }.Run().Stdout);
            var missing = Assert.Throws<ToolNotStartedException>(() => new ToolCommand("not-anywhere") { Environment = path }.Run());
            Assert.Equal("Could not start not-anywhere", Extractor.Summary(missing));
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public void AToolThatDidNotStartLeadsEitherSummaryWithItsPurpose()
    {
        var missing = Path.Join(Path.GetTempPath(), "projections-no-such-tool");

        var error = Assert.Throws<ToolNotStartedException>(() => new ToolCommand(missing) { Purpose = " Reading\tthe packages\n" }.Run());

        Assert.Equal("Reading the packages", error.Purpose);
        var wrapped = new InvalidOperationException("Cannot restore", error);
        Assert.Equal($"Reading the packages failed: Could not start {missing}", Extractor.Summary(wrapped));
        Assert.Equal($"Reading the packages failed: Cannot restore: Could not start {missing}", Extractor.Summary(wrapped, Summaries.Messages));
    }

    [Fact]
    public void ThePurposeOfTheToolAnAggregateHoldsAfterOtherErrorsLeadsItsSharedSummary()
    {
        var missing = Path.Join(Path.GetTempPath(), "projections-no-such-tool");
        var failed = Assert.Throws<ToolNotStartedException>(() => new ToolCommand(missing) { Purpose = "Reading the packages" }.Run());

        var held = new AggregateException(new InvalidOperationException("padding"), failed);

        Assert.Equal($"Reading the packages failed: Cannot restore: Could not start {missing}", Extractor.Summary(new InvalidOperationException("Cannot restore", held), Summaries.Messages));
    }

    [Fact]
    public void AMessageThatHoldsAFailedToolsWholeMessageKeepsOnlyTheWordsBeforeIt()
    {
        var failed = Assert.Throws<ToolFailedException>(() => Shell("echo token=s3cr3t 1>&2", "exit 3").Run());
        var ended = $"{failed.Tool} exited with exit code 3";
        var whole = failed.Message;

        foreach (var wrapper in new[] { $"Building failed ({whole})", $"Building failed: {whole}; retrying", $"Building failed ({whole}) again" })
        {
            Assert.Equal($"Building failed: {ended}", Extractor.Summary(new InvalidOperationException(wrapper, failed), Summaries.Messages));
        }

        Assert.Equal($"Building failed: {ended}", Extractor.Summary(new InvalidOperationException(whole, new InvalidOperationException("Building failed", failed)), Summaries.Messages));

        // Words that only quote part of what the tool wrote are the author's own.
        Assert.Equal($"Building failed (token): {ended}", Extractor.Summary(new InvalidOperationException("Building failed (token)", failed), Summaries.Messages));
    }

    [Theory]
    [InlineData(" - ")]
    [InlineData("\n")]
    [InlineData("; ")]
    [InlineData(" ")]
    [InlineData(": ")]
    public void AMessageThatEndsWithItsCausesWholeMessageSaysOnlyItsOwnWords(string separator)
    {
        var failed = Assert.Throws<ToolFailedException>(() => Shell("echo token=s3cr3t 1>&2", "exit 3").Run());
        var ended = $"{failed.Tool} exited with exit code 3";

        Assert.Equal($"build failed: {ended}", Extractor.Summary(new InvalidOperationException($"build failed{separator}{failed.Message}", failed), Summaries.Messages));

        // Words that only end as a cause's message does are the author's own.
        Assert.Equal("Reading the schema: a", Extractor.Summary(new InvalidOperationException("Reading the schema", new InvalidOperationException("a")), Summaries.Messages));
        var wroteE = Assert.Throws<ToolFailedException>(() => Shell("echo e 1>&2", "exit 3").Run());
        Assert.Equal($"Reading the schema: {ended}", Extractor.Summary(new InvalidOperationException("Reading the schema", wroteE), Summaries.Messages));
    }

    [Theory]
    [InlineData(Summaries.Sdk)]
    [InlineData(Summaries.Messages)]
    public void APurposeSeveralFailedToolsShareIsSaidOnce(Summaries summaries)
    {
        var missing = Path.Join(Path.GetTempPath(), "projections-no-such-tool");
        ToolException Failed() => Assert.Throws<ToolNotStartedException>(() => new ToolCommand(missing) { Purpose = "Reading the packages" }.Run());

        var summary = Extractor.Summary(new InvalidOperationException("Cannot restore", new AggregateException(Failed(), Failed())), summaries);

        Assert.StartsWith("Reading the packages failed: ", summary, StringComparison.Ordinal);
        Assert.Single(System.Text.RegularExpressions.Regex.Matches(summary, "Reading the packages"));
    }

    [Theory]
    [InlineData(null)]
    [InlineData(" \n ")]
    public void APurposeWithNothingInItIsNone(string? purpose)
    {
        var failed = Assert.Throws<ToolFailedException>(() => new ToolCommand(Shell("exit 3").Tool, Shell("exit 3").Arguments) { Purpose = purpose }.Run());

        Assert.Null(failed.Purpose);
        Assert.DoesNotContain(" failed: ", Extractor.Summary(failed), StringComparison.Ordinal);
    }

    [Fact]
    public void AToolGetsTheBaseEnvironmentAndTheGrantedVariablesAlone()
    {
        var request = Request(trusted: true, """{"environment": ["PROJECTIONS_GRANTED"]}""").WithProcessEnvironment(new Dictionary<string, string>
        {
            ["PATH"] = Environment.GetEnvironmentVariable("PATH") ?? "",
            ["PROJECTIONS_GRANTED"] = "granted",
            ["PROJECTIONS_NOT_GRANTED"] = "leaked",
        });

        var script = OperatingSystem.IsWindows()
            ? Shell("if defined PROJECTIONS_NOT_GRANTED (echo leaked) else (echo %PROJECTIONS_GRANTED% %TZ%)")
            : Shell("echo ${PROJECTIONS_NOT_GRANTED:-$PROJECTIONS_GRANTED} $TZ");
        var output = request.Run(new ToolCommand(script.Tool, script.Arguments) { WorkingDirectory = Path.GetTempPath() });

        Assert.Equal("granted UTC", output.Stdout.TrimEnd());
        Assert.Equal(["PROJECTIONS_GRANTED"], request.GrantedVariables);
    }

    [Fact]
    public void AnUntrustedRunRunsNoTool()
    {
        var request = Request(trusted: false, "{}");

        var refused = Assert.Throws<InvalidOperationException>(() => request.Run(Shell("exit 0")));
        Assert.Equal("p executes ecosystem tools or repository code; review it and pass --trust.", refused.Message);
    }

    [Theory]
    [InlineData("{}", Contract.DefaultStdout)]
    [InlineData("""{"maxOutputBytes": 1000}""", 1000)]
    [InlineData("""{"maxOutputBytes": 18446744073709551615}""", Contract.MaxStdout)]
    public void TheDefinitionBoundsAToolsOutput(string execution, int limit) =>
        Assert.Equal(limit, Request(trusted: true, execution).MaxToolOutput);

    [Fact]
    public void AFailedToolWhoseStderrKeptNoWholeLineSaysWhatItWroteToStdout()
    {
        var failed = new ToolFailedException(
            "tool", 1, System.Text.Encoding.UTF8.GetBytes("why it failed\n"), System.Text.Encoding.UTF8.GetBytes(ToolRunner.Omitted));

        Assert.Equal("why it failed\n", failed.Said);

        // Nor when all it kept after the note is a blank line.
        var blank = new ToolFailedException(
            "tool", 1, System.Text.Encoding.UTF8.GetBytes("why it failed\n"), System.Text.Encoding.UTF8.GetBytes(ToolRunner.Omitted + "\n"));
        Assert.Equal("why it failed\n", blank.Said);
    }

    [Theory]
    // A line that starts right at the cut is kept whole.
    [InlineData("aaaa\nbbbb\n", 5, "[earlier output omitted]\nbbbb\n")]
    // A line the cut falls inside is left out: its end alone could be a URL's password without its `://`.
    [InlineData("user:secret\nnext\n", 8, "[earlier output omitted]\nnext\n")]
    [InlineData("aaaa\nbbbb\n", 4, "[earlier output omitted]\n")]
    [InlineData("short", 8, "short")]
    public void StderrKeepsItsEndFromTheStartOfALine(string written, int maximum, string kept) =>
        Assert.Equal(kept, System.Text.Encoding.UTF8.GetString(ToolRunner.Tail(new MemoryStream(System.Text.Encoding.UTF8.GetBytes(written)), maximum)));

    [Theory]
    [InlineData("short", 10, "short")]
    [InlineData("one\ntwo\nthree\n", 8, "[earlier output omitted]\nthree\n")]
    [InlineData("one\ntwo\n", 4, "[earlier output omitted]\ntwo\n")]
    // A line the cut falls inside is left out: its end alone could be a URL's password without its `://`.
    [InlineData("ééé", 3, "[earlier output omitted]\n")]
    [InlineData("x https://user:secret@example.test failed", 20, "[earlier output omitted]\n")]
    public void TheEndOfALongTextStartsAtALine(string text, int maximum, string end) =>
        Assert.Equal(end, ToolRunner.End(text, maximum));

    /// <summary>The system's shell running <paramref name="lines" />, one after another.</summary>
    private static ToolCommand Shell(params string[] lines) =>
        OperatingSystem.IsWindows()
            ? new ToolCommand(Path.Join(Environment.SystemDirectory, "cmd.exe"), "/d", "/c", string.Join(" & ", lines.Select(line => line.Replace("exit ", "exit /b ", StringComparison.Ordinal))))
            : new ToolCommand("/bin/sh", "-c", string.Join("\n", lines));

    private static Request Request(bool trusted, string execution)
    {
        var root = JsonSerializer.Serialize(Path.GetTempPath());
        var trust = JsonSerializer.Serialize(trusted);
        return JsonSerializer.Deserialize<Request>($$$"""
            {"protocolVersion": 0, "projection": {"id": "p", "definition": {"id": "p", "execution": {{{execution}}}}},
             "repository": {"mode": "in-place", "root": {{{root}}},
                            "revision": {"kind": "commit", "ref": "HEAD", "commit": "0123", "dirty": false}},
             "capabilities": {"trusted": {{{trust}}}, "network": false}}
            """)!;
    }
}
