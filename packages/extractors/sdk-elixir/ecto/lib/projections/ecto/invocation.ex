defmodule Projections.Ecto.Invocation do
  @moduledoc """
  One use of a macro in a schema block: the statement, the macro's name, its arguments and its `do`
  block.
  """

  @enforce_keys [:statement, :name, :args, :block]
  defstruct [:statement, :name, :args, :block]

  @type t :: %__MODULE__{
          statement: Projections.Elixir.Expr.t(),
          name: String.t(),
          args: [Projections.Elixir.arg()],
          block: Projections.Elixir.Block.t() | nil
        }
end
