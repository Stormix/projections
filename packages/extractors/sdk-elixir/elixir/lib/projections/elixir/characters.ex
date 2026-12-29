defmodule Projections.Elixir.Characters do
  @moduledoc """
  The character classes the reader decides by: a name's letters and digits, case and whitespace,
  as Rust's `char` has them in the Rust toolchain Projections is built with, whatever Unicode
  version the Elixir running the reader has. A library built on the reader decides by them too, so
  it reads a name as the reader does.
  """

  alias Projections.Elixir.Unicode

  @doc "Whether `c` is whitespace: Unicode's White_Space property (`char::is_whitespace`)."
  @spec whitespace?(integer() | nil) :: boolean()
  def whitespace?(c) when c in [?\s, ?\t, ?\n, ?\v, ?\f, ?\r], do: true
  def whitespace?(c) when is_integer(c) and c < 0x80, do: false
  def whitespace?(c) when is_integer(c), do: Unicode.whitespace?(c)
  def whitespace?(_c), do: false

  @doc "Whether `c` is a letter: Unicode's Alphabetic property (`char::is_alphabetic`)."
  @spec alphabetic?(integer() | nil) :: boolean()
  def alphabetic?(c) when c in ?a..?z or c in ?A..?Z, do: true
  def alphabetic?(c) when is_integer(c) and c < 0x80, do: false
  def alphabetic?(c) when is_integer(c), do: Unicode.alphabetic?(c)
  def alphabetic?(_c), do: false

  @doc """
  Whether `c` is a letter or a digit: Alphabetic, or the Nd, Nl and No general categories
  (`char::is_alphanumeric`).
  """
  @spec alphanumeric?(integer() | nil) :: boolean()
  def alphanumeric?(c) when c in ?0..?9, do: true
  def alphanumeric?(c) when is_integer(c) and c < 0x80, do: alphabetic?(c)
  def alphanumeric?(c) when is_integer(c), do: Unicode.alphabetic?(c) or Unicode.numeric?(c)
  def alphanumeric?(_c), do: false

  @doc "Whether `c` is uppercase: Unicode's Uppercase property (`char::is_uppercase`)."
  @spec uppercase?(integer() | nil) :: boolean()
  def uppercase?(c) when c in ?A..?Z, do: true
  def uppercase?(c) when is_integer(c) and c < 0x80, do: false
  def uppercase?(c) when is_integer(c), do: Unicode.uppercase?(c)
  def uppercase?(_c), do: false

  @doc "Whether `c` is lowercase: Unicode's Lowercase property (`char::is_lowercase`)."
  @spec lowercase?(integer() | nil) :: boolean()
  def lowercase?(c) when c in ?a..?z, do: true
  def lowercase?(c) when is_integer(c) and c < 0x80, do: false
  def lowercase?(c) when is_integer(c), do: Unicode.lowercase?(c)
  def lowercase?(_c), do: false

  @doc "`c` in lowercase, as a string: Unicode's lowercase mapping (`char::to_lowercase`)."
  @spec downcase(integer()) :: String.t()
  def downcase(c) when c in ?A..?Z, do: <<c + (?a - ?A)>>
  def downcase(c) when c < 0x80, do: <<c>>
  def downcase(c), do: c |> Unicode.lowercased() |> List.to_string()

  @doc """
  Whether Rust's `Debug` writes `c` as its code point (`\\u{200b}`) in a string or a character: a
  control, or one that is invisible or extends a grapheme (`char::escape_debug`). Not the
  characters it escapes with a backslash alone (`\\n`, `\\"`).
  """
  @spec escaped?(integer()) :: boolean()
  def escaped?(c) when c in [?\t, ?\r, ?\n, 0, ?\\, ?", ?'], do: false
  def escaped?(c) when c < 0x20 or c == 0x7F, do: true
  def escaped?(c) when c < 0x80, do: false
  def escaped?(c), do: Unicode.escaped?(c)

  @doc false
  @spec ascii_digit?(integer() | nil) :: boolean()
  def ascii_digit?(c), do: is_integer(c) and c in ?0..?9

  @doc false
  @spec ascii_hex_digit?(integer() | nil) :: boolean()
  def ascii_hex_digit?(c), do: is_integer(c) and (c in ?0..?9 or c in ?a..?f or c in ?A..?F)

  @doc false
  @spec ascii_alphabetic?(integer() | nil) :: boolean()
  def ascii_alphabetic?(c), do: is_integer(c) and (c in ?a..?z or c in ?A..?Z)

  @doc false
  @spec ascii_alphanumeric?(integer() | nil) :: boolean()
  def ascii_alphanumeric?(c), do: ascii_alphabetic?(c) or ascii_digit?(c)

  @doc false
  # `c` as a message quotes it: in single quotes, a control, format, separator or combining character as its code
  # point (`'\u{200b}'`).
  @spec quoted(integer()) :: String.t()
  def quoted(c) do
    inner =
      case c do
        ?\t -> "\\t"
        ?\r -> "\\r"
        ?\n -> "\\n"
        0 -> "\\0"
        ?' -> "\\'"
        ?\\ -> "\\\\"
        c when c < 0x20 or c == 0x7F -> escaped(c)
        c when c < 0x80 -> <<c>>
        c -> if Unicode.escaped?(c), do: escaped(c), else: <<c::utf8>>
      end

    "'" <> inner <> "'"
  end

  defp escaped(c), do: "\\u{" <> String.downcase(Integer.to_string(c, 16)) <> "}"
end
