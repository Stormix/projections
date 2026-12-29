defmodule Projections.Elixir.Parser.Primary do
  @moduledoc false
  # What an expression starts with (literals, names, brackets, maps and structs) and what follows it (`.` calls and
  # aliases, access, calls of a call's result).

  import Projections.Elixir.Parser.State

  alias Projections.Elixir.{Call, Parser}
  alias Projections.Elixir.Parser.{Brackets, Calls}

  @doc false
  def postfix(p) do
    start = peek(p)
    {expr, p} = primary(p)
    postfix_of(p, expr, start)
  end

  # `expr` with what follows it: `.` calls and aliases, access (`[key]`) and calls of a call's result.
  @doc false
  def postfix_of(p, expr, start) do
    cond do
      op?(p, ".") ->
        dot(p, expr, start)

      punct?(p, "[") and not peek(p).spaced ->
        {_items, p} = p |> skip() |> Calls.items("]")
        postfix_of(p, expr_at(p, :other, start), start)

      punct?(p, "(") and not peek(p).spaced and match?({:call, _}, expr.kind) ->
        # `unquote(name)(args)`, which may take a block.
        {_items, p} = p |> skip() |> Calls.items(")")
        {_block, p} = Calls.block(p)
        postfix_of(p, expr_at(p, :other, start), start)

      true ->
        {expr, p}
    end
  end

  defp dot(p, expr, start) do
    case {peek_at(p, 1).tok, expr.kind} do
      {{:alias, segment}, {:alias, head}} ->
        p = p |> skip() |> skip()
        postfix_of(p, expr_at(p, {:alias, head <> "." <> segment}, start), start)

      {{kind, name}, _} when kind in [:ident, :alias] ->
        {expr, p} = p |> skip() |> skip() |> Calls.call(expr, name, start)
        postfix_of(p, expr, start)

      {{:punct, "("}, _} ->
        {args, p} = p |> skip() |> skip() |> Calls.items(")")
        call = %Call{receiver: expr, name: "", args: args, block: nil}
        postfix_of(p, expr_at(p, {:call, call}, start), start)

      {{:punct, "{"}, _} ->
        {_items, p} = p |> skip() |> skip() |> Calls.items("}")
        postfix_of(p, expr_at(p, :other, start), start)

      {tok, _} when elem(tok, 0) in [:str, :atom, :op] ->
        # `Kernel."name"(...)` and the like.
        p = p |> skip() |> skip()
        p = if punct?(p, "("), do: p |> skip() |> Calls.items(")") |> elem(1), else: p
        postfix_of(p, expr_at(p, :other, start), start)

      _ ->
        error(p, "unexpected `.`")
    end
  end

  # What parentheses hold, after the `(`, through the `)`: one expression, or nil for none or several.
  @doc false
  def parenthesized(p) do
    p = newlines(p)

    case eat_punct(p, ")") do
      {true, p} ->
        {nil, p}

      {false, p} ->
        {inner, p} = Parser.statement(p)
        parenthesized_rest(p, inner, true)
    end
  end

  defp parenthesized_rest(p, inner, single) do
    p = separators(p)

    case eat_punct(p, ")") do
      {true, p} ->
        {if(single, do: inner), p}

      {false, p} ->
        {_statement, p} = Parser.statement(p)
        parenthesized_rest(p, inner, false)
    end
  end

  defp primary(p) do
    start = peek(p)

    case start.tok do
      {:number, number} ->
        literal(p, {:number, number}, start)

      {:str, value, interpolated} ->
        literal(p, {:string, value, interpolated}, start)

      {:charlist, value} ->
        literal(p, {:charlist, value}, start)

      {:sigil, letter, content, modifiers} ->
        literal(p, {:sigil, letter, content, modifiers}, start)

      {:atom, atom} ->
        literal(p, {:atom, atom}, start)

      {:char, _} ->
        literal(p, :other, start)

      {:capture, _} ->
        literal(p, :other, start)

      {:alias, alias} ->
        literal(p, {:alias, alias}, start)

      {:key, _} ->
        Brackets.keywords(p, start)

      {:ident, word} ->
        word(p, word, start)

      {:punct, punct} ->
        Brackets.bracket(p, punct, start)

      {:op, op} ->
        operator(p, op, start)

      _ ->
        error(p, "expected an expression")
    end
  end

  defp literal(p, kind, start) do
    p = skip(p)
    {expr_at(p, kind, start), p}
  end

  defp word(p, word, start) do
    case word do
      bool when bool in ["true", "false"] ->
        literal(p, {:bool, word == "true"}, start)

      "nil" ->
        literal(p, nil, start)

      "__MODULE__" ->
        literal(p, {:alias, word}, start)

      "fn" ->
        saved = p.no_do
        {body, p} = Parser.body(%{skip(p) | no_do: false}, false)
        p = %{p | no_do: saved}
        if not word?(p, "end"), do: error(p, "expected `end` closing `fn`")
        p = skip(p)
        {expr_at(p, {:fn, body}, start), p}

      _ ->
        if reserved?(word),
          do: error(p, "expected an expression"),
          else: p |> skip() |> Calls.call(nil, word, start)
    end
  end

  defp operator(p, op, start) do
    cond do
      op in ["...", ".."] ->
        literal(p, :other, start)

      # An operator named as a function, as in `&>=/2`.
      infix(op) != nil and peek_at(p, 1).tok == {:op, "/"} ->
        literal(p, :other, start)

      true ->
        error(p, "expected an expression")
    end
  end
end
