defmodule Projections.Elixir.Call do
  @moduledoc """
  A call: the module or value it's called on (`Mix` in `Mix.env()`), or `nil` for a local call, its
  name, its arguments, and its `do`/`end` block, or the `do:` keyword's value as a one-statement
  block.
  """

  @enforce_keys [:receiver, :name, :args, :block]
  defstruct [:receiver, :name, :args, :block]

  @type t :: %__MODULE__{
          receiver: Projections.Elixir.Expr.t() | nil,
          name: String.t(),
          args: [Projections.Elixir.arg()],
          block: Projections.Elixir.Block.t() | nil
        }
end
