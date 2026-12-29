defmodule Projections.Testing do
  @moduledoc """
  Test helpers for extractors: a request for a fixture directory (`fixture_request/2`), golden
  files (`match_golden/2`), and the check for a pipeline composed on top of a built-in's
  (`Projections.Testing.Preservation.compose/3`). Test time, beside ExUnit.
  """

  @doc """
  The environment variable that makes `match_golden/2` write golden files rather than compare with
  them.
  """
  @spec update_golden() :: String.t()
  def update_golden, do: "PROJECTIONS_UPDATE_GOLDEN"

  @doc """
  A request for the revision in `root`, a fixture directory: what the runner would send an
  extractor for a copy of that revision, its files those under `root` (walked, so a fixture needs no
  Git repository), and `root` itself as the copy with no links in it the runner would give, so
  `Projections.Request`'s reads work (through any link the fixture itself holds). Options: `inputs:` (the definition's inputs), `trusted:` (false unless given), `id:`
  and `definition:` (more of the definition's fields). Give it to the function your extractor's
  process runs, instead of reading stdin.
  """
  @spec fixture_request(String.t(), keyword()) :: Projections.Request.t()
  def fixture_request(root, options \\ []) do
    root = Path.expand(root)
    id = Keyword.get(options, :id, "fixture")

    definition =
      Map.merge(
        %{
          "id" => id,
          "extractor" => %{"command" => ["mix", "run"]},
          "renderer" => "graph",
          "inputs" => Map.new(Keyword.get(options, :inputs, %{}))
        },
        Map.new(Keyword.get(options, :definition, %{}))
      )

    %{
      "protocolVersion" => Projections.Contract.protocol_version(),
      "projection" => %{"id" => id, "definition" => definition},
      "repository" => %{
        "root" => root,
        "checkout" => root,
        "mode" => "materialized",
        "linkFree" => %{"root" => root}
      },
      "capabilities" => %{"trusted" => Keyword.get(options, :trusted, false), "network" => false}
    }
    |> Projections.JSON.encode!()
    |> IO.iodata_to_binary()
    |> Projections.Request.read!(Keyword.take(options, [:log]))
  end

  @doc """
  Checks `value` against the golden file `file` (JSON, two-space indented, its keys in order,
  ending in a newline), and raises `Projections.Testing.GoldenError`, naming the file, when they differ or the file is missing. With `PROJECTIONS_UPDATE_GOLDEN=1` in
  the environment, it writes the file instead: review each difference before committing it.
  """
  @spec match_golden(String.t(), term()) :: :ok
  def match_golden(file, value) do
    text = pretty(Projections.JSON.to_term(value), "") <> "\n"

    if System.get_env(update_golden()) == "1" do
      File.mkdir_p!(Path.dirname(file))
      File.write!(file, text)
    else
      case File.read(file) do
        {:ok, ^text} ->
          :ok

        {:ok, _other} ->
          raise Projections.Testing.GoldenError,
                "#{file} differs from the value: if the change is intended, run with #{update_golden()}=1 and review the difference"

        {:error, _} ->
          raise Projections.Testing.GoldenError,
                "No golden file #{file}: run with #{update_golden()}=1 to write it, then review it"
      end
    end
  end

  # JSON two-space indented, as JSON.stringify(value, null, 2) writes it, keys in order. A held number is its text.
  defp pretty(%Projections.ExactNumbers.Held{} = value, _indent), do: encode(value)

  defp pretty(value, indent) when is_map(value) and map_size(value) > 0 do
    inner = indent <> "  "

    members =
      value
      |> Enum.sort()
      |> Enum.map(fn {key, item} -> inner <> encode(key) <> ": " <> pretty(item, inner) end)

    "{\n" <> Enum.join(members, ",\n") <> "\n" <> indent <> "}"
  end

  defp pretty(value, indent) when is_list(value) and value != [] do
    inner = indent <> "  "
    "[\n" <> Enum.map_join(value, ",\n", &(inner <> pretty(&1, inner))) <> "\n" <> indent <> "]"
  end

  defp pretty(value, _indent), do: encode(value)

  defp encode(value), do: value |> Projections.JSON.encode!() |> IO.iodata_to_binary()
end

defmodule Projections.Testing.GoldenError do
  @moduledoc "A value that differs from its golden file, or a golden file that is missing."
  defexception [:message]
end
