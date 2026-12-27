defmodule Projections.ExtractorTest do
  use ExUnit.Case, async: true

  import Projections.Test.Requests

  alias Projections.{Extractor, JSON, Pipeline, Request, Stage}

  defmodule ThrowingMessage do
    defexception [:kind]
    def message(%{kind: :throw}), do: throw(:message_failed)
    def message(%{kind: :exit}), do: exit(:message_failed)
  end

  setup {Projections.Test.Requests, :tmp_dir}

  # An extractor run on a request for `root`, as a process runs it: its status, what it wrote and what it logged.
  defp run(root, extract, options \\ []) do
    {:ok, stdout} = StringIO.open("")
    {:ok, stderr} = StringIO.open("")
    text = IO.iodata_to_binary(JSON.encode!(request(root).json))

    status =
      Extractor.run(
        extract,
        [stdin: text, stdout: stdout, stderr: stderr, halt: false] ++ options
      )

    {:ok, {_, written}} = StringIO.close(stdout)
    {:ok, {_, logged}} = StringIO.close(stderr)
    {status, JSON.decode!(written), logged}
  end

  test "writes the finished extraction, its items given as maps, keyword lists of fields or records",
       %{tmp_dir: root} do
    File.write!(Path.join(root, "mix.exs"), "")

    {0, written, _} =
      run(root, fn request ->
        Request.subject_exists?(request, "mix.exs")
        Request.warn(request, %{message: "Slow", line: 2, path: "mix.exs"})

        [
          entities: [
            %Projections.Schema.Entity{id: "b", kind: :project, label: "B"},
            %{id: "a", kind: "project", label: "A"}
          ],
          missing_inputs: ["rebar.config"]
        ]
      end)

    assert written == %{
             "protocolVersion" => 0,
             "schema" => "graph/v0",
             "entities" => [
               %{"id" => "a", "kind" => "project", "label" => "A"},
               %{"id" => "b", "kind" => "project", "label" => "B"}
             ],
             "relationships" => [],
             "missingInputs" => ["rebar.config"],
             "presence" => "present",
             "warnings" => [%{"message" => "Slow", "path" => "mix.exs", "line" => 2}]
           }
  end

  test "a failure says the stage that failed and the error's type, never its message", %{
    tmp_dir: root
  } do
    pipeline = Pipeline.new([Stage.new("acme/read", fn _ -> raise "token s3cr3t" end)])
    {1, report, logged} = run(root, fn _request -> Pipeline.run(pipeline, nil) end)
    assert report["failure"]["summary"] == "The stage `acme/read` failed with RuntimeError"
    refute JSON.encode!(report) |> IO.iodata_to_binary() =~ "s3cr3t"
    assert logged =~ "token s3cr3t"
  end

  test "a value thrown or an exit is a failure too", %{tmp_dir: root} do
    {1, report, _} = run(root, fn _request -> throw(:token) end)
    assert report["failure"]["summary"] == "The extractor failed with throw"
  end

  test "with messages shared, the summary is the messages, outermost first", %{tmp_dir: root} do
    pipeline =
      Pipeline.new([Stage.new("acme/read", fn _ -> raise ArgumentError, "the file is empty" end)])

    {1, report, _} =
      run(root, fn _request -> Pipeline.run(pipeline, nil) end, summaries: :messages)

    assert report["failure"]["summary"] == "The stage `acme/read` failed: the file is empty"
  end

  test "a message callback that throws or exits cannot prevent reporting", %{tmp_dir: root} do
    for kind <- [:throw, :exit] do
      {1, report, _} =
        run(root, fn _request -> raise ThrowingMessage, kind: kind end, summaries: :messages)

      assert report["failure"]["summary"] == "The extractor failed"
    end
  end

  test "normalizing refuses a field given twice or a schema that isn't a name, never dropping one" do
    for given <- [
          %{:entities => [], "entities" => []},
          %{:missing_inputs => [], "missingInputs" => []},
          [entities: [], entities: []]
        ] do
      assert_raise ArgumentError, ~r/field twice/, fn -> Extractor.normalize(given) end
    end

    assert_raise ArgumentError, fn -> Extractor.normalize(%{schema: false}) end
    assert Extractor.normalize(%{schema: nil})["schema"] == "graph/v0"
  end

  test "a pipeline composes by name, and refuses a name it lacks before any stage runs" do
    stage = fn name -> Stage.new(name, &(&1 ++ [name])) end
    pipeline = Pipeline.new([stage.("a"), stage.("b")])

    assert pipeline |> Pipeline.insert_after("a", [stage.("mine")]) |> Pipeline.run([]) == [
             "a",
             "mine",
             "b"
           ]

    assert pipeline
           |> Pipeline.insert_before("a", [stage.("first")])
           |> Pipeline.without("b")
           |> Pipeline.names() == ["first", "a"]

    assert_raise ArgumentError,
                 ~r/before `gone`, which it doesn't have; its stages are a, b/,
                 fn -> Pipeline.insert_before(pipeline, "gone", []) end
  end
end
