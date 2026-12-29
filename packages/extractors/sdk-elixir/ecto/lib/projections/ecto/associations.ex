defmodule Projections.Ecto.Associations do
  @moduledoc false
  # Ecto.Schema's association and embed macros, as the reader reads them: the association, the column belongs_to
  # or an embed declares, and an inline embed's own schema.

  import Projections.Ecto.Arguments,
    only: [positional: 1, options: 2, option: 2, name_of: 1, compact_or: 2]

  import Projections.Ecto.Attributes, only: [resolve: 3]

  alias Projections.Ecto.{Association, Column, Defaults, Invocation, Reader, Schema, Within}
  alias Projections.Elixir.Expr

  # An inline embed's key, unless it says otherwise.
  @binary_id {"id", ":binary_id", [{"autogenerate", "true"}]}

  @doc false
  # `belongs_to`, `has_one`, `has_many`, `many_to_many`, `embeds_one` and `embeds_many`: an
  # association, with the column `belongs_to` or an embed declares. `macro_name` is the Ecto
  # macro's own name, so the macro means the same under any name a DSL defines it by.
  @spec association(Reader.t(), Schema.t(), Invocation.t(), Within.t(), String.t()) ::
          {Reader.t(), Schema.t()}
  def association(reader, schema, %Invocation{} = call, within, macro_name) do
    %Invocation{statement: statement, args: args, block: block} = call
    positional = positional(args)
    module = schema.module

    case positional |> List.first() |> Reader.atom() do
      nil ->
        {reader, Schema.unread(schema, statement)}

      name ->
        pairs = options(args, 2)
        written = Enum.at(positional, 1)
        named = written && Expr.alias_name(written)
        target = if named, do: resolve(named, module, within.aliases)
        kind = kind(macro_name)
        foreign_key = pairs |> option("foreign_key") |> name_of()

        association = %Association{
          kind: kind,
          name: name,
          target: target,
          foreign_key: foreign_key,
          references: pairs |> option("references") |> name_of(),
          join_through: join_through(option(pairs, "join_through"), module, within.aliases),
          text: statement.text |> Reader.first_line() |> Reader.trim_suffixes(" do"),
          line: statement.line
        }

        {reader, schema, association} =
          case kind do
            :belongs_to ->
              belongs_to(reader, schema, association, pairs, within, statement)

            embed when embed in [:embeds_one, :embeds_many] ->
              embed(
                reader,
                schema,
                association,
                {block, written, pairs, macro_name},
                within,
                statement
              )

            _ ->
              {reader, schema, association}
          end

        {reader, Schema.add_association(schema, association)}
    end
  end

  defp kind("belongs_to"), do: :belongs_to
  defp kind("has_one"), do: :has_one
  defp kind("has_many"), do: :has_many
  defp kind("many_to_many"), do: :many_to_many
  defp kind("embeds_one"), do: :embeds_one
  defp kind(_embeds_many), do: :embeds_many

  defp join_through(nil, _module, _aliases), do: nil

  defp join_through(expr, module, aliases) do
    case Expr.alias_name(expr) do
      nil -> Expr.compact(expr)
      named -> resolve(named, module, aliases)
    end
  end

  defp belongs_to(reader, schema, association, pairs, within, statement) do
    key = association.foreign_key || association.name <> "_id"
    association = %{association | foreign_key: key}

    if pairs |> option("define_field") |> Reader.bool() == false do
      {reader, schema, association}
    else
      source = pairs |> option("source") |> name_of()

      type =
        compact_or(option(pairs, "type"), nil) || within.defaults.foreign_key_type || ":id"

      column = %Column{
        field: source && key,
        name: source || key,
        type: type,
        primary_key: pairs |> option("primary_key") |> Reader.bool() == true,
        association: association.name,
        conditions: within.conditions,
        line: statement.line
      }

      {reader, Schema.add_column(schema, column), association}
    end
  end

  defp embed(reader, schema, association, {block, written, pairs, macro_name}, within, statement) do
    inline = written && Expr.alias_name(written)

    # An embed's own block defines its module, nested in this one.
    {reader, target} =
      if block != nil and inline != nil do
        nested = schema.module <> "." <> inline

        primary_key =
          if pairs |> option("primary_key") |> Reader.bool() == false, do: :none, else: @binary_id

        embedded = %Defaults{primary_key: primary_key}

        {Reader.schema(reader, nested, nil, block, embedded, within.aliases, statement.line),
         nested}
      else
        {reader, association.target}
      end

    association = %{association | target: target}
    source = pairs |> option("source") |> name_of()

    column = %Column{
      field: source && association.name,
      name: source || association.name,
      # The type as written (`embeds_one Address`); the module it resolves to is an option.
      type: "#{macro_name} #{if written, do: written.text, else: "?"}",
      association: association.name,
      options: if(target, do: [{"embeds", target}], else: []),
      conditions: within.conditions,
      line: statement.line
    }

    {reader, Schema.add_column(schema, column), association}
  end
end
