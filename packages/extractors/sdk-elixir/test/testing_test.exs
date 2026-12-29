defmodule Projections.TestingTest do
  use ExUnit.Case, async: true

  alias Projections.Testing
  alias Projections.Testing.{Preservation, PreservationError}

  setup {Projections.Test.Requests, :tmp_dir}

  test "a fixture request reads the fixture's files", %{tmp_dir: root} do
    File.write!(Path.join(root, "mix.exs"), "project")
    request = Testing.fixture_request(root, inputs: %{"file" => "mix.exs"})
    assert Projections.Request.files(request) == ["mix.exs"]

    assert Projections.Request.read_text!(request, Projections.Request.inputs(request)["file"]) ==
             "project"

    refute Projections.Request.trusted?(request)
  end

  test "a golden file is compared, or written when asked", %{tmp_dir: root} do
    file = Path.join(root, "golden.json")

    assert_raise Projections.Testing.GoldenError, ~r/No golden file/, fn ->
      Testing.match_golden(file, %{"a" => 1})
    end

    File.write!(file, "{\n  \"a\": [\n    1\n  ]\n}\n")
    assert Testing.match_golden(file, %{a: [1]}) == :ok

    assert_raise Projections.Testing.GoldenError, ~r/differs/, fn ->
      Testing.match_golden(file, %{"a" => 2})
    end

    held = %Projections.ExactNumbers.Held{text: "1e+400"}
    File.write!(file, "{\n  \"a\": {\n    \"held\": [\n      1e+400\n    ]\n  }\n}\n")
    assert Testing.match_golden(file, %{"a" => %{"held" => [held]}}) == :ok
  end

  test "an extension keeps the built-in's items and adds its own" do
    built_in = %{
      "protocolVersion" => 0,
      "schema" => "graph/v0",
      "entities" => [%{"id" => "a", "kind" => "k", "label" => "A"}],
      "relationships" => []
    }

    extended = %{
      built_in
      | "entities" => built_in["entities"] ++ [%{"id" => "b", "kind" => "k", "label" => "B"}]
    }

    assert Preservation.compose(fn -> built_in end, fn -> extended end).added == ["b"]

    changed = %{built_in | "entities" => [%{"id" => "a", "kind" => "k", "label" => "Z"}]}

    assert_raise PreservationError, "The extension changed built-in item a", fn ->
      Preservation.compose(fn -> built_in end, fn -> changed end)
    end
  end

  test "a relationship with labelParts needs a label, as the extraction schema requires" do
    parts = [%{"text" => "uses", "format" => "text"}]

    edge = %{
      "id" => "uses:a->a",
      "kind" => "uses",
      "from" => "a",
      "to" => "a",
      "labelParts" => parts
    }

    extraction = %{
      "protocolVersion" => 0,
      "schema" => "graph/v0",
      "entities" => [%{"id" => "a", "kind" => "k", "label" => "A"}],
      "relationships" => [edge]
    }

    assert_raise PreservationError, ~r{/relationships/0/label must be a string}, fn ->
      Preservation.compose(fn -> extraction end, fn -> extraction end)
    end

    labeled = %{extraction | "relationships" => [Map.put(edge, "label", "uses")]}
    assert Preservation.compose(fn -> labeled end, fn -> labeled end).added == []
  end

  test "labelParts must join exactly to the label, as the Engine requires" do
    parts = [%{"text" => "B", "format" => "code"}]
    entity = %{"id" => "a", "kind" => "k", "label" => "A", "labelParts" => parts}
    edge = %{"id" => "uses:a->a", "kind" => "uses", "from" => "a", "to" => "a"}

    extraction = %{
      "protocolVersion" => 0,
      "schema" => "graph/v0",
      "entities" => [entity],
      "relationships" => []
    }

    assert_raise PreservationError,
                 ~r{/entities/0/labelParts must join exactly to the label},
                 fn ->
                   Preservation.compose(fn -> extraction end, fn -> extraction end)
                 end

    mismatched = %{
      extraction
      | "entities" => [%{entity | "label" => "B"}],
        "relationships" => [Map.merge(edge, %{"label" => "uses", "labelParts" => parts})]
    }

    assert_raise PreservationError,
                 ~r{/relationships/0/labelParts must join exactly to the label},
                 fn -> Preservation.compose(fn -> mismatched end, fn -> mismatched end) end

    joined = %{
      mismatched
      | "relationships" => [
          Map.merge(edge, %{
            "label" => "uses B",
            "labelParts" => [%{"text" => "uses ", "format" => "text"} | parts]
          })
        ]
    }

    assert Preservation.compose(fn -> joined end, fn -> joined end).added == []
  end

  test "an extension that keeps a built-in's exact numbers preserves them" do
    extraction = %{
      "protocolVersion" => 0,
      "schema" => "graph/v0",
      "entities" => [
        %{
          "id" => "a",
          "kind" => "k",
          "label" => "A",
          "data" => %{"max" => 9_223_372_036_854_775_807}
        }
      ],
      "relationships" => [],
      "metadata" => %{"limit" => 9_007_199_254_740_992, "ceiling" => 1.0e308}
    }

    assert Preservation.compose(fn -> extraction end, fn -> extraction end).added == []
  end

  test "evidence positions accept integral JSON numbers within safe bounds" do
    extraction = %{
      "protocolVersion" => 0,
      "schema" => "graph/v0",
      "entities" => [
        %{
          "id" => "a",
          "kind" => "k",
          "label" => "A",
          "evidence" => [
            %{
              "kind" => "file",
              "source" => "a.ex",
              "location" => %{"line" => 1.0, "column" => 1.0e1}
            }
          ]
        }
      ],
      "relationships" => []
    }

    assert Preservation.compose(fn -> extraction end, fn -> extraction end).added == []

    for line <- [0.0, 1.5, 9_007_199_254_740_992.0] do
      [entity] = extraction["entities"]
      [evidence] = entity["evidence"]

      invalid =
        put_in(extraction, ["entities"], [
          put_in(entity, ["evidence"], [put_in(evidence, ["location", "line"], line)])
        ])

      assert_raise PreservationError, ~r{/location}, fn ->
        Preservation.compose(fn -> invalid end, fn -> invalid end)
      end
    end
  end
end
