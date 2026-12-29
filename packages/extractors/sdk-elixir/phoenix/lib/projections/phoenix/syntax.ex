defmodule Projections.Phoenix.Syntax do
  @moduledoc false
  # What the router macros share to read their arguments and write what they record.

  alias Projections.Elixir.{Characters, Expr}

  @doc false
  # Positional arguments, and the keyword pairs that trail them, each `{key, value}`.
  @spec split([Projections.Elixir.arg()]) :: {[Expr.t()], [{String.t(), Expr.t()}]}
  def split(args) do
    {positional, pairs} =
      Enum.reduce(args, {[], []}, fn
        {:positional, expr}, {positional, pairs} -> {[expr | positional], pairs}
        {:pair, key, value}, {positional, pairs} -> {positional, [{key, value} | pairs]}
      end)

    {Enum.reverse(positional), Enum.reverse(pairs)}
  end

  @doc false
  # A keyword list given as a positional list literal (`[as: :root]`), as pairs; `nil` for anything else.
  @spec pairs_of(Expr.t()) :: [{String.t(), Expr.t()}] | nil
  def pairs_of(expr) do
    case Expr.list(expr) do
      nil ->
        nil

      items ->
        pairs =
          Enum.map(items, fn
            {:pair, key, value} -> {key, value}
            {:positional, _} -> nil
          end)

        if Enum.any?(pairs, &is_nil/1), do: nil, else: pairs
    end
  end

  @doc false
  # The value of the first pair named `key`.
  @spec keyword_value([{String.t(), Expr.t()}], String.t()) :: Expr.t() | nil
  def keyword_value(pairs, key), do: Enum.find_value(pairs, fn {k, v} -> if k == key, do: v end)

  @doc false
  # A positional argument's atom.
  @spec positional_atom(Projections.Elixir.arg() | nil) :: String.t() | nil
  def positional_atom({:positional, expr}), do: Expr.atom(expr)
  def positional_atom(_arg), do: nil

  @doc false
  # Pairs as a keyword list's text: `key: value, ...`.
  @spec keywords([{String.t(), Expr.t()}]) :: String.t()
  def keywords(pairs),
    do: Enum.map_join(pairs, ", ", fn {key, value} -> "#{key}: #{Expr.compact(value)}" end)

  @doc false
  # A path's segments, without empty ones.
  @spec segments(String.t()) :: [String.t()]
  def segments(path), do: path |> String.split("/") |> Enum.reject(&(&1 == ""))

  @doc false
  # An atom as Elixir writes it: `:index`, or `:"two words"`.
  @spec atom(String.t()) :: String.t()
  def atom(name) do
    if name != "" and Enum.all?(String.to_charlist(name), &atom_character?/1),
      do: ":" <> name,
      else: ":" <> quoted(name)
  end

  defp atom_character?(c), do: Characters.alphanumeric?(c) or c in [?_, ??, ?!, ?@]

  @doc false
  # `text` in double quotes, as Rust's `Debug` writes a string: its quotes, backslashes, tabs, returns, newlines and
  # NULs escaped with a backslash, and a control or a character that is invisible or extends a grapheme as its code
  # point (`\u{200b}`).
  @spec quoted(String.t()) :: String.t()
  def quoted(text) do
    escaped =
      for <<c::utf8 <- text>>, into: "" do
        case c do
          ?" -> "\\\""
          ?\\ -> "\\\\"
          ?\n -> "\\n"
          ?\r -> "\\r"
          ?\t -> "\\t"
          0 -> "\\0"
          c -> if Characters.escaped?(c), do: code_point(c), else: <<c::utf8>>
        end
      end

    "\"" <> escaped <> "\""
  end

  defp code_point(c), do: "\\u{" <> String.downcase(Integer.to_string(c, 16)) <> "}"

  @doc false
  # A statement's first line, trimmed: what declares it.
  @spec first_line(String.t()) :: String.t()
  def first_line(text),
    do: text |> String.split("\n", parts: 2) |> hd() |> String.trim_trailing("\r") |> trim()

  @doc false
  # `text` without the whitespace at its ends, as Rust's `str::trim` takes it off.
  @spec trim(String.t()) :: String.t()
  def trim(text) do
    text
    |> String.to_charlist()
    |> Enum.drop_while(&Characters.whitespace?/1)
    |> Enum.reverse()
    |> Enum.drop_while(&Characters.whitespace?/1)
    |> Enum.reverse()
    |> List.to_string()
  end

  @doc false
  # `text` without `suffix` at its end, once.
  @spec strip_suffix(String.t(), String.t()) :: String.t()
  def strip_suffix(text, suffix) do
    if String.ends_with?(text, suffix),
      do: binary_part(text, 0, byte_size(text) - byte_size(suffix)),
      else: text
  end
end
