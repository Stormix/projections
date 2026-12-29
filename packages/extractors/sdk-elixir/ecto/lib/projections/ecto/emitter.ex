defmodule Projections.Ecto.Emitter do
  @moduledoc false
  # The items of a database/v0 extraction, in the order they're drawn, and how they join: a constraint is contained by
  # its table and constrains each of its columns the table has, and a foreign key references its target table and links
  # each of its columns to the one it references, when both tables have them. An item whose ID is already there is never
  # drawn twice: the first one stays.

  alias Projections.Ecto.Drawing

  # The evidence kind of every item: the Elixir source it was read from.
  @evidence "ecto-schema"

  @doc false
  def new, do: %{entities: [], relationships: [], ids: MapSet.new()}

  @doc false
  # The ID of an item of `kind`: `<kind>:` and its percent-encoded `parts`, joined with `/`.
  @spec item_id(String.t(), [String.t()]) :: String.t()
  def item_id(kind, parts), do: kind <> ":" <> Enum.map_join(parts, "/", &percent/1)

  defp column_id(table, column), do: item_id("column", [table, column])

  # `value` percent-encoded: its bytes but ASCII letters, digits and `-_.!~*'()` as `%XX`.
  defp percent(value) do
    for <<byte <- value>>, into: "" do
      if byte in ?a..?z or byte in ?A..?Z or byte in ?0..?9 or byte in ~c"-_.!~*'()",
        do: <<byte>>,
        else: "%" <> String.pad_leading(Integer.to_string(byte, 16), 2, "0")
    end
  end

  # A JSON array of strings, compact, its members escaped as JSON writes them.
  defp stable(strings), do: "[" <> Enum.map_join(strings, ",", &json_string/1) <> "]"

  defp json_string(text) do
    escaped =
      for <<c::utf8 <- text>>, into: "" do
        case c do
          ?" ->
            "\\\""

          ?\\ ->
            "\\\\"

          ?\n ->
            "\\n"

          ?\r ->
            "\\r"

          ?\t ->
            "\\t"

          8 ->
            "\\b"

          12 ->
            "\\f"

          c when c < 0x20 ->
            "\\u" <> String.pad_leading(String.downcase(Integer.to_string(c, 16)), 4, "0")

          c ->
            <<c::utf8>>
        end
      end

    "\"" <> escaped <> "\""
  end

  defp evidence({source, line}),
    do: [%{"kind" => @evidence, "source" => source, "location" => %{"line" => line}}]

  @doc false
  def entity(emitter, kind, id, label, data, origin) do
    if MapSet.member?(emitter.ids, id) do
      {nil, emitter}
    else
      entity = %{
        "id" => id,
        "kind" => kind,
        "label" => label,
        "data" => data,
        "confidence" => "authoritative",
        "evidence" => evidence(origin)
      }

      {id, %{emitter | entities: [entity | emitter.entities], ids: MapSet.put(emitter.ids, id)}}
    end
  end

  defp relationship(emitter, kind, from, to, discriminator, data, origin) do
    id = item_id(kind, [from, to, discriminator])

    if MapSet.member?(emitter.ids, id) do
      emitter
    else
      relationship =
        %{
          "id" => id,
          "kind" => kind,
          "from" => from,
          "to" => to,
          "confidence" => "authoritative",
          "evidence" => evidence(origin)
        }
        |> Drawing.put_if(data != %{}, "data", data)

      %{
        emitter
        | relationships: [relationship | emitter.relationships],
          ids: MapSet.put(emitter.ids, id)
      }
    end
  end

  @doc false
  def add_column(emitter, table, name, data, origin) do
    case entity(
           emitter,
           "column",
           column_id(table.id, name),
           name,
           Map.put(data, "table", table.id),
           origin
         ) do
      {nil, emitter} -> {nil, emitter}
      {id, emitter} -> {id, relationship(emitter, "contains", table.id, id, "", %{}, origin)}
    end
  end

  # The primary key on `columns`, in order: `primary-key (<columns>)`, told apart by its columns.
  @doc false
  def primary_key(columns),
    do:
      {"primary-key", [stable(columns)], "primary-key (#{Enum.join(columns, ", ")})", columns,
       %{}}

  # A constraint `{kind, discriminator, label, columns, data}` on `table`, the table's `contains` link to it and its
  # `constrains` link to each of its columns the table has.
  @doc false
  def constraint(emitter, table, constraint, origin),
    do: emitter |> add_constraint(table, constraint, origin) |> elem(1)

  defp add_constraint(emitter, table, {kind, discriminator, label, columns, data}, origin) do
    data = Map.merge(%{"table" => table.id, "type" => kind, "columns" => columns}, data)
    id = item_id("constraint", [table.id, kind | discriminator])

    case entity(emitter, "constraint", id, label, data, origin) do
      {nil, emitter} ->
        {nil, emitter}

      {id, emitter} ->
        emitter = relationship(emitter, "contains", table.id, id, "", %{}, origin)

        emitter =
          for name <- columns, Drawing.has_column?(table, name), reduce: emitter do
            emitter ->
              relationship(emitter, "constrains", id, column_id(table.id, name), "", %{}, origin)
          end

        {id, emitter}
    end
  end

  # A foreign key from `table`'s columns to its target's references, paired by position, labeled
  # `foreign-key (<columns>)` and told apart by its columns and what it names as its target; with the target's
  # `references` link and a `foreign-key` link from each column to the one it references, where both tables have them.
  @doc false
  def add_foreign_key(emitter, table, {columns, references, target, named, data}, origin) do
    data = Map.merge(%{"target" => target && target.id, "references" => references}, data)
    discriminator = [stable(columns) <> "/" <> named]
    label = "foreign-key (#{Enum.join(columns, ", ")})"

    case add_constraint(
           emitter,
           table,
           {"foreign-key", discriminator, label, columns, data},
           origin
         ) do
      {id, emitter} when id != nil and target != nil ->
        emitter = relationship(emitter, "references", id, target.id, "", %{}, origin)

        Enum.zip(columns, references)
        |> Enum.filter(fn {column, reference} ->
          Drawing.has_column?(table, column) and Drawing.has_column?(target, reference)
        end)
        |> Enum.reduce(emitter, fn {column, reference}, emitter ->
          relationship(
            emitter,
            "foreign-key",
            column_id(table.id, column),
            column_id(target.id, reference),
            id,
            %{},
            origin
          )
        end)

      {_id, emitter} ->
        emitter
    end
  end

  # The `many-to-many` link between the tables `a` and `b` through `through`, from the one whose ID sorts first, so
  # either side declaring it adds the same link.
  @doc false
  def many_to_many(emitter, a, b, through, data, origin) do
    {from, to} = if a <= b, do: {a, b}, else: {b, a}
    relationship(emitter, "many-to-many", from, to, through, data, origin)
  end
end
