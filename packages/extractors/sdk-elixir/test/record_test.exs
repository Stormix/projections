defmodule Projections.RecordTest do
  use ExUnit.Case, async: true

  alias Projections.Schema.{Entity, Evidence, Extraction}

  doctest Projections.Record

  test "reads nested records leniently and writes them back as they were" do
    json = %{
      "protocolVersion" => 0,
      "schema" => "graph/v0",
      "entities" => [
        %{
          "id" => "a",
          "kind" => "k",
          "label" => "A",
          "evidence" => [%{"kind" => "file", "source" => "a.ex"}],
          "future" => 1
        }
      ],
      "relationships" => [],
      "newer" => %{"field" => true}
    }

    extraction = Extraction.from_json(json)

    assert [%Entity{evidence: [%Evidence{source: "a.ex"}], extra: %{"future" => 1}}] =
             extraction.entities

    assert extraction.extra == %{"newer" => %{"field" => true}}
    assert Extraction.to_json(extraction) == json
  end

  test "a new record's required lists are empty" do
    assert Extraction.to_json(%Extraction{protocol_version: 0, schema: "graph/v0"}) ==
             %{
               "protocolVersion" => 0,
               "schema" => "graph/v0",
               "entities" => [],
               "relationships" => []
             }

    assert Projections.Domains.Api.TypeParameter.to_json(%Projections.Domains.Api.TypeParameter{
             name: "T"
           }) == %{"name" => "T", "constraints" => []}
  end

  test "reading an absent required list preserves its absence" do
    json = %{"protocolVersion" => 0, "schema" => "graph/v0", "entities" => []}
    assert Extraction.to_json(Extraction.from_json(json)) == json
  end

  test "a domain's constructor makes the item of its kind, its data the record" do
    column =
      Projections.Domains.Database.column(
        "column:a",
        "a",
        %Projections.Domains.Database.ColumnData{type: "int", primary_key: true}
      )

    assert Entity.to_json(column) == %{
             "id" => "column:a",
             "kind" => "column",
             "label" => "a",
             "data" => %{"type" => "int", "primaryKey" => true}
           }
  end
end
