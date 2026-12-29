defmodule Projections.Ecto.Schema do
  @moduledoc """
  One `schema` or `embedded_schema`: its module, its table (`nil` for an embedded schema), its
  prefix, its columns and associations in the order declared, the statements in its block that
  aren't Ecto's (`unread`, each `{line, text}`), and the file and line it is declared at.
  """

  alias Projections.Elixir.Expr

  @enforce_keys [:module, :source, :line]
  defstruct module: nil,
            table: nil,
            prefix: nil,
            columns: [],
            associations: [],
            unread: [],
            source: nil,
            line: nil

  @type t :: %__MODULE__{
          module: String.t(),
          table: String.t() | nil,
          prefix: String.t() | nil,
          columns: [Projections.Ecto.Column.t()],
          associations: [Projections.Ecto.Association.t()],
          unread: [{pos_integer(), String.t()}],
          source: String.t(),
          line: pos_integer()
        }

  @doc "`schema` with `statement` listed among its `unread` statements, compacted: it isn't Ecto's."
  @spec unread(t(), Expr.t()) :: t()
  def unread(%__MODULE__{} = schema, %Expr{} = statement),
    do: %{schema | unread: schema.unread ++ [{statement.line, Expr.compact(statement)}]}

  @doc "`schema` with `column` after its columns."
  @spec add_column(t(), Projections.Ecto.Column.t()) :: t()
  def add_column(%__MODULE__{} = schema, column),
    do: %{schema | columns: schema.columns ++ [column]}

  @doc "`schema` with `association` after its associations."
  @spec add_association(t(), Projections.Ecto.Association.t()) :: t()
  def add_association(%__MODULE__{} = schema, association),
    do: %{schema | associations: schema.associations ++ [association]}
end
