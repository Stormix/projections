defmodule Projections.Extractor do
  @moduledoc """
  An extractor's entry point: `run/2` runs a function from the request to its extraction as the
  extractor process.

      Projections.Extractor.run(fn request ->
        entities =
          for path <- Projections.Request.files(request), Path.basename(path) == "mix.exs" do
            %{"id" => "project:" <> path, "kind" => "project", "label" => Path.dirname(path)}
          end

        %{entities: entities}
      end)

  `run/2` reads the request on stdin, runs the extractor, and writes its extraction (finished:
  items checked and in order, the subject's presence filled in, the warnings beside it): to the
  file the request names, so stdout is free for any output, or else to stdout. Every error is a
  failure report there instead, with the warnings so far: a failure raised with `fail/2` as it
  says, any other in the SDK's words alone (which stage failed, how a tool
  `Projections.Request.run/4` ran ended, or the exception's type), never its message, which can hold
  a tool's output or a secret. The whole error goes to stderr, the run's log, and the extractor
  exits with status 1.

  **To share why, fail with a reason in your own words**, keeping tool output and secrets out of
  it: `Projections.Extractor.fail("No mix.exs in the project: set inputs.project")`.
  `run(extract, summaries: :messages)` designates your exceptions' messages for output instead: you
  are then responsible for none of them holding a tool's output or a secret, and a tool's error
  still says only the SDK's words. Either way, a tool run with a `purpose:`, what the extractor was
  doing in your words, leads the summary with it (`Building the application failed: mix exited with
  exit code 1`).

  The summary follows an exception's `cause` field, where it has one holding another exception (as
  `Projections.StageFailedError` does), to find a failed tool or a failure raised with `fail/2`.
  """

  alias Projections.{
    Contract,
    Diagnostic,
    ExtractorFailedError,
    FailureSummary,
    JSON,
    Publishing,
    Request,
    Words
  }

  # The status an extractor exits with when it fails.
  @failed 1
  # How many errors deep a failure is looked for in an error's causes.
  @max_causes 16

  @typedoc "What an extractor does: the request in, the extraction out, as `Projections.Request.finish/2` takes it."
  @type extract :: (Request.t() -> term())

  @doc """
  Runs `extract` as the extractor process, then exits with its status: 0, or 1 when it failed.

  Options:

    * `:summaries` - what a failure's summary shares of an error the extractor doesn't raise with
      `fail/2`: `:sdk`, only the SDK's words (the default), or `:messages`, its messages.
    * `:halt` - `false` returns the status rather than exiting with it, to test an extractor or run
      one in a process that does more.
    * `:stdin` - the request's text, read instead of stdin.
    * `:stdout` and `:stderr` - the devices written instead of stdout and stderr.
  """
  @spec run(extract(), keyword()) :: non_neg_integer() | no_return()
  def run(extract, options \\ []) when is_function(extract, 1) do
    summaries = Keyword.get(options, :summaries, :sdk)

    unless summaries in [:sdk, :messages] do
      raise ArgumentError, "Summaries are :sdk or :messages, not #{inspect(summaries)}"
    end

    stdout = Keyword.get(options, :stdout, :stdio)
    stderr = Keyword.get(options, :stderr, :stderr)

    status =
      case read(options, stderr) do
        {:ok, request} ->
          extract(request, extract, stdout, stderr, summaries)

        {:error, kind, reason, stacktrace} ->
          failed(nil, kind, reason, stacktrace, stdout, stderr, summaries)
      end

    if Keyword.get(options, :halt, true), do: System.halt(status), else: status
  end

  defp read(options, stderr) do
    request =
      case Keyword.fetch(options, :stdin) do
        {:ok, text} -> Request.read!(text, log: stderr)
        :error -> Request.read_stdin!(:stdio, log: stderr)
      end

    {:ok, request}
  catch
    kind, reason -> {:error, kind, reason, __STACKTRACE__}
  end

  defp extract(request, extract, stdout, stderr, summaries) do
    finished = Request.finish(request, extract.(request))
    Request.write(request, finished, stdout)
    0
  catch
    kind, reason -> failed(request, kind, reason, __STACKTRACE__, stdout, stderr, summaries)
  end

  defp failed(request, kind, reason, stacktrace, stdout, stderr, summaries) do
    error = normalized(kind, reason, stacktrace)

    {summary, first} =
      case failure(error) do
        %ExtractorFailedError{summary: summary, first: first} -> {summary, first}
        nil -> {FailureSummary.of(error, summaries), nil}
      end

    # The report first, from the SDK's words alone: what logging the error runs (its message/1) is its own code, which
    # mustn't keep the report from being written.
    try do
      warnings = if request, do: Request.warnings(request), else: []
      report = JSON.encode!(Publishing.report(summary, first, warnings))
      Publishing.publish(Publishing.target(request), report, stdout)
    catch
      _kind, unpublished ->
        IO.write(
          stderr,
          "error: the failure report could not be published: #{FailureSummary.message_of(unpublished)}\n"
        )
    end

    IO.write(stderr, bounded("error: " <> shown(error, kind, reason, stacktrace)) <> "\n")
    @failed
  end

  # An error as the summary reads it: an exception, or `{kind, value}` for a value thrown or an exit.
  defp normalized(:error, reason, stacktrace), do: Exception.normalize(:error, reason, stacktrace)
  defp normalized(kind, value, _stacktrace), do: {kind, value}

  # The failure `error` is or has as a cause, if any.
  defp failure(error) do
    error
    |> Stream.unfold(fn
      nil -> nil
      at -> {at, FailureSummary.cause(at)}
    end)
    |> Stream.take(@max_causes)
    |> Enum.find(&match?(%ExtractorFailedError{}, &1))
  end

  # The error as the log shows it: a failure's summary and first error; any other with its type, message and stack,
  # then each cause's.
  defp shown(%ExtractorFailedError{} = failure, _kind, _reason, _stacktrace),
    do: Exception.message(failure)

  defp shown(error, kind, reason, stacktrace) do
    causes =
      error
      |> Stream.unfold(fn
        nil -> nil
        at -> {at, FailureSummary.cause(at)}
      end)
      |> Stream.drop(1)
      |> Stream.take(@max_causes)
      |> Enum.map(fn
        {kind, value} -> "\ncaused by: " <> Exception.format_banner(kind, value)
        cause -> "\ncaused by: " <> Exception.format_banner(:error, cause)
      end)

    Exception.format(kind, reason, stacktrace) <> Enum.join(causes)
  rescue
    _ -> FailureSummary.message_of(error)
  catch
    _, _ -> FailureSummary.message_of(error)
  end

  # `line` bounded as the runner reads an extractor's stderr: a word the cut falls inside is left out, since a URL cut
  # before its `@host` would keep credentials the runner's redaction can't recognize.
  defp bounded(line) do
    line = String.replace_invalid(String.trim_trailing(line))

    if byte_size(line) <= Contract.max_error_bytes() do
      line
    else
      kept =
        line
        |> binary_part(0, Contract.max_error_bytes())
        |> String.replace_invalid()
        |> String.trim_trailing("\uFFFD")

      next = binary_part(line, byte_size(kept), byte_size(line) - byte_size(kept))

      kept =
        if String.trim(String.first(next) || " ") == "",
          do: kept,
          else: kept |> String.reverse() |> String.replace(~r/^\S*/u, "") |> String.reverse()

      String.trim_trailing(kept)
    end
  end

  @doc """
  Raises the failure that ends the extractor for `summary`, the first error it found being
  `first` (a message, or a `Projections.Diagnostic` or a map of its fields), as a
  `Projections.ExtractorFailedError`: `run/2` writes its failure report, with the warnings
  reported so far, and Projections names it as the reason.

      Projections.Extractor.fail("The build failed with 2 errors", %{message: "undefined function", path: "lib/app.ex", line: 12})

  `summary` is shared beyond the run's log, so keep tool output and secrets out of it.
  """
  @spec fail(String.t(), Diagnostic.t() | String.t() | map() | nil) :: no_return()
  def fail(summary, first \\ nil) do
    unless is_binary(summary) and String.trim(summary) != "" do
      raise ArgumentError,
            Words.say(:fail_needs_summary,
              function: "Projections.Extractor.fail/2",
              summary: Words.quoted(summary)
            )
    end

    first = if first == nil, do: nil, else: Diagnostic.new(first, "The first error")
    raise ExtractorFailedError, summary: summary, first: first
  end

  @doc """
  Writes `message` to stderr, the run's log, on a line of its own. The way to write diagnostics:
  stdout isn't the extraction's any more, but stderr is always the log. A warning that should be
  shown with the projection is `Projections.Request.warn/2`'s, which reports it in the extraction.
  """
  @spec log(String.Chars.t()) :: :ok
  def log(message), do: IO.puts(:stderr, to_string(message))

  @doc """
  `extraction` checked and normalized, as `Projections.Request.finish/2` does it, without what a
  request found of its subject: its `protocolVersion` and `schema`, its items listed in order of ID
  and each checked for its basic shape, no ID shared, and its null optional fields left out. Read an
  extraction with it to compare it as the runner reads it. Raises `ArgumentError` when it isn't a
  well-formed extraction.
  """
  @spec normalize(term()) :: map()
  def normalize(extraction), do: Projections.Normalization.normalize(extraction)
end
