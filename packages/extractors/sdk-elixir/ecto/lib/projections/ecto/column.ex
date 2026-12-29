defmodule Projections.Ecto.Column do
  @moduledoc """
  A column a schema declares: its `name` in the database (the field's `source:`, else its own
  name), the schema `field` when that isn't the column's name, its Ecto `type` as written
  (`:string`, `{:array, :string}`, `Ecto.Enum`, `embeds_one MyApp.Address`), whether it is in the
  primary key, its `default` and `Ecto.Enum` `values` as written, the `association` that defines
  it (`belongs_to :customer`), its other `options` as written, the `conditions` it is declared under
  (`if Mix.env() == :dev`, `within feature_flag`), and its line.
  """

  @enforce_keys [:name, :type, :line]
  defstruct name: nil,
            field: nil,
            type: nil,
            primary_key: false,
            default: nil,
            values: nil,
            association: nil,
            options: [],
            conditions: [],
            line: nil

  @type t :: %__MODULE__{
          name: String.t(),
          field: String.t() | nil,
          type: String.t(),
          primary_key: boolean(),
          default: String.t() | nil,
          values: String.t() | nil,
          association: String.t() | nil,
          options: [{String.t(), String.t()}],
          conditions: [String.t()],
          line: pos_integer()
        }
end
