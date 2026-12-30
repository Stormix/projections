defmodule Projections.Conformance.Driver do
  @moduledoc false
  # The Elixir SDK's conformance driver (docs/contracts/extractors.md#conformance): reads one case, `{"family",
  # "case"}`, on stdin and writes `{"value"}` or `{"error"}` on stdout. Every case runs in this process, through the
  # SDK's public API alone: the SDK reads a request from any text, writes to any device, and returns its exit status
  # when asked to. Built only for the suite (MIX_ENV=conformance), never shipped.

  alias Projections.{Extractor, JSON, Pipeline, Request, Stage, StageFailedError}

  # How many characters of what a failed tool wrote a failures case's `quote` keeps.
  @quoted_characters 60

  @families %{
    "protocol" => :protocol,
    "scope-globs" => :protocol,
    "round-trip" => :round_trip,
    "contract" => :contract,
    "failures" => :failures,
    "result" => :result,
    "tokens" => :tokens,
    "composition" => :composition,
    "preservation" => :preservation,
    "well-formed" => :well_formed
  }

  defmodule Raised do
    @moduledoc false
    # An error a case raises, its `cause` the error it wraps.
    defexception [:message, :cause]
  end

  def main do
    given = IO.read(:stdio, :eof) |> JSON.decode!()
    family = given["family"]

    answer =
      case Map.fetch(@families, family) do
        {:ok, function} ->
          try do
            %{"value" => apply(__MODULE__, function, [given["case"]])}
          rescue
            error -> %{"error" => Exception.message(error)}
          end

        :error ->
          %{"error" => "this driver has no family #{family}"}
      end

    IO.write(:stdio, JSON.encode!(answer))
    System.halt(0)
  end

  # A protocol case: the case's request (or its text) read, then its accessors answered, its checks, warnings and
  # failure or extraction run, as an extractor written in Elixir would.
  def protocol(test_case) do
    text =
      Map.get_lazy(test_case, "stdinText", fn ->
        IO.iodata_to_binary(JSON.encode!(test_case["stdin"]))
      end)

    {:ok, log} = StringIO.open("")

    if Map.has_key?(test_case, "fail") do
      {report, _status, _log} = captured(text, fn request -> act(request, test_case) end, [])
      report
    else
      request = Request.read!(text, log: log)
      act(request, test_case)
    end
  end

  defp act(request, test_case) do
    case test_case do
      %{"accessors" => accessors} ->
        Map.new(accessors, fn name -> {name, accessor(request, name)} end)

      _ ->
        checked =
          for [name, argument] <- Map.get(test_case, "checks", []) do
            case name do
              "subjectExists" -> Request.subject_exists?(request, argument)
              "subjectMatches" -> Request.subject_matches?(request, argument)
            end
          end

        Enum.each(Map.get(test_case, "warnings", []), &Request.warn(request, &1))

        cond do
          Map.has_key?(test_case, "fail") ->
            apply(Extractor, :fail, test_case["fail"])

          Map.has_key?(test_case, "result") ->
            {:ok, out} = StringIO.open("")
            result = native(request, test_case["result"])
            Request.write(request, Request.finish(request, result), out)
            {:ok, {_, written}} = StringIO.close(out)
            JSON.decode!(written)

          true ->
            checked
        end
    end
  end

  # A case's result with each `{"native": [type, text]}` in its free-form data the number an Elixir extractor holds (an
  # integer of any size, a float, or `json`, as `Projections.JSON.decode!/1` reads a document), each `{"record":
  # fields}` those fields (a record writes its fields as a map), each `{"replayed": [path, model]}` the value the
  # generation store holds for that path and a basis of that model alone, and each `{"input": name}` that input as
  # `Projections.Request.inputs/1` reads it.
  defp native(request, result) do
    store = Projections.Generations.read(request)

    walk = fn
      data when is_map(data) ->
        Map.new(data, fn {key, value} -> {key, native_value(request, store, value)} end)

      data ->
        data
    end

    item = fn
      %{"data" => data} = item -> Map.put(item, "data", walk.(data))
      item -> item
    end

    items = fn
      listed when is_list(listed) -> Enum.map(listed, item)
      keyed when is_map(keyed) -> Map.new(keyed, fn {id, each} -> {id, item.(each)} end)
      other -> other
    end

    result
    |> Map.replace_lazy("entities", items)
    |> Map.replace_lazy("relationships", items)
    |> Map.replace_lazy("metadata", walk)
  end

  defp native_value(_request, _store, %{"native" => [type, text]} = marker)
       when map_size(marker) == 1,
       do: native_number(type, text)

  defp native_value(request, store, %{"record" => fields} = marker)
       when map_size(marker) == 1 and is_map(fields),
       do: native_value(request, store, fields)

  defp native_value(_request, store, %{"replayed" => [path, model]} = marker)
       when map_size(marker) == 1 do
    basis = Projections.Basis.new(%{"model" => model})

    Projections.Generations.generate(store, path, basis, fn ->
      raise "the generation store holds no value for #{path}"
    end)
  end

  defp native_value(request, _store, %{"input" => name} = marker)
       when map_size(marker) == 1 and is_binary(name),
       do: Map.get(Request.inputs(request), name)

  defp native_value(request, store, value) when is_map(value),
    do: Map.new(value, fn {key, item} -> {key, native_value(request, store, item)} end)

  defp native_value(request, store, value) when is_list(value),
    do: Enum.map(value, &native_value(request, store, &1))

  defp native_value(_request, _store, value), do: value

  defp native_number(type, text) when type in ["int64", "uint64", "integer"],
    do: String.to_integer(text)

  defp native_number("double", text) do
    {float, ""} = Float.parse(text)
    float
  end

  defp native_number("json", text), do: JSON.decode!(text)
  defp native_number(type, _text), do: raise("no native type #{type}")

  # A case's accessor, by its TypeScript name.
  defp accessor(request, name) do
    case name do
      "project" -> Request.project(request)
      "repositoryRoot" -> Request.repository_root(request)
      "root" -> Request.root(request)
      "checkout" -> Request.checkout(request)
      "cacheDirectory" -> Request.cache_directory(request)
      "id" -> Request.id(request)
      "definition" -> Request.definition(request)
      "inputs" -> Request.inputs(request)
      "trusted" -> Request.trusted?(request)
    end
  end

  # A round-trip case: a request or an extraction read into the SDK's types and written again.
  def round_trip(%{"message" => "request", "value" => value}) do
    value
    |> JSON.encode!()
    |> IO.iodata_to_binary()
    |> Request.read!()
    |> Request.message()
    |> Projections.Schema.Request.to_json()
  end

  def round_trip(%{"value" => value}),
    do:
      value
      |> Projections.Schema.Extraction.from_json()
      |> Projections.Schema.Extraction.to_json()

  # A contract case: the value the SDK uses for the constant the case names.
  def contract(%{"name" => name}) do
    function = name |> Macro.underscore() |> String.to_atom()

    if Code.ensure_loaded?(Projections.Contract) and
         function_exported?(Projections.Contract, function, 0) do
      apply(Projections.Contract, function, [])
    else
      raise "The SDK has no constant #{function}"
    end
  end

  # A failures case: an extractor run as Projections.Extractor.run/2 runs one, on the case's request, that warns and
  # then fails as the case says, or raises its error, each message's the one around the next's. Its answer is the
  # failure report it wrote, its exit status and what it wrote to stderr.
  def failures(test_case) do
    summaries = if test_case["summaries"] == "messages", do: :messages, else: :sdk
    text = IO.iodata_to_binary(JSON.encode!(test_case["stdin"]))

    {report, status, log} =
      captured(text, fn request -> failing(request, test_case) end, summaries: summaries)

    %{"exit" => status, "report" => report, "stderr" => log}
  end

  defp failing(request, test_case) do
    Enum.each(Map.get(test_case, "warnings", []), &Request.warn(request, &1))
    if Map.has_key?(test_case, "fail"), do: apply(Extractor, :fail, test_case["fail"])
    if Map.has_key?(test_case, "tools"), do: raise(wrapped(request, test_case))

    error =
      test_case["raise"]
      |> Enum.reverse()
      |> Enum.reduce(nil, fn message, cause -> %Raised{message: message, cause: cause} end)

    raise error
  end

  # The error a failures case's tool ends with, run by the SDK's runner, for its purpose: Elixir has no error for a
  # program that failed, so every tool is run by the SDK's. A command line runs through `sh -c`, never parsed.
  defp tool_error(request, tool) do
    [program | arguments] = tool["command"] || ["sh", "-c", tool["shell"]]

    try do
      Request.run(request, program, arguments,
        purpose: tool["purpose"],
        max_stdout: tool["maxStdout"]
      )

      raise "the tool #{inspect(tool)} succeeded"
    rescue
      error in [
        Projections.ToolFailedError,
        Projections.ToolOutputTooLargeError,
        Projections.ToolNotStartedError,
        Projections.ToolError
      ] ->
        error
    end
  end

  # A failures case's tools' error, through each of its `wrap` in turn.
  defp wrapped(request, test_case) do
    [first | _] = errors = Enum.map(test_case["tools"], &tool_error(request, &1))

    Enum.reduce(Map.get(test_case, "wrap", []), hd(errors), fn wrap, error ->
      cond do
        Map.has_key?(wrap, "aggregate") ->
          raise "Elixir has no error that holds several, which gaps.json declares"

        Map.has_key?(wrap, "stage") ->
          try do
            Pipeline.run(Pipeline.new([Stage.new(wrap["stage"], fn _ -> raise error end)]), nil)
          rescue
            failed in StageFailedError -> failed
          end

        true ->
          around(wrap, error, first)
      end
    end)
  end

  # `error` as a `cause`, `same`, `dashed`, `repeat`, `quote` or `embed` wrap raises it; a quote is of what the first
  # tool, `tool`, wrote, wherever its error now is.
  defp around(wrap, error, tool) do
    message = Exception.message(error)

    said =
      case wrap do
        %{"cause" => words} ->
          words

        %{"dashed" => words} ->
          "#{words} - #{message}"

        %{"same" => _} ->
          message

        %{"repeat" => words} ->
          "#{words}: #{message}"

        %{"quote" => words} ->
          "#{words}: #{String.slice(tool.stderr || "", 0, @quoted_characters)}"

        %{"embed" => words} ->
          "#{words} (#{message})"
      end

    %Raised{message: said, cause: error}
  end

  # A result case: an extractor whose request names a result file, run as Projections.Extractor.run/2 runs one, which
  # prints around publishing and runs a child whose stdout is the extractor's. Its answer is its exit status and what it
  # printed to stdout; the runner reads the result file itself.
  def result(test_case) do
    text = IO.iodata_to_binary(JSON.encode!(test_case["stdin"]))
    {:ok, stdout} = StringIO.open("")
    {:ok, stderr} = StringIO.open("")
    leader = Process.group_leader()
    Process.group_leader(self(), stdout)

    status =
      try do
        status =
          Extractor.run(
            fn request ->
              Request.root(request)
              if before = get_in(test_case, ["print", "before"]), do: IO.puts(before)

              if child = test_case["child"],
                do: System.cmd(hd(child["command"]), tl(child["command"]), into: IO.stream())

              if test_case["fail"], do: Extractor.fail(test_case["fail"])
              %{entities: Map.get(test_case, "entities", [])}
            end,
            stdin: text,
            stdout: stdout,
            stderr: stderr,
            halt: false
          )

        if after_it = get_in(test_case, ["print", "after"]), do: IO.puts(after_it)
        status
      after
        Process.group_leader(self(), leader)
      end

    {:ok, {_, printed}} = StringIO.close(stdout)
    %{"exit" => status, "stdout" => printed}
  end

  # A tokens case: the estimate, and the pieces the pre-tokenizer splits the text into.
  def tokens(test_case) do
    estimate =
      Projections.Tokens.estimate(test_case["text"], test_case["estimator"], test_case["family"])

    %{
      "expected" => Projections.TokenEstimate.to_json(estimate),
      "pieces" => Projections.Tokens.pieces(test_case["text"], test_case["estimator"])
    }
  end

  # A composition case: its stages, each adding its name to the context (one named `fails` fails), composed.
  def composition(test_case) do
    stage = fn name ->
      Stage.new(name, fn ran ->
        if name == "fails", do: raise("the stage `fails` ran"), else: ran ++ [name]
      end)
    end

    pipeline =
      Enum.reduce(test_case["operations"], Pipeline.new(Enum.map(test_case["stages"], stage)), fn
        ["replace", name, replacement], pipeline ->
          Pipeline.replace(pipeline, name, stage.(replacement))

        ["without", name], pipeline ->
          Pipeline.without(pipeline, name)

        ["before", name, names], pipeline ->
          Pipeline.insert_before(pipeline, name, Enum.map(names, stage))

        ["after", name, names], pipeline ->
          Pipeline.insert_after(pipeline, name, Enum.map(names, stage))
      end)

    if test_case["run"], do: Pipeline.run(pipeline, []), else: Pipeline.names(pipeline)
  end

  # A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time).
  def preservation(test_case) do
    runs = :counters.new(1, [])

    extend = fn ->
      :counters.add(runs, 1, 1)

      if :counters.get(runs, 1) > 1 and Map.has_key?(test_case, "again"),
        do: test_case["again"],
        else: test_case["extended"]
    end

    composed = Projections.Testing.Preservation.compose(fn -> test_case["builtIn"] end, extend)
    %{"added" => composed.added}
  end

  # A well-formed case: the harness over one extraction, as the built-in's and the extension's alike.
  def well_formed(test_case) do
    extraction = fn -> test_case["extraction"] end
    Projections.Testing.Preservation.compose(extraction, extraction)
    %{"wellFormed" => true}
  end

  # An extractor run as Projections.Extractor.run/2 runs one, on the request `text`: what it wrote to stdout, decoded,
  # its exit status and what it wrote to stderr.
  defp captured(text, extract, options) do
    {:ok, stdout} = StringIO.open("")
    {:ok, stderr} = StringIO.open("")

    status =
      Extractor.run(
        extract,
        [stdin: text, stdout: stdout, stderr: stderr, halt: false] ++ options
      )

    {:ok, {_, written}} = StringIO.close(stdout)
    {:ok, {_, logged}} = StringIO.close(stderr)
    {JSON.decode!(written), status, logged}
  end
end
