defmodule Projections.Elixir.SyntaxError do
  @moduledoc """
  Where Elixir source doesn't parse, and why: what `Projections.Elixir.parse/2` fails with, its
  message `path:line: message`.
  """

  defexception [:path, :line, :message]

  @type t :: %__MODULE__{path: String.t(), line: pos_integer(), message: String.t()}

  @impl true
  def message(%__MODULE__{path: path, line: line, message: message}),
    do: "#{path}:#{line}: #{message}"
end
