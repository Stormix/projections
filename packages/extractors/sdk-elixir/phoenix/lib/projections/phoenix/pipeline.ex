defmodule Projections.Phoenix.Pipeline do
  @moduledoc """
  A router's named pipeline: its `plugs`, in order, each as written after `plug` with any condition
  it is under, the `conditions` the pipeline is declared under, and where it is declared (`source`
  and `line`). Not a `Projections.Pipeline`, which composes stages.
  """

  @enforce_keys [:name, :plugs, :conditions, :source, :line]
  defstruct [:name, :plugs, :conditions, :source, :line]

  @type t :: %__MODULE__{
          name: String.t(),
          plugs: [String.t()],
          conditions: [String.t()],
          source: String.t(),
          line: pos_integer()
        }
end
