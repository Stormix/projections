defmodule Projections.Ecto.Within do
  @moduledoc """
  What a schema block's statement is read in: the module attributes that configure its schema
  (`Projections.Ecto.Defaults`), the aliases in scope (short name to module) and the conditions it
  is under (`if Mix.env() == :dev`, `within feature :billing`).
  """

  @enforce_keys [:defaults, :aliases, :conditions]
  defstruct [:defaults, :aliases, :conditions]

  @type t :: %__MODULE__{
          defaults: Projections.Ecto.Defaults.t(),
          aliases: %{String.t() => String.t()},
          conditions: [String.t()]
        }
end
