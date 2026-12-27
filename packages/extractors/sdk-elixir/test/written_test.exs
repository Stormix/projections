defmodule Projections.WrittenTest do
  use ExUnit.Case, async: true

  alias Projections.Domains.Api.WrittenFragment
  alias Projections.Written

  test "a written form's signature and fragments come from the same pushes" do
    written =
      Written.new()
      |> Written.push("def ", kind: "keyword")
      |> Written.push("")
      |> Written.push("run", kind: "name")
      |> Written.push("(", of: "/signatures/0/parameters")
      |> Written.push("request", of: "/signatures/0/parameters/0", kind: "parameter")
      |> Written.push(")", of: "/signatures/0/parameters")

    assert Written.signature(written) == "def run(request)"
    assert length(Written.fragments(written)) == 5, "empty text appends nothing"

    assert written |> Written.fragments() |> hd() |> WrittenFragment.to_json() ==
             %{"text" => "def ", "kind" => "keyword"}

    assert Written.text(Written.fragments(written), "/signatures/0/parameters") == "(request)"
    assert Written.text(Written.fragments(written), "/signatures/0/parameters/0") == "request"
    assert Written.text(Written.fragments(written), "/signatures/0/param") == ""
  end

  test "a written form's text reads fragments as maps too" do
    fragments = [
      %{"text" => "x: ", "of" => "/a"},
      %{"text" => "int", "of" => "/a/type"},
      %{"text" => ";"}
    ]

    assert Written.text(fragments) == "x: int;"
    assert Written.text(fragments, "/a") == "x: int"
  end
end
