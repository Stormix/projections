defmodule Projections.Ecto.Index do
  @moduledoc """
  An index, unique index or constraint a migration leaves: its prefix and table, its `kind`
  (`index`, `unique`, `check` or `exclusion`), its name, its columns, its other options as written
  (`where`, `using`, `include`, and a check's `expression`), and the file and line it is created at.
  """

  @enforce_keys [:table, :kind, :name, :source, :line]
  defstruct [:prefix, :table, :kind, :name, :source, :line, columns: [], options: []]

  @type t :: %__MODULE__{
          prefix: String.t() | nil,
          table: String.t(),
          kind: String.t(),
          name: String.t(),
          columns: [String.t()],
          options: [{String.t(), String.t()}],
          source: String.t(),
          line: pos_integer()
        }
end
