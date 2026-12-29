defmodule Projections.Phoenix.Unresolved do
  @moduledoc """
  A declaration the reader can't expand without compiling the application: its source `text`, the
  `reason`, the conditions it is under and where it is (`source` and `line`).
  """

  @enforce_keys [:text, :reason, :conditions, :source, :line]
  defstruct [:text, :reason, :conditions, :source, :line]

  @type t :: %__MODULE__{
          text: String.t(),
          reason: String.t(),
          conditions: [String.t()],
          source: String.t(),
          line: pos_integer()
        }
end
