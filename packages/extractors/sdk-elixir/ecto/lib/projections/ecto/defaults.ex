defmodule Projections.Ecto.Defaults do
  @moduledoc """
  The module attributes that configure the schemas after them: `@primary_key`,
  `@foreign_key_type`, `@timestamps_opts` and `@schema_prefix`, and, for a `__using__` macro, the
  aliases its quoted code adds (short name to module) and the modules it uses in turn.

  A primary key is `:none` (`@primary_key false`) or `{name, type, options}`, its type and options
  as written.
  """

  defstruct primary_key: nil,
            foreign_key_type: nil,
            timestamps: [],
            prefix: nil,
            aliases: [],
            uses: []

  @type primary_key :: :none | {String.t(), String.t(), [{String.t(), String.t()}]}

  @type t :: %__MODULE__{
          primary_key: primary_key() | nil,
          foreign_key_type: String.t() | nil,
          timestamps: [{String.t(), String.t()}],
          prefix: String.t() | nil,
          aliases: [{String.t(), String.t()}],
          uses: [String.t()]
        }
end
