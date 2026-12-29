defmodule Projections.Phoenix.LiveSession do
  @moduledoc """
  A `live_session`: its name, its options as written, the conditions it is declared under and where
  it is declared (`source` and `line`).
  """

  @enforce_keys [:name, :options, :conditions, :source, :line]
  defstruct [:name, :options, :conditions, :source, :line]

  @type t :: %__MODULE__{
          name: String.t(),
          options: [String.t()],
          conditions: [String.t()],
          source: String.t(),
          line: pos_integer()
        }
end
