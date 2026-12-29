defmodule Projections.Ecto.Drawing do
  @moduledoc """
  The `database/v0` items of read schemas and migrations, in the shapes `rails-schema` uses: a
  `table` per schema (an embedded schema's card is a table too, marked `embedded`), a `column` per
  column, and `constraint`s for primary keys, foreign keys, indexes and checks, joined by
  `contains`, `constrains`, `references`, `foreign-key` and `many-to-many` relationships.
  """

  alias Projections.Ecto.{Emitter, Links, Migrations, Schema}

  @doc """
  The entities and relationships of `schemas` and the indexes `migrations` leave on their tables,
  in the order they're drawn, with the indexes on tables no schema maps, each `{file, line, why}`.
  """
  @spec extraction([Schema.t()], Migrations.t()) ::
          {[map()], [map()], [{String.t(), pos_integer(), String.t()}]}
  def extraction(schemas, migrations) do
    cards = cards(schemas)

    tables =
      Enum.zip_with(schemas, cards, fn schema, {id, _label} -> %{id: id, schema: schema} end)

    # A module two schemas share is the later one's.
    by_module = Map.new(tables, &{&1.schema.module, &1})

    emitter =
      tables
      |> Enum.zip(cards)
      |> Enum.reduce(Emitter.new(), fn {table, {_id, label}}, emitter ->
        table(emitter, table, label)
      end)

    # belongs_to declares the foreign key on its own table; has_one and has_many name one on the related table, which is
    # added when that table has the column and no foreign key of its own on it.
    {emitter, keyed} =
      Enum.reduce(tables, {emitter, MapSet.new()}, &Links.belongs_to(&1, &2, by_module))

    {emitter, _keyed} = Enum.reduce(tables, {emitter, keyed}, &Links.related(&1, &2, by_module))

    # Migration indexes land on the first card of the table they name.
    first =
      Enum.reduce(tables, %{}, fn table, first ->
        case table.schema.table do
          nil -> first
          name -> Map.put_new(first, {table.schema.prefix || "", name}, table)
        end
      end)

    {emitter, unmatched} =
      migrations
      |> Migrations.indexes()
      |> Enum.reduce({emitter, []}, fn index, {emitter, unmatched} ->
        case Map.get(first, {index.prefix || "", index.table}) do
          nil ->
            why = "#{index.kind} #{index.name} is on #{index.table}, which no schema maps"
            {emitter, [{index.source, index.line, why} | unmatched]}

          table ->
            data = Enum.into(index.options, %{"databaseName" => index.name})
            origin = origin(index.source, index.line)

            {Emitter.constraint(
               emitter,
               table,
               {index.kind, [index.name], index.name, index.columns, data},
               origin
             ), unmatched}
        end
      end)

    {Enum.reverse(emitter.entities), Enum.reverse(emitter.relationships), Enum.reverse(unmatched)}
  end

  # Each schema's card ID and label: `table:<prefix>/<table>`, `embedded:<module>` for an embedded schema. When two
  # modules map one table, the later module's card is `table:<prefix>/<table>/<module>`, labeled with the module.
  defp cards(schemas) do
    seen =
      for %Schema{table: table, prefix: prefix} <- schemas, table != nil, reduce: %{} do
        seen -> Map.update(seen, {prefix || "", table}, 1, &(&1 + 1))
      end

    {cards, _claimed} =
      Enum.map_reduce(schemas, MapSet.new(), fn schema, claimed ->
        short = schema.module |> String.split(".") |> List.last()

        case schema.table do
          nil ->
            {{Emitter.item_id("embedded", [schema.module]), "#{short} (embedded)"}, claimed}

          table ->
            prefix = schema.prefix || ""

            if MapSet.member?(claimed, {prefix, table}) do
              {{Emitter.item_id("table", [prefix, table, schema.module]), "#{table} (#{short})"},
               claimed}
            else
              label =
                if Map.fetch!(seen, {prefix, table}) > 1, do: "#{table} (#{short})", else: table

              {{Emitter.item_id("table", [prefix, table]), label},
               MapSet.put(claimed, {prefix, table})}
            end
        end
      end)

    cards
  end

  defp table(emitter, %{id: id, schema: schema} = table, label) do
    data =
      %{"module" => schema.module, "database" => schema.prefix}
      # The prefix is the table's schema in PostgreSQL (its database in MySQL): its namespace.
      |> put_if(schema.prefix != nil, "namespace", schema.prefix)
      |> then(fn data ->
        if schema.table == nil,
          do: Map.put(data, "embedded", true),
          else: Map.put(data, "name", schema.table)
      end)
      |> put_if(schema.unread != [], "unread", Enum.map(schema.unread, &elem(&1, 1)))

    origin = origin(schema.source, schema.line)

    case Emitter.entity(emitter, "table", id, label, data, origin) do
      {nil, emitter} ->
        emitter

      {_id, emitter} ->
        emitter = Enum.reduce(schema.columns, emitter, &column(&2, table, &1))
        keys = for column <- schema.columns, column.primary_key, do: column.name

        if keys == [],
          do: emitter,
          else: Emitter.constraint(emitter, table, Emitter.primary_key(keys), origin)
    end
  end

  defp column(emitter, table, column) do
    data =
      %{
        "type" => column.type,
        "primaryKey" => column.primary_key,
        "hasDefault" => column.default != nil,
        "default" => column.default
      }
      |> put_if(column.primary_key, "nullable", false)
      |> put_if(column.field != nil, "field", column.field)
      |> put_if(column.values != nil, "values", column.values)
      |> put_if(column.association != nil, "association", column.association)
      |> put_if(column.conditions != [], "conditions", column.conditions)
      |> put_if(column.options != [], "options", Map.new(column.options))

    emitter
    |> Emitter.add_column(table, column.name, data, origin(table.schema.source, column.line))
    |> elem(1)
  end

  @doc false
  def has_column?(%{schema: schema}, name), do: Enum.any?(schema.columns, &(&1.name == name))

  @doc false
  def origin(source, line), do: {source, line}

  @doc false
  def put_if(map, true, key, value), do: Map.put(map, key, value)
  def put_if(map, false, _key, _value), do: map

  # The emitter: the items of the extraction, last first, and the IDs drawn. An item whose ID is already there is never
  # drawn twice: the first one stays.
end
