defmodule Projections.Domains do
  @moduledoc """
  The domain schemas' kinds as typed records: each module under it (`Projections.Domains.Database`,
  `Projections.Domains.Api`) holds what each kind's `data` holds as a record, and a constructor per
  kind that makes the item with it:

      Projections.Domains.Database.column(
        "column:users.id",
        "id",
        %Projections.Domains.Database.ColumnData{type: "int", primary_key: true}
      )

  Those modules are generated from the published schemas; this one makes the items they return.
  """

  alias Projections.Schema.{Entity, Relationship}

  @doc """
  An entity of `kind`, its `data` the record `data` holds.
  """
  @spec entity(String.t(), String.t(), String.t(), struct()) :: Entity.t()
  def entity(kind, id, label, %module{} = data),
    do: %Entity{id: id, kind: kind, label: label, data: module.to_json(data)}

  @doc """
  A relationship of `kind` from `from` to `to`, its `data` the record `data` holds.
  """
  @spec relationship(String.t(), String.t(), String.t(), String.t(), struct()) :: Relationship.t()
  def relationship(kind, id, from, to, %module{} = data),
    do: %Relationship{id: id, kind: kind, from: from, to: to, data: module.to_json(data)}
end
