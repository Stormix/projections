using System.Text.Json.Nodes;

namespace GitHubNext.Projections.Extractor.Tests;

public class RequestTests
{
    /// <summary>A request in place at <c>/repo</c>, its repository with <paramref name="more"/> fields.</summary>
    private static string RequestJson(string more = "") => $$"""
        {
          "protocolVersion": 0,
          "projection": {"id": "flags", "definition": {"id": "flags", "inputs": {"file": "flags.yaml"} } },
          "repository": {
            "mode": "in-place", "root": "/repo",
            "revision": {"kind": "commit", "ref": "HEAD", "commit": "0123", "dirty": false}{{more}}
          },
          "capabilities": {"trusted": true, "network": false}
        }
        """;

    private static Entity Team(string id) => new() { Id = id, Kind = "team", Label = id };

    [Theory]
    [InlineData("{", "The extractor request on stdin is not JSON: ")]
    [InlineData("[]", "The extractor request on stdin is not a JSON object")]
    [InlineData("""{"protocolVersion": "0"}""", "The extractor request has protocolVersion \"0\"; this module speaks 0.")]
    [InlineData("{}", "The extractor request has no protocolVersion; this module speaks 0.")]
    public void ARequestThisSdkDoesNotSpeakIsRefused(string text, string message)
    {
        var error = Assert.Throws<FormatException>(() => Request.Read(text));

        Assert.StartsWith(message, error.Message, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("1e-400")]
    [InlineData("0.5")]
    public void ANumberThatIsNotZeroIsNotThisProtocolEvenWhereADoubleWouldRoundIt(string version) =>
        Assert.Throws<FormatException>(() => Request.Read(RequestJson().Replace("\"protocolVersion\": 0", $"\"protocolVersion\": {version}", StringComparison.Ordinal)));

    [Theory]
    [InlineData("0.0")]
    [InlineData("0e0")]
    [InlineData("0e10")]
    [InlineData("-0")]
    public void ProtocolZeroIsReadHoweverJsonWritesIt(string version)
    {
        var request = Request.Read(RequestJson().Replace("\"protocolVersion\": 0", $"\"protocolVersion\": {version}", StringComparison.Ordinal));

        Assert.Equal(0L, request.ProtocolVersion);
    }

    [Fact]
    public void AnUncaughtExceptionSaysItsTypeNeverItsMessage()
    {
        var error = new InvalidOperationException("Cannot read s3cr3t.yaml", new IOException("Authorization: Bearer s3cr3t"));
        Assert.Equal("The extractor failed with System.InvalidOperationException", Extractor.Summary(error));
        // One whose message can't be read says its type all the same.
        var unreadable = Extractor.Summary(new Unreadable(new IOException("the file is empty")));
        Assert.StartsWith("The extractor failed with ", unreadable, StringComparison.Ordinal);
        Assert.DoesNotContain("the file", unreadable, StringComparison.Ordinal);
    }

    [Fact]
    public async Task AnUncaughtExceptionIsLoggedWhole()
    {
        using var stdout = new MemoryStream();
        using var stderr = new StringWriter();

        var exit = await Extractor.RunAsync(
            _ => throw new InvalidOperationException("Cannot read the schema", new IOException("the inner detail")),
            () => Request.Read(RequestJson()),
            stdout,
            stderr);

        Assert.Equal(1, exit);
        Assert.Contains("System.IO.IOException: the inner detail", stderr.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task ALoggedExceptionCutAtItsBoundKeepsNoPartOfAPassword()
    {
        using var stdout = new MemoryStream();
        using var stderr = new StringWriter();
        var message = $"{new string('x', Contract.MaxErrorBytes - 60)} https://user:{new string('s', 200)}@example.test";

        await Extractor.RunAsync(_ => throw new InvalidOperationException(message), () => Request.Read(RequestJson()), stdout, stderr);

        Assert.DoesNotContain("user:", stderr.ToString(), StringComparison.Ordinal);
        Assert.Contains("xxx", stderr.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void AFailedToolSaysWhichToolAndItsExitCodeNotWhatItWrote()
    {
        // What it wrote can hold a token; the summary is shared beyond the run's log.
        var failed = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer s3cr3t\n"));

        // Any other message could repeat what it wrote: an exception holding it says only the SDK's words.
        Assert.Equal("dotnet exited with exit code 1", Extractor.Summary(new InvalidOperationException("Cannot restore", failed)));
    }

    [Fact]
    public void AWrapperThatRepeatsAFailedToolsMessageDoesNotCarryWhatItWrote()
    {
        // A stage's failure repeats its inner exception's message; a failed tool's message holds its stderr's tail.
        var failed = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer s3cr3t\n"));
        var stage = new StageFailedException("restore", failed);

        Assert.Equal("The stage `restore` failed: dotnet exited with exit code 1", Extractor.Summary(stage));
        Assert.Equal(
            "The stage `restore` failed: dotnet exited with exit code 1",
            Extractor.Summary(new InvalidOperationException("Cannot extract: " + stage.Message, stage)));
        Assert.Equal(
            "The stage `restore` failed: dotnet exited with exit code 1",
            Extractor.Summary(new InvalidOperationException($"Cannot extract ({failed.Message})", stage)));
        Assert.Equal(
            "The stage `restore` failed: dotnet exited with exit code 1",
            Extractor.Summary(new InvalidOperationException($"Cannot extract: {failed.Said.Trim()} (and more)", stage)));
    }

    [Fact]
    public void AnAggregateOfFailedToolsCarriesNoneOfWhatTheyWrote()
    {
        var dotnet = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer first-s3cr3t\n"));
        var git = new ToolFailedException("git", 2, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer second-s3cr3t\n"));

        Assert.Equal("dotnet exited with exit code 1", Extractor.Summary(new AggregateException(dotnet, new StageFailedException("fetch", git))));
        Assert.Equal(
            "dotnet exited with exit code 1",
            Extractor.Summary(new InvalidOperationException("Cannot fetch: " + new AggregateException(dotnet, git).Message, new AggregateException(dotnet, git))));
    }

    [Fact]
    public void WithMessagesSharedAnAggregateOfFailedToolsCarriesNoneOfWhatTheyWrote()
    {
        var dotnet = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer s3cr3t\n"));
        var git = new ToolFailedException("git", 2, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer s3cr3t\n"));

        Assert.Equal("dotnet exited with exit code 1", Extractor.Summary(new AggregateException(dotnet, dotnet), Summaries.Messages));
        Assert.Equal("Cannot restore: git exited with exit code 2", Extractor.Summary(new InvalidOperationException("Cannot restore", new AggregateException(new InvalidOperationException("first"), git)), Summaries.Messages));

        // Past the search's bound a failed tool can't be seen, so none of the aggregate's message is said.
        var many = new AggregateException([.. Enumerable.Range(0, 300).Select(_ => new InvalidOperationException("")), git]);
        var summary = Extractor.Summary(new InvalidOperationException("Cannot restore", many), Summaries.Messages);
        Assert.Equal("Cannot restore", summary);
    }

    [Fact]
    public void FailedToolsWhoseMessagesOverlapCarryNoneOfWhatTheyWrote()
    {
        var shorter = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("error\n"));
        var longer = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("error: Authorization: Bearer s3cr3t\n"));
        var both = new AggregateException(shorter, longer);

        var summary = Extractor.Summary(new InvalidOperationException("Cannot restore: " + both.Message, both));

        Assert.DoesNotContain("s3cr3t", summary, StringComparison.Ordinal);
    }

    [Fact]
    public void AMessageIsLeftOutWhenNotEveryFailedToolCanBeFound()
    {
        // Past the search's bound, a failed tool can't be seen, so no message that could repeat it is kept.
        var failed = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer s3cr3t\n"));
        var many = new AggregateException([.. Enumerable.Range(0, 300).Select(_ => new InvalidOperationException("")), failed]);

        var summary = Extractor.Summary(new InvalidOperationException("Cannot restore: " + many.Message, many));

        Assert.DoesNotContain("s3cr3t", summary, StringComparison.Ordinal);
        Assert.DoesNotContain("Cannot restore", summary, StringComparison.Ordinal);
    }

    [Fact]
    public void AFailedToolMadeWithoutItsNameSaysOnlyThatAToolFailed()
    {
        Assert.Equal("A tool failed", Extractor.Summary(new ToolFailedException("Authorization: Bearer s3cr3t")));
    }

    [Fact]
    public void EveryToolErrorSaysOnlyTheSdksWords()
    {
        // A wrapper around any error from running a tool could repeat what it was given or wrote.
        static string Wrapped(Exception tool) => Extractor.Summary(new InvalidOperationException("Token s3cr3t-wrapper failed", tool));

        Assert.Equal("Could not start sh", Wrapped(new ToolNotStartedException("Could not start sh --token=s3cr3t", "sh", null)));
        Assert.StartsWith("sh wrote 2 bytes", Wrapped(new ToolOutputTooLargeException("sh", 1, 2)), StringComparison.Ordinal);
        Assert.Equal("sh failed", Wrapped(new ToolException("sh said s3cr3t-own-words", "sh")));
        Assert.Equal("A tool failed", Wrapped(new ToolException("Authorization: Bearer s3cr3t-unnamed")));
        Assert.Equal("A tool could not start", Wrapped(new ToolNotStartedException("Could not start s3cr3t-unnamed")));
    }

    [Fact]
    public void AnExceptionWhoseMessageIsNullStillHasASummary()
    {
        Assert.EndsWith("NullMessage", Extractor.Summary(new NullMessage(new InvalidOperationException("Cannot read the schema"))), StringComparison.Ordinal);
    }

    [Fact]
    public void MessagesSummariesShareTheMessagesButNeverAToolsOutput()
    {
        var read = new InvalidOperationException("Cannot read the schema", new IOException("the file is empty"));
        Assert.Equal("Cannot read the schema: the file is empty", Extractor.Summary(read, Summaries.Messages));
        Assert.Equal("The stage `read` failed: boom", Extractor.Summary(new StageFailedException("read", new InvalidOperationException("boom")), Summaries.Messages));
        var failed = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer s3cr3t\n"));
        Assert.Equal("Cannot restore the packages: dotnet exited with exit code 1", Extractor.Summary(new InvalidOperationException("Cannot restore the packages", failed), Summaries.Messages));
    }

    [Fact]
    public async Task AnExceptionsOwnCodeRunsOnlyAfterTheReport()
    {
        using var stdout = new MemoryStream();
        var watched = new Watched(stdout);

        Assert.Equal("The extractor failed with GitHubNext.Projections.Extractor.Tests.RequestTests+Watched", Extractor.Summary(watched));
        Assert.Equal(0, watched.MessagesRead);
        var exit = await Extractor.RunAsync(_ => throw watched, () => Request.Read(RequestJson()), stdout, new StringWriter());

        Assert.Equal(1, exit);
        Assert.True(watched.ReportedWhenLogged > 0, "the report was on stdout before the exception was logged");
    }

    [Fact]
    public void AnAggregateSaysOnlyItsType()
    {
        Assert.Equal(
            "The extractor failed with System.AggregateException",
            Extractor.Summary(new AggregateException("Cannot read s3cr3t", new IOException("the file is empty"), new IOException("the folder is missing"))));
    }

    [Fact]
    public async Task AFailureWhoseReportCannotBeWrittenStillExitsWithStatus1AndLogsIt()
    {
        using var stdout = new Gone();
        using var stderr = new StringWriter();

        var exit = await Extractor.RunAsync(_ => throw new InvalidOperationException("Cannot read the schema"), () => Request.Read(RequestJson()), stdout, stderr);

        Assert.Equal(1, exit);
        Assert.Contains("Cannot read the schema", stderr.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task AFailureWhoseLogCannotBeWrittenStillReportsAndExitsWithStatus1()
    {
        using var stdout = new MemoryStream();
        using var stderr = new GoneWriter();

        var exit = await Extractor.RunAsync(_ => throw new InvalidOperationException("Cannot read the schema"), () => Request.Read(RequestJson()), stdout, stderr);

        Assert.Equal(1, exit);
        Assert.Contains("The extractor failed with System.InvalidOperationException", System.Text.Encoding.UTF8.GetString(stdout.ToArray()), StringComparison.Ordinal);
    }

    [Fact]
    public void AnAggregateHoldingAStagesFailedToolSaysWhichStageFailed()
    {
        var failed = new ToolFailedException("dotnet", 1, ReadOnlyMemory<byte>.Empty, System.Text.Encoding.UTF8.GetBytes("Authorization: Bearer s3cr3t\n"));

        Assert.Equal(
            "The stage `restore` failed: dotnet exited with exit code 1",
            Extractor.Summary(new AggregateException(new StageFailedException("restore", failed))));
    }

    [Fact]
    public void AStagesFailureSaysWhichStageAndTheType()
    {
        Assert.Equal("The stage `read` failed with System.InvalidOperationException", Extractor.Summary(new StageFailedException("read", new InvalidOperationException("boom"))));
    }

    /// <summary>An exception whose message throws when read.</summary>
    private sealed class Unreadable(Exception inner) : Exception("", inner)
    {
        public override string Message => throw new InvalidOperationException("no message");
    }

    [Fact]
    public void ALongSummaryIsCutWithinAThousandCharacters()
    {
        var summary = Extractor.Summary(new StageFailedException(string.Concat(Enumerable.Repeat("ééé ", 300)), new InvalidOperationException("x")));
        Assert.True(summary.Length <= 1001 && summary.EndsWith('…'), summary);
    }

    [Fact]
    public void TheRequestIsKeptAsItWasReceived()
    {
        var json = RequestJson(", \"future\": [1]").Replace("\"protocolVersion\": 0", "\"protocolVersion\": 0.0", StringComparison.Ordinal);

        Assert.Equal(System.Text.Encoding.UTF8.GetBytes(json), Request.Read(json, keepReceivedJson: true).ReceivedJson.ToArray());
        using var stream = new MemoryStream(System.Text.Encoding.UTF8.GetBytes(json));
        Assert.Equal(System.Text.Encoding.UTF8.GetBytes(json), Request.Read(stream, keepReceivedJson: true).ReceivedJson.ToArray());

        // Only a request read keeping it has it, which a request may be hundreds of mebibytes for.
        foreach (var request in new[] { Request.Read(json), System.Text.Json.JsonSerializer.Deserialize<Request>(RequestJson())! })
        {
            var error = Assert.Throws<InvalidOperationException>(() => request.ReceivedJson);
            Assert.Contains("Extractor.Run(extract, keepReceivedJson: true)", error.Message, StringComparison.Ordinal);
        }
    }

    [Fact]
    public void ASubjectGlobWithoutWildcardsChecksScopeButStillOnlyMatchesFiles()
    {
        var listing = Path.GetTempFileName();
        File.WriteAllText(listing, """["app/ci.yml","app/src/b.json"]""");
        try
        {
            var request = Request.Read(RequestJson($$""", "project": "app", "scope": ["app/src"], "files": {"file": {{System.Text.Json.JsonSerializer.Serialize(listing)}}}"""));

            var expected = Assert.Throws<ArgumentException>(() => request.SubjectExists("ci.yml"));
            var actual = Assert.Throws<ArgumentException>(() => request.SubjectMatches("./ci.yml"));
            Assert.Equal(expected.Message, actual.Message);
            Assert.True(request.SubjectMatches("src/b.json"));
            Assert.False(request.SubjectMatches("src/missing.json"));
            Assert.False(request.SubjectMatches("src"));
            Assert.True(request.SubjectMatches("src/*.json"));
            Assert.False(request.SubjectMatches("ci.?ml"));
        }
        finally
        {
            File.Delete(listing);
        }
    }

    [Fact]
    public void AQuestionMarkInASubjectGlobIsOneCharacterBeyondTheBasicPlaneToo()
    {
        var listing = Path.GetTempFileName();
        File.WriteAllText(listing, "[\"\U0001F600.cs\"]");
        try
        {
            var request = Request.Read(RequestJson($$""", "files": {"file": {{System.Text.Json.JsonSerializer.Serialize(listing)}}}"""));

            Assert.True(request.SubjectMatches("?.cs"));
            Assert.False(request.SubjectMatches("??.cs"));
        }
        finally
        {
            File.Delete(listing);
        }
    }

    [Fact]
    public void TheAccessorsAnswerForTheProject()
    {
        var request = Request.Read(RequestJson(", \"project\": \"packages/app\""));

        Assert.Equal(("packages/app", Path.Combine("/repo", "packages", "app")), (request.Project, request.Root));
        Assert.Equal("flags.yaml", request.Inputs["file"]!.GetValue<string>());
        Assert.True(request.Trusted);
        Assert.Null(request.Checkout);
    }

    [Fact]
    public void FinishingPutsItemsInOrderOfIdAndChecksThem()
    {
        var request = Request.Read(RequestJson());
        var extraction = new Extraction { ProtocolVersion = 0, Schema = "graph/v0", Entities = [Team("team:b"), Team("team:a")], Relationships = [] };

        Assert.Equal(["team:a", "team:b"], request.Finish(extraction).Entities.Select(entity => entity.Id));

        extraction.Entities.Add(Team("team:a"));
        var error = Assert.Throws<ArgumentException>(() => request.Finish(extraction));
        Assert.Equal("Two items have the id \"team:a\": \"team:a\" and \"team:a\"; entities and relationships share one set of IDs", error.Message);

        // A duplicate ID names both items, so a reader can find the two declarations: by label, or a relationship's
        // endpoints, and where their first evidence is.
        var located = new Extraction
        {
            ProtocolVersion = 0,
            Schema = "graph/v0",
            Entities = [new() { Id = "a", Kind = "k", Label = "A", Evidence = [new() { Kind = "source", Source = "src/a.ts", Location = new() { Line = 3 } }] }],
            Relationships = [new() { Id = "a", Kind = "k", From = "a", To = "a" }],
        };
        error = Assert.Throws<ArgumentException>(() => request.Finish(located));
        Assert.Equal("Two items have the id \"a\": \"A\" (src/a.ts:3) and \"a\" \u2192 \"a\"; entities and relationships share one set of IDs", error.Message);
    }

    [Fact]
    public void AWarningIsWrittenBesideTheExtraction()
    {
        var request = Request.Read(RequestJson());
        request.Warn(new Diagnostic { Message = "Unused export", Path = "src/a.ts", Line = 3 });
        var extraction = request.Finish(new Extraction { ProtocolVersion = 0, Schema = "graph/v0", Entities = [], Relationships = [] });
        using var output = new MemoryStream();

        request.Write(extraction, output);

        var written = JsonNode.Parse(output.ToArray())!;
        Assert.Equal("src/a.ts", written["warnings"]![0]!["path"]!.GetValue<string>());
        Assert.Equal("src/a.ts:3: Unused export", request.Warnings[0].ToString());
    }

    [Fact]
    public void WritingAnExtractionTwiceWritesItAlikeAndLeavesItUnchanged()
    {
        var request = Request.Read(RequestJson());
        var data = new JsonObject { ["big"] = long.MaxValue, ["literal"] = new JsonObject { ["exactNumber"] = "12" } };
        var extraction = request.Finish(new Extraction
        {
            ProtocolVersion = 0,
            Schema = "graph/v0",
            Entities = [new() { Id = "a", Kind = "k", Label = "A", Data = data }],
            Relationships = [],
            Metadata = new JsonObject { ["big"] = ulong.MaxValue },
        });
        string Written()
        {
            using var output = new MemoryStream();
            request.Write(extraction, output);
            return System.Text.Encoding.UTF8.GetString(output.ToArray());
        }

        var first = Written();
        Assert.Contains("\"data\":{\"big\":{\"exactNumber\":\"9223372036854775807\"},\"literal\":{\"~exactNumber\":\"12\"}}", first, StringComparison.Ordinal);
        Assert.Equal(first, Written());
        Assert.Same(data, extraction.Entities[0].Data);
        Assert.Equal(long.MaxValue, data["big"]!.GetValue<long>());
    }

    [Fact]
    public void AFailureIsReportedWithItsFirstError()
    {
        var failure = Extractor.Fail("The build failed", new Diagnostic { Message = "No such type", Path = "src/App.cs", Line = 12, Code = "CS0246" });

        var report = Request.Read(RequestJson()).FailureReport(failure);

        Assert.Equal("CS0246", report["failure"]!["first"]!["code"]!.GetValue<string>());
        Assert.Equal("The build failed. First: src/App.cs:12 CS0246: No such type", failure.Message);
    }

    [Fact]
    public void PathsAreInByteOrderNotUtf16Order()
    {
        string[] paths = ["\uFF5E.txt", "\U0001F600.txt"];

        Assert.Equal(["\uFF5E.txt", "\U0001F600.txt"], paths.Order(ByteOrder.Instance));
        Assert.Equal(["\U0001F600.txt", "\uFF5E.txt"], paths.Order(StringComparer.Ordinal));
    }

    /// <summary>An exception whose message is null, as an override can make it.</summary>
    /// <summary>An exception that records when its own code runs: its message, and what stdout held when it was logged.</summary>
    private sealed class Watched(MemoryStream stdout) : Exception("Cannot read the schema")
    {
        public int MessagesRead { get; private set; }

        public long ReportedWhenLogged { get; private set; } = -1;

        public override string Message
        {
            get
            {
                MessagesRead++;
                return base.Message;
            }
        }

        public override string ToString()
        {
            ReportedWhenLogged = stdout.Length;
            return base.ToString();
        }
    }

    private sealed class NullMessage(Exception inner) : Exception("", inner)
    {
        public override string Message => null!;
    }

    /// <summary>A stdout whose reader has gone: every write fails.</summary>
    private sealed class Gone : MemoryStream
    {
        public override void Write(byte[] buffer, int offset, int count) => throw new IOException("Broken pipe");

        public override void Write(ReadOnlySpan<byte> buffer) => throw new IOException("Broken pipe");
    }

    /// <summary>A stderr whose reader has gone: every write fails.</summary>
    private sealed class GoneWriter : StringWriter
    {
        public override void Write(char value) => throw new IOException("Broken pipe");

        public override void Write(string? value) => throw new IOException("Broken pipe");

        public override void Write(char[] buffer, int index, int count) => throw new IOException("Broken pipe");
    }
}
