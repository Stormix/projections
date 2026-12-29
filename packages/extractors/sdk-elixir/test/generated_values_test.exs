defmodule Projections.GeneratedValuesTest do
  use ExUnit.Case, async: true

  alias Projections.{Basis, CanonicalJSON, Generations, Graph}

  setup {Projections.Test.Requests, :tmp_dir}

  test "canonical JSON writes numbers and keys as JavaScript does" do
    assert CanonicalJSON.encode!(%{
             "b" => [1.0, 0.1, 1.0e21, 1.0e-7, 123.456, -0.0, 100],
             "a" => "é\n",
             "\u{1F600}" => 1,
             "\uFF5E" => 2
           }) ==
             ~s({"a":"é\\n","b":[1,0.1,1e+21,1e-7,123.456,0,100],"😀":1,"～":2})

    assert CanonicalJSON.encode!(12_345_678_901_234_567_890) == "12345678901234567000"
    assert CanonicalJSON.encode!(0.000001) == "0.000001"

    assert_raise ArgumentError, "JSON numbers are finite, not Infinity", fn ->
      CanonicalJSON.encode!(Integer.pow(10, 400))
    end
  end

  test "a basis hashes its parts but the model, and its digest keys the generation store", %{} do
    basis = Basis.new(%{"source" => "a", :model => "gpt", "prompt" => %{"text" => "hi"}})
    assert basis["model"] == "gpt"
    assert basis["source"] == Basis.sha256("a")
    assert basis["prompt"] == Basis.sha256(~s({"text":"hi"}))
    assert_raise ArgumentError, ~r/A basis has 1 to 16 parts, not 0/, fn -> Basis.new(%{}) end
    assert_raise ArgumentError, ~r/Basis part "1x"/, fn -> Basis.new(%{"1x" => "a"}) end

    assert_raise ArgumentError, ~r/names a part twice/, fn ->
      Basis.new(%{:source => "one", "source" => "two"})
    end

    generations = %Generations{values: %{{"/data/summary", Basis.digest(basis)} => "stored"}}
    assert Generations.generate(generations, "/data/summary", basis, fn -> "new" end) == "stored"
    assert Generations.generate(generations, "/data/other", basis, fn -> "new" end) == "new"
  end

  test "the generation store is read from the request, a damaged line skipped", %{tmp_dir: root} do
    file = Path.join(root, "generations.jsonl")
    File.write!(file, ~s({"path":"/a","basis":"sha256:x","value":1}\nnot json\n))
    request = Projections.Test.Requests.request(root)
    request = %{request | json: Map.put(request.json, "generations", %{"file" => file})}
    assert Generations.read(request).values == %{{"/a", "sha256:x"} => 1}
  end

  test "a replayed exact number no float holds is held, and written as its text", %{tmp_dir: root} do
    file = Path.join(root, "generations.jsonl")

    File.write!(
      file,
      ~s({"path":"/a","basis":"sha256:x","value":[{"exactNumber":"1e+400"},{"exactNumber":"1e+308"},{"exactNumber":"1e-400"}]}\n)
    )

    request = Projections.Test.Requests.request(root)
    request = %{request | json: Map.put(request.json, "generations", %{"file" => file})}
    [held, float, tiny] = Generations.read(request).values[{"/a", "sha256:x"}]
    assert tiny == %Projections.ExactNumbers.Held{text: "1e-400"}
    assert held == %Projections.ExactNumbers.Held{text: "1e+400"}
    assert float == 1.0e308
    assert IO.iodata_to_binary(Projections.JSON.encode!([held])) == "[1e+400]"
    assert Projections.JSON.to_term(%{"a" => held}) == %{"a" => held}

    # The graph checks data as it is written, keeping the held number itself.
    data = %{"limit" => held, "wide" => Integer.pow(10, 400)}

    graph =
      Graph.new()
      |> Graph.entity(%{"id" => "a", "kind" => "k", "label" => "A", "data" => data})
      |> Graph.entity(%{"id" => "b", "kind" => "k", "label" => "B"})
      |> Graph.connect(%{"kind" => "caps", "from" => "a", "to" => "b", "data" => data})

    assert_raise ArgumentError, ~r/exponent form/, fn ->
      Projections.JSON.encode!([%Projections.ExactNumbers.Held{text: "1,2"}])
    end

    assert Projections.ExactNumbers.fields(%{"tag" => %{exactNumber: "12"}}) ==
             %{"tag" => %{"~exactNumber" => "12"}}

    assert graph.nodes["a"]["data"] == data
    assert graph.edges["caps:a->b"]["data"] == data
  end

  test "a graph keeps items once by ID, in ID order, and keeps a team out of reserved namespaces" do
    graph =
      Graph.new(["prisma"])
      |> Graph.entity(%{"id" => "prisma:b", "kind" => "table", "label" => "B"})
      |> Graph.draw(%{id: "team:a", kind: "note", label: "A"})
      |> Graph.entity(%{"id" => "prisma:b", "kind" => "table", "label" => "again"})
      |> Graph.connect(%{"kind" => "notes", "from" => "team:a", "to" => "prisma:b"})

    assert Enum.map(Graph.entities(graph), & &1["label"]) == ["B", "A"]
    assert [%{"id" => "notes:team:a->prisma:b"}] = Graph.relationships(graph)

    assert_raise ArgumentError, ~r/reserved by the built-in/, fn ->
      Graph.draw(graph, %{"id" => "prisma:c", "kind" => "k", "label" => "C"})
    end

    assert Projections.Stage.name("prisma", "tables") == "prisma/tables"
  end

  test "graph items retain label formats and parts" do
    parts = [%{"text" => "Item", "format" => "code"}]

    graph =
      Graph.new()
      |> Graph.entity(%{
        "id" => "a",
        "kind" => "item",
        "label" => "Item",
        "labelFormat" => "code",
        "labelParts" => parts
      })
      |> Graph.connect(%{
        "kind" => "uses",
        "from" => "a",
        "to" => "a",
        "label" => "Item",
        "labelFormat" => "code",
        "labelParts" => parts
      })

    assert [%{"labelFormat" => "code", "labelParts" => ^parts}] = Graph.entities(graph)
    assert [%{"labelFormat" => "code", "labelParts" => ^parts}] = Graph.relationships(graph)
  end
end
