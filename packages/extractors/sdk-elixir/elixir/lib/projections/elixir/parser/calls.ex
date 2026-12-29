defmodule Projections.Elixir.Parser.Calls do
  @moduledoc false
  # Calls, their arguments and blocks, and the prefix operators and module attributes that read like calls.

  import Projections.Elixir.Parser.State

  alias Projections.Elixir.{Block, Call, Parser}
  alias Projections.Elixir.Parser.Primary

  # The precedence of `&`'s operand: everything binding tighter than `=>`.
  @capture 7
  # The precedence of an argument: every operator but `->`.
  @argument 2

  @doc false
  def unary(p) do
    start = peek(p)

    tok = start.tok

    cond do
      match?({:op, _}, tok) and peek_at(p, 1).tok == {:op, "/"} ->
        Primary.postfix(p)

      tok in [
        {:op, "-"},
        {:op, "+"},
        {:op, "!"},
        {:op, "^"},
        {:op, "&"},
        {:op, "~~~"},
        {:ident, "not"}
      ] ->
        op = elem(tok, 1)
        p = skip(p)
        {operand, p} = if op == "&", do: Parser.expr(p, @capture), else: unary(p)
        {expr_at(p, {:unary, op, operand}, start), p}

      tok == {:op, "@"} ->
        {attribute, p} = attribute(p)
        Primary.postfix_of(p, attribute, start)

      true ->
        Primary.postfix(p)
    end
  end

  # `@name`, or `@name value` when a value follows on its line.
  @doc false
  def attribute(p) do
    {start, p} = next(p)
    {token, p} = next(p)

    name =
      case token.tok do
        {:ident, name} -> name
        _ -> error(p, "expected a module attribute's name")
      end

    {value, p} =
      cond do
        starts_argument?(p) ->
          saved = p.no_do
          {value, p} = Parser.expr(%{p | no_do: true}, @argument)
          {value, %{p | no_do: saved}}

        punct?(p, "(") and not peek(p).spaced ->
          {value, p} = p |> skip() |> newlines() |> Parser.expr(@argument)
          {value, p |> newlines() |> expect_punct(")")}

        true ->
          {nil, p}
      end

    {expr_at(p, {:attribute, name, value}, start), p}
  end

  # Whether the token at the cursor begins an argument of a call without parentheses: it is spaced from the name, on
  # the same line, and can begin an expression without being a binary operator.
  defp starts_argument?(p) do
    token = peek(p)

    token.spaced and
      case token.tok do
        {:ident, word} ->
          not reserved?(word)

        {:op, op} when op in ["@", "!", "^", "&", "...", "~~~"] ->
          true

        # `f -1` passes -1; `f - 1` subtracts.
        {:op, op} when op in ["-", "+"] ->
          following = peek_at(p, 1)
          not following.spaced and following.tok not in [:newline, :eof]

        {:op, _} ->
          false

        {:punct, punct} ->
          punct in ["(", "[", "{", "%{", "%", "<<"]

        tok ->
          tok not in [:newline, :eof]
      end
  end

  # Arguments up to `close`, each a keyword pair or an expression.
  @doc false
  def items(p, close) do
    saved = p.no_do
    {items, p} = items_inner(%{p | no_do: false}, close, [])
    {items, %{p | no_do: saved}}
  end

  defp items_inner(p, close, items) do
    p = newlines(p)

    case eat_punct(p, close) do
      {true, p} ->
        {Enum.reverse(items), p}

      {false, p} ->
        {item, p} = item(p)
        p = newlines(p)

        case eat_punct(p, ",") do
          {true, p} -> items_inner(p, close, [item | items])
          {false, p} -> {Enum.reverse([item | items]), expect_punct(p, close)}
        end
    end
  end

  @doc false
  def item(p) do
    case peek(p).tok do
      {:key, key} ->
        {value, p} = p |> skip() |> newlines() |> Parser.expr(@argument)
        {{:pair, key, value}, p}

      _ ->
        {value, p} = Parser.expr(p, @argument)
        {{:positional, value}, p}
    end
  end

  # The arguments of a call without parentheses, up to the end of the line (or a `do`).
  defp bare_arguments(p) do
    saved = p.no_do
    {args, p} = bare_items(%{p | no_do: true}, [])
    {args, %{p | no_do: saved}}
  end

  defp bare_items(p, args) do
    {item, p} = item(p)

    case eat_punct(p, ",") do
      {true, p} -> p |> newlines() |> bare_items([item | args])
      {false, p} -> {Enum.reverse([item | args]), p}
    end
  end

  # The `do`/`end` block at the cursor, if this call may take it.
  @doc false
  def block(p) do
    if p.no_do or not word?(p, "do") do
      {nil, p}
    else
      saved = p.no_do
      {block, p} = block_sections(%{skip(p) | no_do: false})
      {block, %{p | no_do: saved}}
    end
  end

  # A block's statements and sections, after its `do`, through its `end`.
  defp block_sections(p) do
    {body, p} = Parser.body(p, false)
    sections(p, body, [])
  end

  defp sections(p, body, sections) do
    {token, p} = next(p)
    {:ident, word} = token.tok

    if word == "end" do
      {%Block{body: body, sections: Enum.reverse(sections)}, p}
    else
      {statements, p} = Parser.body(p, false)
      sections(p, body, [{word, statements} | sections])
    end
  end

  # A call's arguments and block after its name: parenthesized, bare, or none.
  @doc false
  def call(p, receiver, name, start) do
    cond do
      punct?(p, "(") and not peek(p).spaced ->
        {args, p} = p |> skip() |> items(")")
        call_block(p, receiver, name, args, start)

      starts_argument?(p) ->
        {args, p} = bare_arguments(p)
        call_block(p, receiver, name, args, start)

      word?(p, "do") and not p.no_do ->
        call_block(p, receiver, name, [], start)

      receiver == nil ->
        {expr_at(p, {:var, name}, start), p}

      true ->
        call_block(p, receiver, name, [], start)
    end
  end

  defp call_block(p, receiver, name, args, start) do
    {block, p} = block(p)

    # `do:` and `else:` keywords are a block written inline.
    {args, block} =
      if block == nil and Enum.any?(args, &match?({:pair, "do", _}, &1)),
        do: inline_block(args),
        else: {args, block}

    call = %Call{receiver: receiver, name: name, args: args, block: block}
    {expr_at(p, {:call, call}, start), p}
  end

  defp inline_block(args) do
    {kept, body, sections} =
      Enum.reduce(args, {[], [], []}, fn
        {:pair, "do", value}, {kept, body, sections} ->
          {kept, [value | body], sections}

        {:pair, key, value}, {kept, body, sections}
        when key in ["else", "rescue", "catch", "after"] ->
          {kept, body, [{key, [value]} | sections]}

        arg, {kept, body, sections} ->
          {[arg | kept], body, sections}
      end)

    {Enum.reverse(kept), %Block{body: Enum.reverse(body), sections: Enum.reverse(sections)}}
  end
end
