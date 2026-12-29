defmodule Projections.Ecto.Links do
  @moduledoc false
  # How a schema's associations are drawn: belongs_to foreign keys, has and embeds links, and many_to_many join
  # tables.

  alias Projections.Ecto.{Attributes, Drawing, Emitter}

  @doc false
  def belongs_to(table, {emitter, keyed}, by_module) do
    for association <- table.schema.associations,
        association.kind == :belongs_to,
        association.target != nil and association.foreign_key != nil,
        reduce: {emitter, keyed} do
      {emitter, keyed} ->
        to = Map.get(by_module, association.target)
        reference = association.references || if(to, do: key(to), else: "id")
        name = "belongs_to :#{association.name}"
        column = association.foreign_key

        emitter =
          foreign_key(
            emitter,
            table,
            column,
            to,
            association.target,
            reference,
            name,
            association.line
          )

        {emitter, MapSet.put(keyed, {table.id, column_of(table, column)})}
    end
  end

  @doc false
  def related(table, {emitter, keyed}, by_module) do
    Enum.reduce(table.schema.associations, {emitter, keyed}, fn association, {emitter, keyed} ->
      case association.target && Map.get(by_module, association.target) do
        nil -> {emitter, keyed}
        target -> association(emitter, keyed, table, target, association)
      end
    end)
  end

  defp association(emitter, keyed, table, target, %{kind: kind} = association)
       when kind in [:has_one, :has_many] do
    column = association.foreign_key || Attributes.underscore(table.schema.module) <> "_id"
    keyed_column = {target.id, column_of(target, column)}

    if Drawing.has_column?(target, column_of(target, column)) and
         not MapSet.member?(keyed, keyed_column) do
      reference = association.references || key(table)
      name = "#{table.schema.module}.#{kind} :#{association.name}"

      emitter =
        foreign_key(
          emitter,
          target,
          column,
          table,
          table.schema.module,
          reference,
          name,
          association.line
        )

      {emitter, MapSet.put(keyed, keyed_column)}
    else
      {emitter, keyed}
    end
  end

  defp association(emitter, keyed, table, target, %{kind: :many_to_many} = association) do
    through = association.join_through || ""
    data = %{"association" => association.name, "joinThrough" => through}
    origin = Drawing.origin(table.schema.source, association.line)
    {Emitter.many_to_many(emitter, table.id, target.id, through, data, origin), keyed}
  end

  # An embed is its column, whose type names the embedded schema: it is stored in the table, not linked.
  defp association(emitter, keyed, _table, _target, _association), do: {emitter, keyed}

  # A foreign key from `from`'s `column` to `to`'s `reference`, for the association named `association`.
  defp foreign_key(emitter, from, column, to, target, reference, association, line) do
    # Associations name fields; constraints name the columns they're stored in.
    columns = [column_of(from, column)]
    references = [if(to, do: column_of(to, reference), else: reference)]
    named = if to, do: to.id, else: target
    data = %{"targetModule" => target, "association" => association}
    key = {columns, references, to, named, data}
    Emitter.add_foreign_key(emitter, from, key, Drawing.origin(from.schema.source, line))
  end

  # The column a field is stored in: its `source:`, else its own name.
  defp column_of(%{schema: schema}, field) do
    found =
      Enum.find(schema.columns, &(&1.field == field)) ||
        Enum.find(schema.columns, &(&1.field == nil and &1.name == field))

    if found, do: found.name, else: field
  end

  # The column a foreign key to this table references by default: its primary key's first column, else `id`.
  defp key(%{schema: schema}) do
    case Enum.find(schema.columns, & &1.primary_key) do
      nil -> "id"
      column -> column.name
    end
  end
end
