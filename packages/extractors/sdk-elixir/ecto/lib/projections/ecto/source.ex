defmodule Projections.Ecto.Source do
  @moduledoc """
  A source that may declare or configure schemas, parsed: its path, its statements and whether its
  schema modules are read (`schemas`: it is selected and declares one) rather than only the
  `__using__` macros it defines.
  """

  @enforce_keys [:path, :statements, :schemas]
  defstruct [:path, :statements, :schemas]

  @type t :: %__MODULE__{
          path: String.t(),
          statements: [Projections.Elixir.Expr.t()],
          schemas: boolean()
        }
end
