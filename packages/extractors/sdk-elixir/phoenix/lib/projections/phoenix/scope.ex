defmodule Projections.Phoenix.Scope do
  @moduledoc """
  The state a scope gives the routes inside it, as the scopes around a statement build it:

    * `path`: its path's segments;
    * `alias`: the aliases its controllers are joined with;
    * `as`: its helper prefixes;
    * `pipes`: the pipelines and plug modules its routes go through, which a `pipe_through` adds to;
    * `hosts`, `options` and `conditions`: its hosts, its other options as written, and the
      conditions it is under;
    * `live_session`: the live session it is in;
    * `bindings`: the variables a `for` over literals binds, each `{variable, value}`, the value as
      a string.

  A macro that opens a scope of its own starts from the one it is in, as `scope` does.
  """

  defstruct path: [],
            alias: [],
            as: [],
            pipes: [],
            hosts: [],
            options: [],
            conditions: [],
            live_session: nil,
            bindings: []

  @type t :: %__MODULE__{
          path: [String.t()],
          alias: [String.t()],
          as: [String.t()],
          pipes: [String.t()],
          hosts: [String.t()],
          options: [String.t()],
          conditions: [String.t()],
          live_session: String.t() | nil,
          bindings: [{String.t(), String.t()}]
        }

  @doc """
  A string a route or scope gives: a literal, a variable a literal loop binds, or a string
  interpolating only such variables; `nil` when it is computed otherwise.
  """
  @spec text(t(), Projections.Elixir.Expr.t()) :: String.t() | nil
  def text(%__MODULE__{} = scope, expr) do
    case {Projections.Elixir.Expr.string(expr), expr.kind} do
      {text, _} when is_binary(text) -> text
      {nil, {:var, name}} -> bound(scope, name)
      {nil, {:string, value, true}} -> interpolated(scope, value, "")
      _ -> nil
    end
  end

  # The value the innermost loop binds `name` to.
  defp bound(scope, name) do
    Enum.find_value(Enum.reverse(scope.bindings), fn {variable, value} ->
      if variable == name, do: value
    end)
  end

  # `rest` with each `#{name}` replaced by its binding, after `out`; `nil` when one isn't bound.
  defp interpolated(scope, rest, out) do
    case :binary.match(rest, "\#{") do
      :nomatch ->
        out <> rest

      {start, 2} ->
        after_start = binary_part(rest, start, byte_size(rest) - start)

        with {close, 1} <- :binary.match(after_start, "}"),
             name = after_start |> binary_part(2, close - 2) |> Projections.Phoenix.Syntax.trim(),
             value when is_binary(value) <- bound(scope, name) do
          next = binary_part(after_start, close + 1, byte_size(after_start) - close - 1)
          interpolated(scope, next, out <> binary_part(rest, 0, start) <> value)
        else
          _ -> nil
        end
    end
  end
end
