defmodule Projections.Ecto.SchemaStart do
  @moduledoc false
  # Where a source may declare a schema, as the built-in decides which sources to read: Rust's regular expression
  # `(?m)^[ \t]*(?:schema\s*(?:\(\s*)?"|embedded_schema\b)`, whitespace and words as Unicode has them.

  alias Projections.Elixir.Characters

  @doc false
  # Whether source text may declare a schema: a line starting `schema "table"`, `schema(` (its table possibly on the
  # next line) or `embedded_schema`, whitespace and words as Rust's regular expressions have them.
  def declares?(text) do
    schema_start?(indented_away(text)) or
      case :binary.split(text, "\n") do
        [_line, rest] -> declares?(rest)
        [_last] -> false
      end
  end

  defp indented_away(<<c, rest::binary>>) when c in [?\s, ?\t], do: indented_away(rest)
  defp indented_away(text), do: text

  defp schema_start?("schema" <> rest) do
    case spaced_away(rest) do
      "\"" <> _table -> true
      "(" <> rest -> String.starts_with?(spaced_away(rest), "\"")
      _other -> false
    end
  end

  defp schema_start?("embedded_schema" <> rest), do: not word_start?(rest)
  defp schema_start?(_text), do: false

  defp spaced_away(<<c::utf8, rest::binary>> = text),
    do: if(Characters.whitespace?(c), do: spaced_away(rest), else: text)

  defp spaced_away(text), do: text

  # Whether `text` starts with a word character (`\w`): a letter, a mark, a decimal digit, connector punctuation or a
  # joiner.
  defp word_start?(<<c::utf8, _rest::binary>>),
    do:
      Characters.alphabetic?(c) or c in [0x200C, 0x200D] or
        Regex.match?(~r/^[\p{M}\p{Nd}\p{Pc}]$/u, <<c::utf8>>)

  defp word_start?(_text), do: false
end
