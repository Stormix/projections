defmodule Projections.Phoenix.RouterFile do
  @moduledoc "One router file, as the files stage reads it: its path and its source."

  @enforce_keys [:path, :source]
  defstruct [:path, :source]

  @type t :: %__MODULE__{path: String.t(), source: String.t()}
end
