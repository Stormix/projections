defmodule Projections.Ecto.Macros do
  @moduledoc false
  # Ecto.Schema's macros, as the reader reads them: fields, timestamps, associations and embeds, and the columns they
  # declare.

  import Projections.Ecto.Arguments,
    only: [positional: 1, options: 2, option: 2, name_of: 1, rest: 2, compact_or: 2]

  alias Projections.Ecto.{Column, Invocation, Reader, Schema, Within}
  alias Projections.Elixir.Expr

  @doc false
  # `field :name, type, options`: a column.
  @spec field(Reader.t(), Schema.t(), Invocation.t(), Within.t()) :: {Reader.t(), Schema.t()}
  def field(reader, schema, %Invocation{statement: statement, args: args}, within) do
    positional = positional(args)

    case positional |> List.first() |> Reader.atom() do
      nil ->
        {reader, Schema.unread(schema, statement)}

      name ->
        type = compact_or(Enum.at(positional, 1), ":string")
        pairs = options(args, 2)

        if pairs |> option("virtual") |> Reader.bool() == true do
          {reader, schema}
        else
          source = pairs |> option("source") |> name_of()

          column = %Column{
            field: source && name,
            name: source || name,
            type: type,
            primary_key: pairs |> option("primary_key") |> Reader.bool() == true,
            default: compact_or(option(pairs, "default"), nil),
            values: compact_or(option(pairs, "values"), nil),
            options: rest(pairs, ["source", "primary_key", "default", "values"]),
            conditions: within.conditions,
            line: statement.line
          }

          {reader, Schema.add_column(schema, column)}
        end
    end
  end

  @doc false
  # `timestamps(options)`: the inserted and updated columns, as `@timestamps_opts` and its options
  # name and type them.
  @spec timestamps(Reader.t(), Schema.t(), Invocation.t(), Within.t()) :: {Reader.t(), Schema.t()}
  def timestamps(reader, schema, %Invocation{statement: statement, args: args}, within) do
    pairs =
      Enum.reduce(options(args, 0), within.defaults.timestamps, fn {key, value}, pairs ->
        Enum.reject(pairs, fn {k, _} -> k == key end) ++ [{key, Expr.compact(value)}]
      end)

    get = fn key -> Enum.find_value(pairs, fn {k, value} -> if k == key, do: value end) end
    type = get.("type") || ":naive_datetime"

    schema =
      Enum.reduce(["inserted_at", "updated_at"], schema, fn stamp, schema ->
        case get.(stamp) do
          "false" ->
            schema

          given ->
            name = if given, do: stamp_name(given), else: stamp
            source = if source = get.(stamp <> "_source"), do: stamp_name(source)

            Schema.add_column(schema, %Column{
              field: source && name,
              name: source || name,
              type: type,
              association: "timestamps",
              conditions: within.conditions,
              line: statement.line
            })
        end
      end)

    {reader, schema}
  end

  defp stamp_name(value), do: value |> String.trim_leading(":") |> String.trim("\"")
end
