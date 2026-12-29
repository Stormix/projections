defmodule Projections.Ecto.Association do
  @moduledoc """
  An association a schema declares: its `kind` (`:belongs_to`, `:has_one`, `:has_many`,
  `:many_to_many`, `:embeds_one` or `:embeds_many`), its `name`, the related schema module with
  aliases expanded (`nil` for `through:`), its `foreign_key` (on this table for `belongs_to`, on
  the related one for `has_one` and `has_many`), the column it `references` when `references:`
  names it, `many_to_many`'s `join_through` as written, its declaration on one line, and its line.
  """

  @enforce_keys [:kind, :name, :text, :line]
  defstruct [:kind, :name, :target, :foreign_key, :references, :join_through, :text, :line]

  @type kind :: :belongs_to | :has_one | :has_many | :many_to_many | :embeds_one | :embeds_many

  @type t :: %__MODULE__{
          kind: kind(),
          name: String.t(),
          target: String.t() | nil,
          foreign_key: String.t() | nil,
          references: String.t() | nil,
          join_through: String.t() | nil,
          text: String.t(),
          line: pos_integer()
        }

  @doc "The Ecto macro an association kind is declared with: `belongs_to`, `has_many`…"
  @spec macro_name(kind()) :: String.t()
  def macro_name(kind), do: Atom.to_string(kind)
end
