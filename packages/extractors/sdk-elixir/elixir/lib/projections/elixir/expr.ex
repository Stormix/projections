defmodule Projections.Elixir.Expr do
  @moduledoc """
  An expression of Elixir source, as `Projections.Elixir.parse/2` reads it: its `kind`, the line it
  starts on and its source `text`, as written, so a reader can quote what it can't evaluate.

  Its `kind` is one of:

    * `nil`, `{:bool, value}`
    * `{:atom, name}`: `:name`, `:"quoted name"`, or a keyword key's atom
    * `{:string, value, interpolated}`: a string; an interpolated one (`"/\#{name}"`) keeps its text
      undecoded
    * `{:charlist, value}`: `'text'`
    * `{:number, text}`: a number as written, without `_` separators
    * `{:sigil, letter, content, modifiers}`: `~w(a b)a`
    * `{:alias, name}`: a module name, `MyAppWeb.PageController` or `__MODULE__` (an alias whose
      head is `__MODULE__` keeps it)
    * `{:var, name}`: a variable, or a call without arguments or parentheses (`timestamps`)
    * `{:attribute, name, value}`: `@name`, its value `nil`, or `@name value`
    * `{:list, items}` and `{:tuple, items}`, their items `t:Projections.Elixir.arg/0`
    * `{:map, struct, entries}`: `%{...}` (`struct` `nil`) or `%Struct{...}`, its entries `key: value`
      pairs or `key => value` operators
    * `{:call, call}`: a `Projections.Elixir.Call`
    * `{:binary, op, left, right}`: `a |> b`, `a == b`, `default \\\\ nil`, `x -> y`
    * `{:unary, op, operand}`: `-1`, `not x`, `&fun/1`, `^pinned`
    * `{:fn, clauses}`: `fn ... end`, its clauses as statements
    * `:other`: anything else (`<<...>>`, a parenthesized block), kept as text
  """

  alias Projections.Elixir.{Block, Call}

  @enforce_keys [:kind, :line, :text]
  defstruct [:kind, :line, :text]

  @typedoc "What an expression is."
  @type kind ::
          nil
          | {:bool, boolean()}
          | {:atom, String.t()}
          | {:string, String.t(), boolean()}
          | {:charlist, String.t()}
          | {:number, String.t()}
          | {:sigil, String.t(), String.t(), String.t()}
          | {:alias, String.t()}
          | {:var, String.t()}
          | {:attribute, String.t(), t() | nil}
          | {:list, [Projections.Elixir.arg()]}
          | {:tuple, [Projections.Elixir.arg()]}
          | {:map, t() | nil, [Projections.Elixir.arg()]}
          | {:call, Call.t()}
          | {:binary, String.t(), t(), t()}
          | {:unary, String.t(), t()}
          | {:fn, [t()]}
          | :other

  @type t :: %__MODULE__{kind: kind(), line: pos_integer(), text: String.t()}

  @doc """
  The name, arguments and block of a call, local or remote; a bare name (`timestamps`) is a call
  without them. `nil` for anything else.
  """
  @spec call(t()) :: {String.t(), [Projections.Elixir.arg()], Block.t() | nil} | nil
  def call(%__MODULE__{kind: {:call, %Call{name: name, args: args, block: block}}}),
    do: {name, args, block}

  def call(%__MODULE__{kind: {:var, name}}), do: {name, [], nil}
  def call(%__MODULE__{}), do: nil

  @doc "`call/1` for a local call, one with no receiver."
  @spec local_call(t()) :: {String.t(), [Projections.Elixir.arg()], Block.t() | nil} | nil
  def local_call(%__MODULE__{kind: {:call, %Call{receiver: receiver}}}) when receiver != nil,
    do: nil

  def local_call(expr), do: call(expr)

  @doc "An atom's name."
  @spec atom(t()) :: String.t() | nil
  def atom(%__MODULE__{kind: {:atom, name}}), do: name
  def atom(%__MODULE__{}), do: nil

  @doc "A string without interpolation."
  @spec string(t()) :: String.t() | nil
  def string(%__MODULE__{kind: {:string, value, false}}), do: value
  def string(%__MODULE__{}), do: nil

  @doc "An alias's module name."
  @spec alias_name(t()) :: String.t() | nil
  def alias_name(%__MODULE__{kind: {:alias, name}}), do: name
  def alias_name(%__MODULE__{}), do: nil

  @doc "A boolean's value."
  @spec bool(t()) :: boolean() | nil
  def bool(%__MODULE__{kind: {:bool, value}}), do: value
  def bool(%__MODULE__{}), do: nil

  @doc "The items of a list literal."
  @spec list(t()) :: [Projections.Elixir.arg()] | nil
  def list(%__MODULE__{kind: {:list, items}}), do: items
  def list(%__MODULE__{}), do: nil

  @doc """
  The atoms a value names: one atom, a list of atoms, or a `~w(...)a` sigil. `nil` if it holds
  anything else.
  """
  @spec atoms(t()) :: [String.t()] | nil
  def atoms(%__MODULE__{kind: {:atom, name}}), do: [name]

  def atoms(%__MODULE__{kind: {:list, items}}) do
    names =
      Enum.map(items, fn
        {:positional, expr} -> atom(expr)
        {:pair, _key, _value} -> nil
      end)

    if Enum.any?(names, &is_nil/1), do: nil, else: names
  end

  def atoms(%__MODULE__{kind: {:sigil, letter, content, "a"}}) when letter in ["w", "W"] do
    if String.contains?(content, "\#{"),
      do: nil,
      else: Projections.Elixir.Compact.words(content)
  end

  def atoms(%__MODULE__{}), do: nil

  @doc "The source text on one line, with runs of whitespace collapsed (`Projections.Elixir.compact/1`)."
  @spec compact(t()) :: String.t()
  def compact(%__MODULE__{text: text}), do: Projections.Elixir.compact(text)
end
