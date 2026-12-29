defmodule Projections.ExactNumbers.Held do
  @moduledoc """
  A double's exact text that no float holds (`1e+400`, or more digits than a double has), as
  `Projections.Generations` reads it back from a replayed exact number. `Projections.Request.write/3`
  writes it as the exact number it was, and `Projections.JSON.encode!/1` as that number's text.
  """

  @enforce_keys [:text]
  defstruct [:text]

  @type t :: %__MODULE__{text: String.t()}
end
