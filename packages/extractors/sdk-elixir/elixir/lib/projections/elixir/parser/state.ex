defmodule Projections.Elixir.Parser.State do
  @moduledoc false
  # The parser's state: its tokens, the one it is at, where the last one it took ends, and whether a `do` block here
  # belongs to an enclosing call; what it reads it at, and the words and operators it decides by.

  alias Projections.Elixir.{Cursor, Expr}

  # Words that end a block or begin one of its sections.
  @terminators ~w(end else rescue catch after)
  # Words that never start an argument.
  @reserved ~w(do end else rescue catch after when and or in)

  # An infix operator's precedence (higher binds tighter) and whether it is right-associative.
  @infix %{
    "->" => {1, true},
    "\\\\" => {2, false},
    "<-" => {2, false},
    "when" => {3, true},
    "::" => {4, true},
    "|" => {5, true},
    "=>" => {6, true},
    "=" => {7, true},
    "||" => {8, false},
    "|||" => {8, false},
    "or" => {8, false},
    "&&" => {9, false},
    "&&&" => {9, false},
    "and" => {9, false},
    "==" => {10, false},
    "!=" => {10, false},
    "=~" => {10, false},
    "===" => {10, false},
    "!==" => {10, false},
    "<" => {11, false},
    ">" => {11, false},
    "<=" => {11, false},
    ">=" => {11, false},
    "|>" => {12, false},
    "<<<" => {12, false},
    ">>>" => {12, false},
    "<<~" => {12, false},
    "~>>" => {12, false},
    "<~" => {12, false},
    "~>" => {12, false},
    "<~>" => {12, false},
    "in" => {13, false},
    "not in" => {13, false},
    "^^^" => {14, false},
    "//" => {15, true},
    "++" => {16, true},
    "--" => {16, true},
    "+++" => {16, true},
    "---" => {16, true},
    ".." => {16, true},
    "<>" => {16, true},
    "+" => {17, false},
    "-" => {17, false},
    "*" => {18, false},
    "/" => {18, false},
    "**" => {19, false}
  }

  @doc false
  # An infix operator's precedence and whether it is right-associative, or nil for one that isn't infix.
  def infix(op), do: Map.get(@infix, op)

  @doc false
  # Whether `word` never starts an argument.
  def reserved?(word), do: word in @reserved

  @doc false
  def peek(p), do: elem(p.tokens, p.at)
  def peek_at(p, offset), do: elem(p.tokens, min(p.at + offset, tuple_size(p.tokens) - 1))

  @doc false
  def next(p) do
    token = elem(p.tokens, p.at)
    at = if p.at < tuple_size(p.tokens) - 1, do: p.at + 1, else: p.at
    {token, %{p | at: at, end: token.end}}
  end

  @doc false
  def skip(p), do: p |> next() |> elem(1)

  @doc false
  def punct?(p, punct), do: peek(p).tok == {:punct, punct}
  def word?(p, word), do: peek(p).tok == {:ident, word}
  def op?(p, op), do: peek(p).tok == {:op, op}

  @doc false
  def eat_punct(p, punct) do
    if punct?(p, punct), do: {true, skip(p)}, else: {false, p}
  end

  @doc false
  def newlines(p), do: if(peek(p).tok == :newline, do: p |> skip() |> newlines(), else: p)

  @doc false
  def separators(p) do
    if peek(p).tok in [:newline, {:punct, ";"}], do: p |> skip() |> separators(), else: p
  end

  @doc false
  def error(p, message) do
    token = peek(p)

    found =
      case token.tok do
        :eof -> "the end of the file"
        :newline -> "the end of the line"
        _ -> "`" <> binary_part(p.text, token.start, token.end - token.start) <> "`"
      end

    Cursor.error(token.line, "#{message}, found #{found}")
  end

  @doc false
  def expect_punct(p, punct) do
    case eat_punct(p, punct) do
      {true, p} -> p
      {false, p} -> error(p, "expected `#{punct}`")
    end
  end

  @doc false
  def expr_at(p, kind, start) do
    stop = max(p.end, start.start)

    %Expr{
      kind: kind,
      line: start.line,
      text: binary_part(p.text, start.start, stop - start.start)
    }
  end

  @doc false
  def terminator?(p), do: match?({:ident, word} when word in @terminators, peek(p).tok)

  @doc false
  def count_newlines_from(p, skip) do
    if peek_at(p, skip).tok == :newline, do: count_newlines_from(p, skip + 1), else: skip
  end
end
