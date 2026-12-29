defmodule Projections.Ecto.Arguments do
  @moduledoc false
  # A call's arguments as the readers take them apart: positional ones, keyword options, and names given as atoms or
  # strings.

  alias Projections.Elixir.Expr

  @doc false
  # The positional arguments of a call.
  @spec positional([Projections.Elixir.arg()]) :: [Expr.t()]
  def positional(args), do: for({:positional, expr} <- args, do: expr)

  @doc false
  # The keyword options of a call: its trailing pairs, or a list literal given positionally at `at`.
  @spec options([Projections.Elixir.arg()], non_neg_integer() | nil) :: [{String.t(), Expr.t()}]
  def options(args, at) do
    pairs = for {:pair, key, value} <- args, do: {key, value}

    listed =
      case at && args |> positional() |> Enum.at(at) do
        %Expr{} = expr -> for {:pair, key, value} <- Expr.list(expr) || [], do: {key, value}
        _ -> []
      end

    pairs ++ listed
  end

  @doc false
  # The first option `key`.
  @spec option([{String.t(), Expr.t()}], String.t()) :: Expr.t() | nil
  def option(pairs, key), do: Enum.find_value(pairs, fn {k, value} -> if k == key, do: value end)

  @doc false
  # A name given as an atom or a string.
  @spec name_of(Expr.t() | nil) :: String.t() | nil
  def name_of(nil), do: nil
  def name_of(expr), do: Expr.atom(expr) || Expr.string(expr)

  @doc false
  def atom(nil), do: nil
  def atom(expr), do: Expr.atom(expr)

  @doc false
  def rest(pairs, skip) do
    for {key, value} <- pairs, key not in skip, do: {key, Expr.compact(value)}
  end

  @doc false
  def compact_or(nil, fallback), do: fallback
  def compact_or(expr, _fallback), do: Expr.compact(expr)
end
