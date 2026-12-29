defmodule Projections.Elixir.Block do
  @moduledoc """
  A `do`/`end` block: its statements, and its `else`, `rescue`, `catch` and `after` sections, each
  with its statements, in order.
  """

  @enforce_keys [:body, :sections]
  defstruct [:body, :sections]

  @type t :: %__MODULE__{
          body: [Projections.Elixir.Expr.t()],
          sections: [{String.t(), [Projections.Elixir.Expr.t()]}]
        }

  @doc "The statements of the section `name`, such as `else`, or `nil` without one."
  @spec section(t(), String.t()) :: [Projections.Elixir.Expr.t()] | nil
  def section(%__MODULE__{sections: sections}, name) do
    Enum.find_value(sections, fn {section, body} -> if section == name, do: body end)
  end
end
