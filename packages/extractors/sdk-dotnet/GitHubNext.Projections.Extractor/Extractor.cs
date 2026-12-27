using System.Globalization;
using System.Text;

namespace GitHubNext.Projections.Extractor;

/// <summary>
/// An extractor's entry point: <c>return Extractor.Run(request => …);</c>. It reads the request on stdin, runs the
/// extractor, and writes its extraction (finished: items checked and in order, the subject's presence filled in, the
/// warnings beside it) on stdout. Every error is a failure report on stdout, with the warnings so far: an
/// <see cref="ExtractorFailedException"/> (<see cref="Fail"/>) as it says, any other with its messages as its summary
/// (<see cref="Summary"/>). Its message goes to stderr, the run's log, and the extractor exits with status 1.
/// </summary>
public static class Extractor
{
    /// <summary>The longest type name a failure's summary says.</summary>
    private const int MaxTypeChars = 256;

    /// <summary>Runs <paramref name="extract"/> as the extractor and returns the process's exit code.</summary>
    /// <param name="extract">The extractor.</param>
    /// <param name="keepReceivedJson">
    /// Whether the request keeps its JSON as it was received (<see cref="Request.ReceivedJson" />), for an extractor that
    /// gives it to a tool it runs.
    /// </param>
    /// <param name="summaries">
    /// What a failure's summary shares of an exception the extractor doesn't throw with <see cref="Fail"/>
    /// (<see cref="Summaries"/>): only the SDK's words by default.
    /// </param>
    public static int Run(Func<Request, Extraction> extract, bool keepReceivedJson = false, Summaries summaries = Summaries.Sdk)
    {
        ArgumentNullException.ThrowIfNull(extract);
        return RunAsync(request => Task.FromResult(extract(request)), keepReceivedJson, summaries).GetAwaiter().GetResult();
    }

    /// <summary>Runs <paramref name="extract"/> as the extractor and returns the process's exit code.</summary>
    /// <param name="extract">The extractor.</param>
    /// <param name="keepReceivedJson">
    /// Whether the request keeps its JSON as it was received (<see cref="Request.ReceivedJson" />), for an extractor that
    /// gives it to a tool it runs.
    /// </param>
    /// <param name="summaries">
    /// What a failure's summary shares of an exception the extractor doesn't throw with <see cref="Fail"/>
    /// (<see cref="Summaries"/>): only the SDK's words by default.
    /// </param>
    public static async Task<int> RunAsync(Func<Request, Task<Extraction>> extract, bool keepReceivedJson = false, Summaries summaries = Summaries.Sdk)
    {
        ArgumentNullException.ThrowIfNull(extract);
        using var stdout = Console.OpenStandardOutput();
        return await RunAsync(extract, () => Request.ReadStdin(keepReceivedJson), stdout, Console.Error, summaries).ConfigureAwait(false);
    }

    /// <summary>
    /// Runs <paramref name="extract"/> as <see cref="RunAsync(Func{Request, Task{Extraction}}, bool, Summaries)"/>
    /// does, on the request <paramref name="read"/> reads, writing to <paramref name="stdout"/> and
    /// <paramref name="stderr"/>, and returns the exit code.
    /// </summary>
    internal static async Task<int> RunAsync(
        Func<Request, Task<Extraction>> extract,
        Func<Request> read,
        Stream stdout,
        TextWriter stderr,
        Summaries summaries = Summaries.Sdk)
    {
        Request? request = null;
        try
        {
            request = read();
            var extraction = request.Finish(await extract(request).ConfigureAwait(false));
            using var document = new MemoryStream();
            request.Write(extraction, document);
            var target = Publishing.Target(request);
            if (target is not null && document.Length > target.MaxBytes)
            {
                // More than the runner reads: the extractor fails saying so instead, in the shared words.
                throw Fail(Messages.Say(
                    Messages.ResultTooLarge,
                    ("bytes", Request.Number(document.Length)),
                    ("maxBytes", Request.Number(target.MaxBytes))));
            }

            Publishing.Publish(target, document.ToArray(), stdout);
            return 0;
        }
        catch (Exception error) when (error is not OutOfMemoryException)
        {
            // A stage's failure arrives wrapped in its stage's; the report is the failure's, stderr says which stage.
            var failure = Failure(error) ?? Fail(Summary(error, summaries));

            // The report first, from the SDK's words alone: what logging the exception runs (its ToString, its
            // Message) is its own code, which mustn't keep the report from being written. A stream whose reader has
            // gone can't take what goes to it, and that mustn't stop the other or replace the failure.
            try
            {
                using var report = new MemoryStream();
                Request.WriteJson(Request.Report(failure, request?.Warnings ?? []), report);
                Publishing.Publish(Publishing.Target(request), report.ToArray(), stdout);
            }
            catch (Exception unwritable) when (unwritable is IOException or UnauthorizedAccessException)
            {
            }

            try
            {
                Error(stderr, Shown(error));
            }
            catch (IOException)
            {
            }

            return 1;
        }
    }

    /// <summary>
    /// A failure's summary for <paramref name="error"/>, in the SDK's words alone
    /// (.decisions/0034-failure-summaries-are-the-sdks-words.md): which stages failed (<see cref="StageFailedException"/>),
    /// outermost first, then which tool and how (<see cref="ToolException"/>: one that failed, didn't start or wrote too
    /// much), else that the extractor failed, with the exception's type (<see cref="TypeOf"/>). Never a message: one could
    /// repeat what a tool was given or wrote, or a secret, and the summary is shared beyond the run's log, which keeps the
    /// whole error and which the runner's summary points to. Throw <see cref="Fail"/> to share a reason. Either way, a
    /// failed tool's <see cref="ToolCommand.Purpose"/>, the author's words, leads it, once: <c>Building the application
    /// failed: dotnet exited with exit code 1</c>.
    /// </summary>
    internal static string Summary(Exception error, Summaries summaries = Summaries.Sdk)
    {
        var (summary, tool) = Unpurposed(error, summaries);
        if (tool?.Purpose is not { } purpose)
        {
            return summary;
        }

        return Bounded(WellFormed(string.Create(CultureInfo.InvariantCulture, $"{purpose} failed: {summary}")));
    }

    /// <summary>
    /// <see cref="Summary"/> without the purpose that leads it, and the failed tool it says, whose purpose that is.
    /// </summary>
    private static (string Summary, ToolException? Tool) Unpurposed(Exception error, Summaries summaries)
    {
        // A failed tool's whole message, which ends with what it wrote: no other message may share it.
        var toolMessage = summaries == Summaries.Messages ? ToolText.WholeMessageIn(error) : "";
        var stages = new List<string>();
        var said = new List<string>();
        string? type = null;
        var seen = new HashSet<Exception>(ReferenceEqualityComparer.Instance);
        var at = error;
        for (var depth = 0; at is not null && depth < Limits.MaxFailureCauses && seen.Add(at); depth++, at = at.InnerException)
        {
            switch (at)
            {
                case ToolException tool:
                    // With messages shared, a tool's error follows the words around it, its own never.
                    return (Bounded(WellFormed(string.Join(": ", [.. summaries == Summaries.Messages ? said : stages, ToolSummary(tool)]))), tool);
                case AggregateException aggregate when summaries == Summaries.Messages && ToolIn(aggregate) is (var held, var whole) && (held is not null || !whole):
                    // Its message holds each of its exceptions', a tool's output among them: the tool is said instead, and
                    // none of it past the search's bound, where a tool may be.
                    if (held is not null)
                    {
                        return (Bounded(WellFormed(string.Join(": ", [.. said, ToolSummary(held)]))), held);
                    }

                    break;
                case StageFailedException stage:
                    var words = string.Create(CultureInfo.InvariantCulture, $"The stage `{stage.StageName}` failed");
                    if (!stages.Contains(words, StringComparer.Ordinal))
                    {
                        stages.Add(words);
                        said.Add(words);
                    }

                    break;
                default:
                    type ??= TypeOf(at);

                    // A message is read only when it may be shared: an override of Message can do anything.
                    var own = summaries == Summaries.Messages ? ToolText.Without(OwnWords(MessageOf(at).Trim(), at.InnerException), toolMessage) : "";
                    if (own.Length > 0 && !said.Contains(own, StringComparer.Ordinal))
                    {
                        said.Add(own);
                    }

                    break;
            }

            // An aggregate's message holds each of its exceptions': with its messages shared, the chain ends with it.
            if (summaries == Summaries.Messages && at is AggregateException)
            {
                break;
            }
        }

        if (summaries == Summaries.Messages)
        {
            var shared = string.Join(": ", said);
            return (shared.Length == 0 ? Messages.ExtractorFailed : Bounded(WellFormed(shared)), null);
        }

        var failed = Messages.ExtractorFailed;
        if (stages.Count > 0)
        {
            failed = stages[^1];
            stages.RemoveAt(stages.Count - 1);
        }

        stages.Add(type is null ? failed : string.Create(CultureInfo.InvariantCulture, $"{failed} with {type}"));
        return (Bounded(WellFormed(string.Join(": ", stages))), null);
    }

    /// <summary>
    /// The first <see cref="ToolException"/> <paramref name="aggregate"/> holds, however deep among its exceptions and
    /// their inner ones, looking at no more than <see cref="Limits.MaxFailureCauses"/> of them (<see langword="null"/>
    /// for none), and whether that search saw them all.
    /// </summary>
    private static (ToolException? Tool, bool Whole) ToolIn(AggregateException aggregate)
    {
        var seen = new HashSet<Exception>(ReferenceEqualityComparer.Instance) { aggregate };
        var pending = new Queue<Exception>(aggregate.InnerExceptions);
        while (pending.Count > 0 && seen.Count <= Limits.MaxFailureCauses)
        {
            var at = pending.Dequeue();
            if (!seen.Add(at))
            {
                continue;
            }

            if (at is ToolException tool)
            {
                return (tool, true);
            }

            if (at is AggregateException nested)
            {
                foreach (var next in nested.InnerExceptions)
                {
                    pending.Enqueue(next);
                }
            }
            else if (at.InnerException is { } inner)
            {
                pending.Enqueue(inner);
            }
        }

        return (null, pending.Count == 0);
    }

    /// <summary>
    /// The type <paramref name="error"/> is (<c>System.InvalidOperationException</c>), as a failure's summary may say it:
    /// a name, never text; <see langword="null"/> for one with no such name.
    /// </summary>
    private static string? TypeOf(Exception error)
    {
        var type = error.GetType();
        return new[] { type.FullName, type.Name }.FirstOrDefault(name => name is { Length: > 0 and <= MaxTypeChars } && name.All(TypeNameChar));
    }

    /// <summary>Whether <paramref name="c"/> can be in a type's name as a summary says it.</summary>
    private static bool TypeNameChar(char c) => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or '`' or '+';

    /// <summary>
    /// What a failed tool says in a summary: which tool it was and its exit code; that a tool failed, for one made
    /// without them.
    /// </summary>
    private static string ToolSummary(ToolException failed)
    {
        var tool = failed.Tool;
        var named = !string.IsNullOrEmpty(tool);
        return failed switch
        {
            ToolFailedException exited when named => string.Create(CultureInfo.InvariantCulture, $"{tool} exited with exit code {exited.ExitCode}"),
            ToolOutputTooLargeException over when named => ToolOutputTooLargeException.Described(tool!, over.Limit, over.Written, over.ExtractionLimit),
            ToolOutputTooLargeException => ToolOutputTooLargeException.Unnamed,
            ToolNotStartedException when named => string.Create(CultureInfo.InvariantCulture, $"Could not start {tool}"),
            ToolNotStartedException => ToolNotStartedException.Unnamed,
            _ when named => string.Create(CultureInfo.InvariantCulture, $"{tool} failed"),
            _ => ToolFailedException.Unnamed,
        };
    }

    /// <summary>
    /// <paramref name="message"/> without <paramref name="inner"/>'s message when it ends with it whole, after nothing or a
    /// separator (white space, <c>:</c>, <c>;</c>, <c>,</c> or <c>-</c>): the chain says it next. What's left loses its
    /// trailing separators. Words that only end as the inner message does are the author's own.
    /// </summary>
    private static string OwnWords(string message, Exception? inner)
    {
        var said = inner is null ? "" : MessageOf(inner).Trim();
        if (said.Length == 0 || !message.EndsWith(said, StringComparison.Ordinal))
        {
            return message;
        }

        var before = message[..^said.Length];
        return before.Length == 0 || IsSeparator(before[^1]) ? before.TrimEnd().TrimEnd(Separators).TrimEnd() : message;
    }

    /// <summary>The marks besides white space that may separate a message's own words from its cause's message.</summary>
    private static readonly char[] Separators = [':', ';', ',', '-', ' ', '\t', '\n', '\r'];

    /// <summary>Whether <paramref name="character"/> may end a message's own words before its cause's message.</summary>
    private static bool IsSeparator(char character) => char.IsWhiteSpace(character) || Separators.Contains(character);

    /// <summary>
    /// <paramref name="error"/>'s message; nothing when reading it throws, as an override of <see cref="Exception.Message"/>
    /// can, so the failure is still reported.
    /// </summary>
    internal static string MessageOf(Exception error)
    {
        try
        {
            // An override can return null.
            return error.Message ?? "";
        }
        catch (Exception unreadable) when (unreadable is not OutOfMemoryException)
        {
            return "";
        }
    }

    /// <summary>
    /// <paramref name="error"/> as the log shows it, with its type, inner exceptions and stack; its message when that
    /// can't be had, as an override of <see cref="Exception.ToString"/> can throw.
    /// </summary>
    private static string Shown(Exception error)
    {
        try
        {
            return error.ToString();
        }
        catch (Exception unshown) when (unshown is not OutOfMemoryException)
        {
            return MessageOf(error);
        }
    }

    /// <summary>
    /// <paramref name="text"/> with a lone surrogate, which JSON can't write, as U+FFFD, as <see cref="Rune"/> decodes it.
    /// </summary>
    private static string WellFormed(string text)
    {
        var formed = new StringBuilder(text.Length);
        foreach (var character in text.EnumerateRunes())
        {
            formed.Append(character.ToString());
        }

        return formed.ToString();
    }

    /// <summary>
    /// <paramref name="text"/> when it has at most <see cref="Limits.MaxSummaryChars"/> characters, else at most that
    /// many of them followed by an ellipsis. A cut inside a word keeps none of that word: a URL cut before its
    /// <c>@host</c> would keep credentials no redaction can recognise. A word ends at Unicode White_Space, where the
    /// runner's redaction ends a URL.
    /// </summary>
    private static string Bounded(string text)
    {
        List<Rune> characters = [.. text.EnumerateRunes()];
        if (characters.Count <= Limits.MaxSummaryChars)
        {
            return text;
        }

        var end = Limits.MaxSummaryChars;
        while (end > 0 && !Rune.IsWhiteSpace(characters[end]))
        {
            end--;
        }

        var kept = new StringBuilder();
        foreach (var character in characters.Take(end))
        {
            kept.Append(character.ToString());
        }

        return $"{kept.ToString().TrimEnd()}…";
    }

    /// <summary>The <see cref="ExtractorFailedException"/> <paramref name="error"/> is or wraps, if any.</summary>
    internal static ExtractorFailedException? Failure(Exception? error)
    {
        for (; error is not null; error = error.InnerException)
        {
            if (error is ExtractorFailedException failure)
            {
                return failure;
            }
        }

        return null;
    }

    /// <summary>
    /// The failure to throw when the extractor fails for <paramref name="summary"/>, the first error it found being
    /// <paramref name="first"/>: <c>throw Extractor.Fail("The build failed with 2 errors", first);</c>.
    /// </summary>
    public static ExtractorFailedException Fail(string summary, Diagnostic? first = null) => new(summary, first);

    /// <summary>
    /// Writes <paramref name="args"/> to stderr, the run's log, separated by spaces, on a line of their own. The way to
    /// write diagnostics: stdout isn't the extraction's any more, but stderr is always the log. A warning that should be
    /// shown with the projection is <see cref="Request.Warn"/>'s, which reports it in the extraction.
    /// </summary>
    /// <param name="args">What to write, each as its <see cref="object.ToString"/> says, <see langword="null"/> as nothing.</param>
    public static void Log(params object?[] args)
    {
        ArgumentNullException.ThrowIfNull(args);
        Console.Error.WriteLine(string.Join(' ', args.Select(arg => Convert.ToString(arg, CultureInfo.InvariantCulture))));
    }

    /// <summary>Writes <c>error: message</c> to <paramref name="stderr"/>, bounded as the runner reads it.</summary>
    private static void Error(TextWriter stderr, string message)
    {
        var line = $"error: {message}";
        var bytes = Encoding.UTF8.GetBytes(line);
        if (bytes.Length > Contract.MaxErrorBytes)
        {
            var kept = Encoding.UTF8.GetString(bytes, 0, Contract.MaxErrorBytes).TrimEnd('\uFFFD');
            // A word the cut falls inside is left out: a URL cut before its `@host` would keep credentials the runner's
            // redaction can't recognise.
            var end = kept.Length;
            if (end < line.Length && !char.IsWhiteSpace(line[end]))
            {
                while (end > 0 && !char.IsWhiteSpace(kept[end - 1]))
                {
                    end--;
                }
            }

            line = kept[..end].TrimEnd();
        }

        stderr.WriteLine(line);
    }
}
