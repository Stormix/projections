defmodule Projections.TokenEstimate do
  @moduledoc """
  A token estimate (`Projections.Tokens.estimate/3`): how many tokens a language model counts in a
  text (`estimate`), the range a real count is expected to fall in (`low` to `high`), and the
  estimator version and family that made it.
  """
  defstruct [:estimate, :low, :high, :estimator, :family]

  @type t :: %__MODULE__{
          estimate: non_neg_integer(),
          low: non_neg_integer(),
          high: non_neg_integer(),
          estimator: String.t(),
          family: String.t()
        }

  @doc "The estimate as JSON: `{estimate, low, high, estimator, family}`."
  @spec to_json(t()) :: map()
  def to_json(%__MODULE__{} = estimate),
    do:
      estimate
      |> Map.from_struct()
      |> Map.new(fn {key, value} -> {Atom.to_string(key), value} end)
end

defmodule Projections.Tokens do
  @moduledoc """
  Token estimates: a port of the reference estimator (packages/tokens, Rust), which the shared
  `token-estimates.json` cases hold this port to. A version's weight table decides everything an
  estimate depends on, and a version never changes, so an estimate pinned to one is the same in
  every release.
  """

  # Costs are thousandths of a token, and ranges per mille of the estimate.
  @milli 1000
  # The tables every version has, in order; each script's table follows them, in the order of `scripts`.
  @fixed_tables ~w(spaces newlines lower capitalized upper common prefix digits punct breaks cjk emoji)
  @named_classes ~w(digit blank newline punct cjk emoji)

  @doc "The token estimator versions this SDK ships, oldest first."
  @spec estimators() :: [String.t()]
  def estimators, do: Enum.map(Projections.TokenWeights.tables(), &elem(&1, 0))

  @doc """
  Estimates how many tokens a language model counts in `text`, with estimator version `estimator`
  (and `family`, or the version's default). The version is never implicit, so an estimate is the
  same in every release; `Projections.Request.estimate_tokens/3` takes it from the definition's
  `tokens`. An unknown version or family raises `ArgumentError`.
  """
  @spec estimate(String.t(), String.t(), String.t() | nil) :: Projections.TokenEstimate.t()
  def estimate(text, estimator, family \\ nil) do
    table = table(estimator)
    name = family || table.default

    column =
      Map.get(table.families, name) ||
        raise ArgumentError,
              "unknown token family #{Projections.Words.quoted(name)} in estimator #{estimator}; expected one of " <>
                (table.families |> Map.keys() |> Enum.sort() |> Enum.join(", "))

    pieces = Projections.Tokens.Pieces.split(text, table)
    empty = text == ""
    estimate = rounded(pieces, column, empty)

    {low, high} =
      if column.range do
        scaled(estimate, column.range)
      else
        ends =
          Enum.map(
            column.spans,
            &scaled(rounded(pieces, table.families[&1], empty), table.families[&1].range)
          )

        {ends |> Enum.map(&elem(&1, 0)) |> Enum.min(),
         ends |> Enum.map(&elem(&1, 1)) |> Enum.max()}
      end

    %Projections.TokenEstimate{
      estimate: estimate,
      low: low,
      high: high,
      estimator: estimator,
      family: name
    }
  end

  @doc false
  # The pieces a version's pre-tokenizer splits `text` into, each `[text, [[table, length], …]]`: the shared cases'.
  def pieces(text, estimator) do
    table = table(estimator)
    names = List.to_tuple(@fixed_tables ++ table.scripts)

    for {piece, terms} <- Projections.Tokens.Pieces.split(text, table),
        do: [piece, for({t, n} <- terms, do: [elem(names, t), n])]
  end

  # A version's weight table, read the first time it is used. A character class is a fixed name, or the index of a
  # letter's script in the table's `scripts`.
  defp table(version) do
    key = {__MODULE__, version}

    case :persistent_term.get(key, nil) do
      nil ->
        table = parse(version)
        :persistent_term.put(key, table)
        table

      table ->
        table
    end
  end

  defp parse(version) do
    json =
      case List.keyfind(Projections.TokenWeights.tables(), version, 0) do
        {_, json} when is_binary(version) ->
          json

        _ ->
          raise ArgumentError,
                "unknown token estimator #{Projections.Words.quoted(version)}; expected one of #{Enum.join(estimators(), ", ")}"
      end

    weights = Projections.JSON.decode!(json)
    scripts = weights["scripts"]
    index = scripts |> Enum.with_index() |> Map.new()
    names = @fixed_tables ++ scripts

    families =
      Map.new(weights["families"], fn {name, column} ->
        costs = Enum.map(names, &cost_table(column["tables"][&1]))
        {name, %{range: column["range"], spans: column["spans"], costs: List.to_tuple(costs)}}
      end)

    ranges =
      for [first, last, class] <- weights["classes"] do
        {String.to_integer(first, 16), String.to_integer(last, 16),
         if(class in @named_classes, do: class, else: Map.fetch!(index, class))}
      end

    %{
      scripts: scripts,
      other: Map.fetch!(index, "other"),
      ranges: List.to_tuple(ranges),
      common: weights["common"] |> String.split(" ", trim: true) |> MapSet.new(),
      default: weights["default"],
      families: families
    }
  end

  defp cost_table(%{"lengths" => lengths, "beyond" => beyond}),
    do: %{lengths: List.to_tuple(lengths), beyond: beyond}

  defp cost(_costs, 0), do: 0

  defp cost(%{lengths: lengths, beyond: beyond}, length) do
    count = tuple_size(lengths)

    if length <= count,
      do: elem(lengths, length - 1),
      else: elem(lengths, count - 1) + beyond * (length - count)
  end

  defp rounded(_pieces, _family, true), do: 0

  defp rounded(pieces, family, false) do
    milli =
      for {_text, terms} <- pieces,
          {t, n} <- terms,
          reduce: 0,
          do: (sum -> sum + cost(elem(family.costs, t), n))

    max(1, div(milli + div(@milli, 2), @milli))
  end

  defp scaled(estimate, bounds) do
    low = max(div(estimate * bounds["low"], @milli), min(estimate, 1))
    {low, ceil_div(estimate * bounds["high"], @milli)}
  end

  defp ceil_div(a, b), do: div(a + b - 1, b)
end
