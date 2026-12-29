defmodule Projections.Elixir.PathsTest do
  use ExUnit.Case, async: true

  alias Projections.Elixir.Paths

  doctest Paths

  test "normalizes `.` segments, empty segments, a trailing `/` and inner `..`" do
    assert Paths.normalize("./lib") == {:ok, "lib"}
    assert Paths.normalize("lib/./shop//accounts/") == {:ok, "lib/shop/accounts"}
    assert Paths.normalize("web/../lib/shop/..") == {:ok, "lib"}
    assert Paths.normalize(".") == {:ok, "."}
    assert Paths.normalize("./") == {:ok, "."}
    assert Paths.normalize("lib/..") == {:ok, "."}
  end

  test "a path that leaves the project is an error" do
    assert Paths.normalize("../shared") == {:error, :outside_project}
    assert Paths.normalize("lib/../../shared") == {:error, :outside_project}
    assert Paths.normalize("/lib") == {:error, :outside_project}
    assert Paths.normalize("lib/\0x") == {:error, :outside_project}
  end

  test "on Windows, `\\` separates segments and a drive leaves the project" do
    assert Paths.normalize("lib\\x\\y.ex", true) == {:ok, "lib/x/y.ex"}
    assert Paths.normalize(".\\lib\\..\\web", true) == {:ok, "web"}
    assert Paths.normalize("..\\x", true) == {:error, :outside_project}
    assert Paths.normalize("C:\\x", true) == {:error, :outside_project}
    assert Paths.normalize("\\lib", true) == {:error, :outside_project}
    assert Paths.normalize("/lib", true) == {:error, :outside_project}
  end

  test "elsewhere, `\\` and `:` are characters of a name" do
    assert Paths.normalize("lib\\x\\y.ex", false) == {:ok, "lib\\x\\y.ex"}
    assert Paths.normalize("..\\x", false) == {:ok, "..\\x"}
    assert Paths.normalize("C:\\x", false) == {:ok, "C:\\x"}
  end
end
