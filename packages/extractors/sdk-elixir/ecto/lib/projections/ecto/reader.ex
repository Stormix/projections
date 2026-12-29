defmodule Projections.Ecto.Reader do
  @moduledoc """
  Reads a file's schema modules with a schema DSL (`Projections.Ecto.Dsl`), as Ecto's `schema` and
  `embedded_schema` macros define them: the table, its primary key (`@primary_key`, or fields
  marked `primary_key: true`), each field's column with its type and options, `belongs_to`
  foreign-key columns (typed by `@foreign_key_type`), `timestamps` (with `@timestamps_opts`),
  embeds, and the associations that add no column. Nothing is compiled; attributes a `use`d
  module's `__using__` sets are read from its source.

  The reader is what a DSL macro works with: it keeps the file's path, the `__using__` attributes
  every module may use, the schemas read so far (an inline embed is one) and the DSL. A macro reads
  an invocation into the schema with `field/4`, `timestamps/4`, `association/5`, `expand/5` and
  `statement/4`, and lists one it doesn't understand with `Projections.Ecto.Schema.unread/2`.
  """

  alias Projections.Ecto.{Attributes, Column, Defaults, Dsl, Invocation, Schema, Within}
  alias Projections.Elixir.{Block, Expr}

  import Projections.Ecto.Arguments, only: [positional: 1]
  import Attributes, only: [resolve: 3]

  @enforce_keys [:path, :using, :dsl]
  defstruct path: nil, using: %{}, schemas: [], dsl: nil

  @type t :: %__MODULE__{
          path: String.t(),
          using: %{String.t() => Defaults.t()},
          schemas: [Schema.t()],
          dsl: Dsl.t()
        }

  # A schema's primary key unless `@primary_key` says otherwise.
  @id {"id", ":id", [{"autogenerate", "true"}]}
  # An embedded schema's.
  @binary_id {"id", ":binary_id", [{"autogenerate", "true"}]}

  @doc """
  The schemas the modules in `statements` (one file's, at `path`) define, their blocks read with
  `dsl` (Ecto's own by default), configured by the `__using__` attributes of `using`
  (`Projections.Ecto.Attributes.using_defaults/3`).
  """
  @spec schemas([Expr.t()], String.t(), %{String.t() => Defaults.t()}, Dsl.t()) :: [Schema.t()]
  def schemas(statements, path, using, dsl \\ Dsl.ecto()) do
    reader = %__MODULE__{path: path, using: using, dsl: dsl}

    statements
    |> Enum.reduce(reader, fn statement, reader ->
      with {"defmodule", [{:positional, name} | _], %Block{body: body}} <-
             Expr.local_call(statement),
           name when name != nil <- Expr.alias_name(name) do
        module(reader, name, body, %{})
      else
        _ -> reader
      end
    end)
    |> Map.fetch!(:schemas)
  end

  defp module(reader, module, body, inherited) do
    {reader, _defaults, _aliases} =
      Enum.reduce(body, {reader, %Defaults{}, inherited}, fn statement,
                                                             {reader, defaults, aliases} ->
        case statement.kind do
          {:attribute, name, value} when value != nil ->
            {reader, Attributes.attribute(defaults, name, value), aliases}

          _ ->
            module_statement(reader, module, statement, defaults, aliases)
        end
      end)

    reader
  end

  defp module_statement(reader, module, statement, defaults, aliases) do
    case Expr.local_call(statement) do
      {"alias", args, nil} ->
        {reader, defaults, Attributes.alias_directive(args, aliases, module)}

      {"use", [{:positional, used} | _], nil} ->
        case Expr.alias_name(used) do
          nil ->
            {reader, defaults, aliases}

          used ->
            {defaults, aliases, _seen} =
              apply_using(
                reader,
                resolve(used, module, aliases),
                {defaults, aliases, MapSet.new()}
              )

            {reader, defaults, aliases}
        end

      {"schema", args, %Block{} = block} ->
        case args |> positional() |> List.first() |> table_name() do
          nil ->
            {reader, defaults, aliases}

          table ->
            {schema(reader, module, table, block, defaults, aliases, statement.line), defaults,
             aliases}
        end

      {"embedded_schema", _args, %Block{} = block} ->
        # An embedded schema's key is a binary ID unless `@primary_key` says otherwise.
        embedded =
          if defaults.primary_key, do: defaults, else: %{defaults | primary_key: @binary_id}

        {schema(reader, module, nil, block, embedded, aliases, statement.line), defaults, aliases}

      {"defmodule", [{:positional, name} | _], %Block{body: body}} ->
        case Expr.alias_name(name) do
          nil ->
            {reader, defaults, aliases}

          name ->
            nested = module <> "." <> name
            # A nested module is aliased by its first segment where it is defined.
            head = name |> String.split(".") |> hd()
            aliases = Map.put(aliases, head, module <> "." <> head)
            {module(reader, nested, body, aliases), defaults, aliases}
        end

      _ ->
        {reader, defaults, aliases}
    end
  end

  defp table_name(nil), do: nil
  defp table_name(expr), do: Expr.string(expr)

  # What `use <module>` brings: the attributes its `__using__` sets, its aliases, and those of the modules it uses in turn.
  defp apply_using(reader, used, {defaults, aliases, seen} = state) do
    with %Defaults{} = set <- Map.get(reader.using, used),
         false <- MapSet.member?(seen, used) do
      defaults = %{
        defaults
        | primary_key: set.primary_key || defaults.primary_key,
          foreign_key_type: set.foreign_key_type || defaults.foreign_key_type,
          timestamps: if(set.timestamps == [], do: defaults.timestamps, else: set.timestamps),
          prefix: set.prefix || defaults.prefix
      }

      aliases = Enum.into(set.aliases, aliases)

      Enum.reduce(set.uses, {defaults, aliases, MapSet.put(seen, used)}, fn nested, state ->
        apply_using(reader, nested, state)
      end)
    else
      _ -> state
    end
  end

  # The reader with the schema `module` declares in `block` read and added after those read before it.
  @doc false
  def schema(reader, module, table, block, defaults, aliases, line) do
    schema = %Schema{
      module: module,
      table: table,
      prefix: defaults.prefix,
      source: reader.path,
      line: line
    }

    schema =
      case defaults.primary_key || @id do
        :none ->
          schema

        {name, type, options} ->
          source =
            Enum.find_value(options, fn {key, value} ->
              if key == "source", do: String.trim_leading(value, ":")
            end)

          Schema.add_column(schema, %Column{
            field: source && name,
            name: source || name,
            type: type,
            primary_key: true,
            options: Enum.reject(options, fn {key, _} -> key == "source" end),
            line: line
          })
      end

    within = %Within{defaults: defaults, aliases: aliases, conditions: []}

    {reader, schema} =
      Enum.reduce(block.body, {reader, schema}, fn statement, {reader, schema} ->
        statement(reader, schema, statement, within)
      end)

    %{reader | schemas: reader.schemas ++ [schema]}
  end

  @doc "`field :name, type, options`: a column."
  defdelegate field(reader, schema, call, within), to: Projections.Ecto.Macros

  @doc """
  `timestamps(options)`: the inserted and updated columns, as `@timestamps_opts` and its options
  name and type them.
  """
  defdelegate timestamps(reader, schema, call, within), to: Projections.Ecto.Macros

  @doc """
  `belongs_to`, `has_one`, `has_many`, `many_to_many`, `embeds_one` and `embeds_many`: an
  association, with the column `belongs_to` or an embed declares. `macro_name` is the Ecto
  macro's own name, so the macro means the same under any name a DSL defines it by.
  """
  defdelegate association(reader, schema, call, within, macro_name),
    to: Projections.Ecto.Associations

  @doc """
  Reads one statement of a schema block as the DSL's macro of its name does: one the DSL lacks is
  another library's macro or a condition (`unknown/4`).
  """
  @spec statement(t(), Schema.t(), Expr.t(), Within.t()) :: {t(), Schema.t()}
  def statement(reader, schema, %Expr{kind: {:attribute, _, _}}, _within), do: {reader, schema}

  def statement(reader, schema, statement, within) do
    case Expr.local_call(statement) do
      nil ->
        {reader, Schema.unread(schema, statement)}

      {name, args, block} ->
        invocation = %Invocation{statement: statement, name: name, args: args, block: block}

        case Dsl.get(reader.dsl, name) do
          nil -> unknown(reader, schema, invocation, within)
          read -> read.(reader, schema, invocation, within)
        end
    end
  end

  @doc """
  A condition's or another macro's block (`if`, a feature flag): its fields are read with it as
  their condition, since whether the schema has them depends on it. Without a block, the statement
  isn't Ecto's: it is listed in the table's `data.unread`.
  """
  @spec unknown(t(), Schema.t(), Invocation.t(), Within.t()) :: {t(), Schema.t()}
  def unknown(reader, schema, %Invocation{block: nil, statement: statement}, _within),
    do: {reader, Schema.unread(schema, statement)}

  def unknown(reader, schema, %Invocation{} = invocation, within) do
    %Invocation{statement: statement, name: name, args: args, block: block} = invocation

    head =
      case {name, args} do
        {condition, [{:positional, test}]} when condition in ["if", "unless"] ->
          "#{condition} #{Expr.compact(test)}"

        _ ->
          "within " <> strip_suffix(first_line(statement.text), " do")
      end

    {reader, schema} = statements(reader, schema, block.body, within, within.conditions ++ [head])

    Enum.reduce(block.sections, {reader, schema}, fn {section, body}, {reader, schema} ->
      condition =
        case {section, name, args} do
          {"else", "if", [{:positional, test}]} -> "unless #{Expr.compact(test)}"
          {"else", "unless", [{:positional, test}]} -> "if #{Expr.compact(test)}"
          _ -> "#{head} #{section}"
        end

      statements(reader, schema, body, within, within.conditions ++ [condition])
    end)
  end

  defp statements(reader, schema, body, within, conditions) do
    within = %{within | conditions: conditions}

    Enum.reduce(body, {reader, schema}, fn statement, {reader, schema} ->
      statement(reader, schema, statement, within)
    end)
  end

  @doc """
  Evaluates `elixir`, schema DSL that `statement` stands for, in the schema being read, as if it
  were written at `statement`'s line: every expression it holds, however many lines it spans,
  gives that line as its evidence. How a house macro says which fields and associations it
  declares. The reader and the schema after it, or the `Projections.Elixir.SyntaxError` of
  `elixir` that isn't valid.
  """
  @spec expand(t(), Schema.t(), Expr.t(), String.t(), Within.t()) ::
          {:ok, {t(), Schema.t()}} | {:error, Projections.Elixir.SyntaxError.t()}
  def expand(reader, schema, statement, elixir, within) do
    with {:ok, body} <- Projections.Elixir.parse(elixir, reader.path) do
      body = Enum.map(body, &at_line(&1, statement.line))

      {:ok,
       Enum.reduce(body, {reader, schema}, fn expr, {reader, schema} ->
         statement(reader, schema, expr, within)
       end)}
    end
  end

  @doc false
  def atom(nil), do: nil
  def atom(expr), do: Expr.atom(expr)

  @doc false
  def bool(nil), do: nil
  def bool(expr), do: Expr.bool(expr)

  # A statement's first line, trimmed: what declares it.
  @doc false
  def first_line(text) do
    text |> String.split("\n", parts: 2) |> hd() |> String.trim_trailing("\r") |> String.trim()
  end

  defp strip_suffix(text, suffix) do
    if String.ends_with?(text, suffix),
      do: binary_part(text, 0, byte_size(text) - byte_size(suffix)),
      else: text
  end

  @doc false
  def trim_suffixes(text, suffix) do
    stripped = strip_suffix(text, suffix)
    if stripped == text, do: text, else: trim_suffixes(stripped, suffix)
  end

  # `expr`, and everything in it, placed at `line`.
  defp at_line(%Expr{} = expr, line) do
    kind =
      case expr.kind do
        {:attribute, name, value} when value != nil -> {:attribute, name, at_line(value, line)}
        {:list, items} -> {:list, args_at(items, line)}
        {:tuple, items} -> {:tuple, args_at(items, line)}
        {:map, struct, entries} -> {:map, struct && at_line(struct, line), args_at(entries, line)}
        {:call, call} -> {:call, call_at(call, line)}
        {:binary, op, left, right} -> {:binary, op, at_line(left, line), at_line(right, line)}
        {:unary, op, operand} -> {:unary, op, at_line(operand, line)}
        {:fn, clauses} -> {:fn, Enum.map(clauses, &at_line(&1, line))}
        other -> other
      end

    %{expr | kind: kind, line: line}
  end

  defp call_at(call, line) do
    block =
      case call.block do
        nil ->
          nil

        %Block{body: body, sections: sections} ->
          %Block{
            body: Enum.map(body, &at_line(&1, line)),
            sections:
              for(
                {name, statements} <- sections,
                do: {name, Enum.map(statements, &at_line(&1, line))}
              )
          }
      end

    %{
      call
      | receiver: call.receiver && at_line(call.receiver, line),
        args: args_at(call.args, line),
        block: block
    }
  end

  defp args_at(args, line) do
    Enum.map(args, fn
      {:positional, value} -> {:positional, at_line(value, line)}
      {:pair, key, value} -> {:pair, key, at_line(value, line)}
    end)
  end
end
