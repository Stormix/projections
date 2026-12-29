defmodule Projections.Ecto.Attributes do
  @moduledoc """
  Module attributes that configure schemas, `__using__` macros that set them, and `alias`
  directives: what a schema module's statements around its `schema` block say about it.
  """

  alias Projections.Elixir.Characters
  alias Projections.Ecto.{Arguments, Defaults}
  alias Projections.Elixir.{Block, Expr}

  @doc """
  A module's name with aliases expanded: `Order` to `Shop.Orders.Order`, `__MODULE__` to `module`
  itself.
  """
  @spec resolve(String.t(), String.t(), %{String.t() => String.t()}) :: String.t()
  def resolve(name, module, aliases) do
    {head, rest} =
      case String.split(name, ".", parts: 2) do
        [head, rest] -> {head, rest}
        [head] -> {head, nil}
      end

    expanded = if head == "__MODULE__", do: module, else: Map.get(aliases, head, head)
    if rest, do: expanded <> "." <> rest, else: expanded
  end

  @doc "`aliases` with those an `alias` directive's arguments add: `alias A.B`, `alias A.B, as: C`, `alias A.{B, C}`."
  @spec alias_directive([Projections.Elixir.arg()], %{String.t() => String.t()}, String.t()) ::
          %{String.t() => String.t()}
  def alias_directive([{:positional, target} | options], aliases, module) do
    case Expr.alias_name(target) do
      nil ->
        case String.split(target.text, ".{", parts: 2) do
          [prefix, names] -> grouped(prefix, names, aliases, module)
          [_] -> aliases
        end

      name ->
        full = resolve(name, module, aliases)

        short =
          case options |> Projections.Elixir.keyword("as") |> as_alias() do
            nil -> last_segment(full)
            short -> short
          end

        Map.put(aliases, short, full)
    end
  end

  def alias_directive(_args, aliases, _module), do: aliases

  defp as_alias(nil), do: nil
  defp as_alias(expr), do: Expr.alias_name(expr)

  # `alias Prefix.{A, B.C}`: each name in the braces, by its last segment.
  defp grouped(prefix, names, aliases, module) do
    prefix = resolve(String.trim(prefix), module, aliases)

    names
    |> trim_trailing_braces()
    |> String.split(",")
    |> Enum.map(&without_whitespace/1)
    |> Enum.reject(&(&1 == ""))
    |> Enum.reduce(aliases, fn name, aliases ->
      Map.put(aliases, last_segment(name), prefix <> "." <> name)
    end)
  end

  defp without_whitespace(text),
    do: for(<<c::utf8 <- text>>, not Characters.whitespace?(c), into: "", do: <<c::utf8>>)

  defp trim_trailing_braces(text) do
    if String.ends_with?(text, "}"),
      do: text |> binary_part(0, byte_size(text) - 1) |> trim_trailing_braces(),
      else: text
  end

  defp last_segment(name), do: name |> String.split(".") |> List.last()

  @doc """
  `Shop.Accounts.Customer` to `customer`, as `Ecto.Association.association_key` prefixes keys:
  `Shop.HTTPClient` to `http_client`.
  """
  @spec underscore(String.t()) :: String.t()
  def underscore(module) do
    chars = module |> last_segment() |> String.to_charlist() |> List.to_tuple()
    size = tuple_size(chars)

    0..(size - 1)//1
    |> Enum.map(fn index ->
      c = elem(chars, index)

      if Characters.uppercase?(c) do
        previous = if index > 0, do: elem(chars, index - 1)
        next = if index + 1 < size, do: elem(chars, index + 1)

        separated =
          (previous != nil and (Characters.lowercase?(previous) or previous in ?0..?9)) or
            (previous != nil and Characters.uppercase?(previous) and next != nil and
               Characters.lowercase?(next))

        [if(separated, do: "_", else: ""), Characters.downcase(c)]
      else
        <<c::utf8>>
      end
    end)
    |> IO.iodata_to_binary()
  end

  @doc "`defaults` with the attribute `@name value` set, when it configures schemas."
  @spec attribute(Defaults.t(), String.t(), Expr.t()) :: Defaults.t()
  def attribute(defaults, "primary_key", value) do
    case value.kind do
      {:bool, false} ->
        %{defaults | primary_key: :none}

      {:tuple, items} ->
        positional = Arguments.positional(items)
        name = positional |> Enum.at(0) |> Arguments.atom() || "id"

        type =
          case Enum.at(positional, 1) do
            nil -> ":id"
            expr -> Expr.compact(expr)
          end

        options =
          Enum.map(Arguments.options(items, 2), fn {key, expr} -> {key, Expr.compact(expr)} end)

        %{defaults | primary_key: {name, type, options}}

      _ ->
        defaults
    end
  end

  def attribute(defaults, "foreign_key_type", value),
    do: %{defaults | foreign_key_type: Expr.compact(value)}

  def attribute(defaults, "timestamps_opts", value) do
    case Expr.list(value) do
      nil ->
        defaults

      items ->
        timestamps =
          Enum.map(Arguments.options(items, nil), fn {key, expr} -> {key, Expr.compact(expr)} end)

        %{defaults | timestamps: timestamps}
    end
  end

  def attribute(defaults, "schema_prefix", value), do: %{defaults | prefix: Expr.string(value)}
  def attribute(defaults, _name, _value), do: defaults

  @doc """
  The configuring attributes each module's `__using__` macro sets in the modules that use it, by
  module, added to `found`: those of the modules `statements` define and the modules nested in
  them, under `parent`.
  """
  @spec using_defaults([Expr.t()], String.t() | nil, %{String.t() => Defaults.t()}) ::
          %{String.t() => Defaults.t()}
  def using_defaults(statements, parent \\ nil, found \\ %{}) do
    Enum.reduce(statements, found, fn statement, found ->
      with {"defmodule", [{:positional, name} | _], %Block{body: body}} <-
             Expr.local_call(statement),
           name when name != nil <- Expr.alias_name(name) do
        module = if parent, do: parent <> "." <> name, else: name

        found =
          Enum.reduce(body, found, fn item, found ->
            case Expr.local_call(item) do
              {"defmacro", [{:positional, head} | _], %Block{body: quoted}} ->
                if match?({"__using__", _, _}, head |> guarded() |> Expr.call()),
                  do: Map.put(found, module, quoted_attributes(quoted, %Defaults{})),
                  else: found

              _ ->
                found
            end
          end)

        using_defaults(body, module, found)
      else
        _ -> found
      end
    end)
  end

  # `defaults` with the attributes set inside `quote do ... end` blocks, at any depth, its aliases and the modules it uses.
  defp quoted_attributes(body, defaults) do
    Enum.reduce(body, defaults, fn statement, defaults ->
      case statement.kind do
        {:attribute, name, value} when value != nil ->
          attribute(defaults, name, value)

        _ ->
          case Expr.local_call(statement) do
            {"alias", args, nil} ->
              aliases = alias_directive(args, Map.new(defaults.aliases), "")
              %{defaults | aliases: Enum.sort(aliases)}

            {"use", [{:positional, used} | _], nil} ->
              case Expr.alias_name(used) do
                used when used not in [nil, "Ecto.Schema"] ->
                  %{defaults | uses: defaults.uses ++ [used]}

                _ ->
                  defaults
              end

            {_name, _args, %Block{body: inner}} ->
              quoted_attributes(inner, defaults)

            _ ->
              defaults
          end
      end
    end)
  end

  # A function head without its guard: `__using__(which)` for `__using__(which) when is_atom(which)`.
  defp guarded(%Expr{kind: {:binary, "when", left, _right}}), do: left
  defp guarded(head), do: head
end
