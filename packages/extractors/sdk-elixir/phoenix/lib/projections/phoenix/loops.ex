defmodule Projections.Phoenix.Loops do
  @moduledoc false
  # `for` loops over literal lists.

  alias Projections.Elixir.Expr

  @doc false
  # A `for` over a literal list with no filters (`for prefix <- ["/", "/repos/:repository"]`): its variable and the values
  # it takes, as strings (an atom's name for an atom); `nil` for any other.
  @spec literal_loop([Projections.Elixir.arg()]) :: {String.t(), [String.t()]} | nil
  def literal_loop([
        {:positional, %Expr{kind: {:binary, "<-", %Expr{kind: {:var, variable}}, right}}}
      ]) do
    values =
      case Expr.list(right) do
        nil ->
          Expr.atoms(right)

        items ->
          values =
            Enum.map(items, fn
              {:positional, expr} -> Expr.string(expr) || Expr.atom(expr)
              {:pair, _, _} -> nil
            end)

          if Enum.any?(values, &is_nil/1), do: nil, else: values
      end

    if values, do: {variable, values}
  end

  def literal_loop(_args), do: nil
end
