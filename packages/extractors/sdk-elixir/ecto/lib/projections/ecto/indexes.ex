defmodule Projections.Ecto.Indexes do
  @moduledoc false
  # What a migration's statements name: the index, unique index or constraint an index(...), unique_index(...) or
  # constraint(...) describes, a table(...)'s prefix and name, and a call's options.

  alias Projections.Ecto.{Arguments, Index, Migrations}
  alias Projections.Elixir.Expr

  @doc false
  def inner_name(nil), do: nil
  def inner_name(expr), do: Arguments.name_of(expr)

  # A call's options: its pairs, and those of a keyword list given positionally after its table and columns,
  # `index(:users, [:email], [unique: true])`.
  @doc false
  def pairs(args) do
    pairs = for {:pair, key, value} <- args, do: {key, value}

    listed =
      for expr <- args |> Arguments.positional() |> Enum.drop(2),
          {:pair, key, value} <- Expr.list(expr) || [],
          do: {key, value}

    pairs ++ listed
  end

  # Index columns: an atom, a string expression, or a list of them.
  defp columns(expr) do
    case Arguments.name_of(expr) do
      nil ->
        case Expr.list(expr) do
          nil ->
            nil

          items ->
            names =
              Enum.map(items, fn
                {:positional, item} -> Arguments.name_of(item)
                {:pair, _, _} -> nil
              end)

            if Enum.any?(names, &is_nil/1), do: nil, else: names
        end

      name ->
        [name]
    end
  end

  # The table a `table(:name, prefix: ...)` names: its prefix and name.
  @doc false
  def table_of(expr) do
    with {"table", args, _} <- Expr.local_call(expr),
         name when name != nil <- args |> Arguments.positional() |> List.first() |> inner_name() do
      prefix = args |> pairs() |> Arguments.option("prefix") |> Arguments.name_of()
      {prefix || "", name}
    else
      _ -> nil
    end
  end

  # An `index(...)`, `unique_index(...)` or `constraint(...)`, as the index it describes.
  @doc false
  def index(path, expr, line) do
    with {name, args, _} <- Expr.local_call(expr),
         positional = Arguments.positional(args),
         pairs = pairs(args),
         table when table != nil <- inner_name(List.first(positional)) do
      prefix = pairs |> Arguments.option("prefix") |> Arguments.name_of()

      described(name, positional, pairs, %{prefix: prefix, table: table, source: path, line: line})
    else
      _ -> nil
    end
  end

  defp described(name, positional, pairs, at) when name in ["index", "unique_index"] do
    with %Expr{} = given <- Enum.at(positional, 1),
         columns when columns != nil <- columns(given) do
      unique = name == "unique_index" or bool(Arguments.option(pairs, "unique")) == true

      index_name =
        pairs |> Arguments.option("name") |> Arguments.name_of() ||
          Migrations.default_index_name(at.table, columns)

      options =
        for {key, value} <- pairs,
            key in ["where", "using", "include", "nulls_distinct", "comment"],
            do: {key, written(value)}

      struct!(
        Index,
        Map.merge(at, %{
          kind: if(unique, do: "unique", else: "index"),
          name: index_name,
          columns: columns,
          options: options
        })
      )
    else
      _ -> nil
    end
  end

  defp described("constraint", positional, pairs, at) do
    with constraint when constraint != nil <- inner_name(Enum.at(positional, 1)),
         {kind, expression} <- constraint_kind(pairs) do
      struct!(
        Index,
        Map.merge(at, %{
          kind: kind,
          name: constraint,
          columns: [],
          options: [{"expression", written(expression)}]
        })
      )
    else
      _ -> nil
    end
  end

  defp described(_name, _positional, _pairs, _at), do: nil

  defp constraint_kind(pairs) do
    case {Arguments.option(pairs, "check"), Arguments.option(pairs, "exclude")} do
      {%Expr{} = check, _} -> {"check", check}
      {nil, %Expr{} = exclude} -> {"exclusion", exclude}
      _ -> nil
    end
  end

  # A value as its option shows it: a string's contents, else its source on one line.
  defp written(expr), do: Expr.string(expr) || Expr.compact(expr)

  defp bool(nil), do: nil
  defp bool(expr), do: Expr.bool(expr)
end
