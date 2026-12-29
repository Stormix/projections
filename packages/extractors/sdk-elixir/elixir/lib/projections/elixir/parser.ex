defmodule Projections.Elixir.Parser do
  @moduledoc false
  # Elixir tokens as expressions, with Elixir's operator precedence, calls with and without parentheses, keyword
  # arguments and `do`/`end` blocks, which bind to the outermost call as in Elixir (`if valid?(x) do` gives the block to
  # `if`). Each function takes the parser's state and gives what it read with the state after it; an error is thrown
  # as `{:syntax_error, line, message}`.

  import Projections.Elixir.Parser.State

  alias Projections.Elixir.{Cursor, Expr, Lexer}
  alias Projections.Elixir.Parser.Calls

  @doc false
  # The top-level expressions of `text`, read from `path`.
  @spec parse(String.t(), String.t()) :: [Expr.t()]
  def parse(text, path) do
    tokens = text |> Lexer.tokens(path) |> List.to_tuple()
    p = %{tokens: tokens, at: 0, end: 0, no_do: false, text: text}
    {body, p} = body(p, true)

    if peek(p).tok != :eof, do: Cursor.error(peek(p).line, "unexpected text")
    body
  end

  # Statements up to a terminator (`end`, `else`, ...) or the end of the file, which only the top level may reach.
  @doc false
  def body(p, top), do: body(p, top, [])

  @doc false
  def body(p, top, statements) do
    p = separators(p)

    cond do
      peek(p).tok == :eof and top ->
        {Enum.reverse(statements), p}

      peek(p).tok == :eof ->
        error(p, "expected `end`")

      terminator?(p) and top ->
        error(p, "unexpected terminator")

      terminator?(p) ->
        {Enum.reverse(statements), p}

      true ->
        {statement, p} = statement(p)

        if peek(p).tok in [:newline, {:punct, ";"}, :eof] or terminator?(p),
          do: body(p, top, [statement | statements]),
          else: error(p, "expected the end of the statement")
    end
  end

  # One statement; a clause's head may list several patterns (`fn a, b -> a end`).
  @doc false
  def statement(p) do
    start = peek(p)

    if start.tok == {:op, "->"} do
      # A clause without patterns: `fn -> ... end`.
      p = p |> skip() |> newlines()

      p =
        if peek(p).tok != :eof and not terminator?(p),
          do: p |> expr(1) |> elem(1),
          else: p

      {expr_at(p, :other, start), p}
    else
      {first, p} = expr(p, 1)

      if punct?(p, ","),
        do: clause(p, start),
        else: {first, p}
    end
  end

  defp clause(p, start) do
    p = patterns(p)
    if not op?(p, "->"), do: error(p, "expected `->` after a clause's patterns")
    p = p |> skip() |> newlines()

    p =
      if peek(p).tok not in [:newline, :eof] and not terminator?(p),
        do: p |> expr(1) |> elem(1),
        else: p

    {expr_at(p, :other, start), p}
  end

  defp patterns(p) do
    case eat_punct(p, ",") do
      {true, p} -> p |> newlines() |> expr(2) |> elem(1) |> patterns()
      {false, p} -> p
    end
  end

  # The infix operator at the cursor and how many newlines precede it: a line may start with a binary operator that
  # continues the one before (`|> Enum.map(...)`), but not with one that is also unary.
  defp infix_here(p) do
    skip = count_newlines(p, 0)

    op =
      case peek_at(p, skip).tok do
        {:op, op} -> op
        {:ident, word} when word in ["when", "and", "or", "in"] -> word
        _ -> nil
      end

    cond do
      op == nil or infix(op) == nil -> nil
      skip > 0 and op in ["+", "-", "->", "\\\\", "<-", "=", ".."] -> nil
      true -> {op, skip}
    end
  end

  defp count_newlines(p, skip) do
    if peek_at(p, skip).tok == :newline, do: count_newlines(p, skip + 1), else: skip
  end

  @doc false
  def expr(p, min) do
    start = peek(p)
    {left, p} = Calls.unary(p)
    operators(p, min, start, left)
  end

  defp operators(p, min, start, left) do
    with {op, skip} <- infix_here(p),
         {precedence, right} = infix(op),
         true <- precedence >= min do
      p = Enum.reduce(0..skip, p, fn _, p -> skip(p) end) |> newlines()

      # A clause's body may be empty before a newline (`:ok ->` then its statements).
      {operand, p} =
        if op == "->" and (peek(p).tok == :eof or terminator?(p)),
          do: {%Expr{kind: :other, line: peek(p).line, text: ""}, p},
          else: expr(p, if(right, do: precedence, else: precedence + 1))

      operators(p, min, start, expr_at(p, {:binary, op, left, operand}, start))
    else
      _ -> {left, p}
    end
  end
end
