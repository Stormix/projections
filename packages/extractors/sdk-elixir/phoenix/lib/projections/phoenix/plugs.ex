defmodule Projections.Phoenix.Plugs do
  @moduledoc false
  # A pipeline's plugs, in order, with the conditions each is under.

  alias Projections.Elixir.{Block, Expr}
  alias Projections.Phoenix.Syntax

  @doc false
  # The plugs a pipeline's statements add, each with the conditions it is under.
  @spec collect([Expr.t()], [String.t()]) :: [String.t()]
  def collect(body, conditions), do: Enum.flat_map(body, &plugs(&1, conditions))

  defp plugs(statement, conditions) do
    case Expr.local_call(statement) do
      {"plug", [_ | _], nil} ->
        text = statement |> Expr.compact() |> strip_prefix("plug") |> Syntax.trim()

        text =
          if String.starts_with?(text, "(") and String.ends_with?(text, ")") and
               byte_size(text) >= 2,
             do: binary_part(text, 1, byte_size(text) - 2),
             else: text

        [suffix(text, conditions)]

      {name, [{:positional, test}], %Block{} = block} when name in ["if", "unless"] ->
        negated = if name == "if", do: "unless", else: "if"
        then = collect(block.body, conditions ++ ["#{name} #{Expr.compact(test)}"])

        case Block.section(block, "else") do
          nil ->
            then

          otherwise ->
            then ++ collect(otherwise, conditions ++ ["#{negated} #{Expr.compact(test)}"])
        end

      _ ->
        [suffix(Expr.compact(statement), conditions)]
    end
  end

  defp suffix(text, []), do: text
  defp suffix(text, conditions), do: "#{text} (#{Enum.join(conditions, ", ")})"

  defp strip_prefix(text, prefix) do
    if String.starts_with?(text, prefix),
      do: binary_part(text, byte_size(prefix), byte_size(text) - byte_size(prefix)),
      else: text
  end
end
