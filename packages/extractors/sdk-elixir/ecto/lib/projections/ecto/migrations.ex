defmodule Projections.Ecto.Migrations do
  @moduledoc """
  Indexes, unique indexes and check constraints from Ecto migrations
  (`priv/<repo>/migrations/*.exs`), applied in order (`apply/3`): `create` and
  `create_if_not_exists` add them, `drop` and `drop_if_exists` remove them, and dropping or
  renaming a table takes its indexes along. Only each migration's `change` or `up` is read; columns
  come from the schemas.

  `indexes` holds what the migrations leave, by `{prefix, table, name}` (a missing prefix `""`), and
  `skipped` the statements that may change indexes but aren't read (`execute`), each
  `{file, line, reason}`.
  """

  alias Projections.Elixir.Characters
  alias Projections.Ecto.{Arguments, Index, Indexes}
  alias Projections.Elixir.{Block, Expr}

  defstruct indexes: %{}, skipped: []

  @type key :: {String.t(), String.t(), String.t()}
  @type t :: %__MODULE__{
          indexes: %{key() => Index.t()},
          skipped: [{String.t(), non_neg_integer(), String.t()}]
        }

  @doc "The indexes, in order of their keys: prefix, table, then name."
  @spec indexes(t()) :: [Index.t()]
  def indexes(%__MODULE__{indexes: indexes}),
    do: indexes |> Enum.sort_by(&elem(&1, 0)) |> Enum.map(&elem(&1, 1))

  @doc "`migrations` with one migration file's `change` or `up` applied: the statements of the file at `path`."
  @spec apply(t(), String.t(), [Expr.t()]) :: t()
  def apply(%__MODULE__{} = migrations, path, statements) do
    for statement <- statements,
        {"defmodule", _args, %Block{body: body}} <- [Expr.local_call(statement)],
        item <- body,
        {"def", [{:positional, head} | _], %Block{body: statements}} <- [Expr.local_call(item)],
        match?({name, _, _} when name in ["change", "up"], Expr.call(head)),
        statement <- statements,
        reduce: migrations do
      migrations -> statement(migrations, path, statement)
    end
  end

  @doc """
  Ecto's default index name: the table and columns joined with `_`, then `index`, each part's
  non-word characters replaced with `_` and its trailing `_` removed.
  """
  @spec default_index_name(String.t(), [String.t()]) :: String.t()
  def default_index_name(table, columns) do
    [table | columns]
    |> Kernel.++(["index"])
    |> Enum.map_join("_", fn part ->
      part
      |> String.to_charlist()
      |> Enum.map(&if(Characters.alphanumeric?(&1) or &1 == ?_, do: &1, else: ?_))
      |> List.to_string()
      |> String.trim_trailing("_")
    end)
  end

  defp statement(migrations, path, statement) do
    case Expr.local_call(statement) do
      nil -> migrations
      {name, args, block} -> statement(migrations, path, statement, name, args, block)
    end
  end

  defp statement(migrations, path, statement, name, [{:positional, target} | _], _block)
       when name in ["create", "create_if_not_exists"] do
    case Indexes.index(path, target, statement.line) do
      nil ->
        migrations

      index ->
        key = key(index)

        if name == "create" or not Map.has_key?(migrations.indexes, key),
          do: %{migrations | indexes: Map.put(migrations.indexes, key, index)},
          else: migrations
    end
  end

  defp statement(migrations, path, statement, name, [{:positional, target} | _], _block)
       when name in ["drop", "drop_if_exists"] do
    indexes = migrations.indexes

    indexes =
      case {Indexes.index(path, target, statement.line), Expr.local_call(target),
            Indexes.table_of(target)} do
        # A constraint is dropped by its name alone: `drop constraint(:products, :price_positive)`.
        {%Index{} = index, _, _} ->
          Map.delete(indexes, key(index))

        {nil, {"constraint", inner, _}, _} ->
          positional = Arguments.positional(inner)

          with table when table != nil <- Indexes.inner_name(Enum.at(positional, 0)),
               constraint when constraint != nil <- Indexes.inner_name(Enum.at(positional, 1)) do
            prefix = inner |> Indexes.pairs() |> Arguments.option("prefix") |> Arguments.name_of()
            Map.delete(indexes, {prefix || "", table, constraint})
          else
            _ -> indexes
          end

        {nil, _, {prefix, table}} ->
          Map.reject(indexes, fn {{p, t, _}, _} -> p == prefix and t == table end)

        _ ->
          indexes
      end

    %{migrations | indexes: indexes}
  end

  defp statement(
         migrations,
         _path,
         _statement,
         "rename",
         [{:positional, from}, {:pair, "to", to}],
         _block
       ) do
    case {Indexes.table_of(from), Indexes.table_of(to)} do
      {{prefix, old}, {_, new}} ->
        moved =
          migrations.indexes
          |> Enum.sort_by(&elem(&1, 0))
          |> Enum.filter(fn {{p, t, _}, _} -> p == prefix and t == old end)

        indexes =
          Enum.reduce(moved, migrations.indexes, fn {key, index}, indexes ->
            index = %{index | table: new}
            indexes |> Map.delete(key) |> Map.put(key(index), index)
          end)

        %{migrations | indexes: indexes}

      _ ->
        migrations
    end
  end

  defp statement(migrations, path, statement, "execute", _args, _block),
    do: skip(migrations, path, statement, "SQL the migration executes isn't read")

  defp statement(migrations, path, statement, name, _args, %Block{body: body})
       when name in ["for", "if", "unless", "case", "cond", "with"] do
    if contains_index?(body),
      do:
        skip(
          migrations,
          path,
          statement,
          "indexes created conditionally or in a loop aren't read"
        ),
      else: migrations
  end

  defp statement(migrations, _path, _statement, _name, _args, _block), do: migrations

  defp skip(migrations, path, statement, reason),
    do: %{migrations | skipped: migrations.skipped ++ [{path, statement.line, reason}]}

  defp key(%Index{prefix: prefix, table: table, name: name}), do: {prefix || "", table, name}

  # Whether statements create or drop an index or constraint anywhere inside them.
  defp contains_index?(body),
    do:
      Enum.any?(
        body,
        &(String.contains?(&1.text, "index(") or String.contains?(&1.text, "constraint("))
      )
end
