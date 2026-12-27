defmodule Projections.JSONTest do
  use ExUnit.Case, async: true

  alias Projections.JSON
  alias Projections.JSON.DecodeError

  test "reads every kind of value, whole numbers exactly" do
    assert JSON.decode!(
             ~s({"a": [1, -2.5, 1e2, true, false, null, "x\\u00e9\\ud83d\\ude00"], "big": 12345678901234567890})
           ) ==
             %{
               "a" => [1, -2.5, 100.0, true, false, nil, "xé😀"],
               "big" => 12_345_678_901_234_567_890
             }
  end

  test "refuses a member given twice, a lone surrogate, a number no float holds and what follows the value" do
    for text <- [
          ~s({"a": 1, "a": 2}),
          ~s("\\ud83d"),
          "1e400",
          "[1] 2",
          "{",
          ~s("a\nb"),
          "01",
          "1.",
          "--1",
          "-",
          ~s("\\u+041"),
          ~s("\\u-001"),
          <<34, 255, 34>>
        ] do
      assert {:error, %DecodeError{}} = JSON.decode(text), "#{inspect(text)} was read"
    end
  end

  test "a map with a key given as a string and as an atom is refused, never one of them dropped" do
    assert_raise ArgumentError, ~r/has the key "a" twice/, fn ->
      JSON.to_term(%{"a" => 1, a: 2})
    end
  end

  test "writes members in order of key, escaping what JSON must" do
    written =
      %{"b" => 1, :a => "q\"\\\n\u0001é", "c" => [nil, 1.5]}
      |> JSON.encode!()
      |> IO.iodata_to_binary()

    assert written == ~s({"a":"q\\"\\\\\\n\\u0001é","b":1,"c":[null,1.5]})
  end

  test "writes a record as its JSON, and refuses what JSON can't hold" do
    entity = %Projections.Schema.Entity{id: "a", kind: "k", label: "A"}

    assert JSON.decode!(IO.iodata_to_binary(JSON.encode!([entity]))) == [
             %{"id" => "a", "kind" => "k", "label" => "A"}
           ]

    assert_raise ArgumentError, fn -> JSON.encode!({:tuple}) end
    assert_raise ArgumentError, fn -> JSON.encode!(<<255>>) end
    assert_raise ArgumentError, fn -> JSON.encode!(%{"a" => 1, :a => 2}) end
  end
end
