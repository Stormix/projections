defmodule Projections.Elixir.Parser.Brackets do
  @moduledoc false
  # Brackets and what reads like them: parentheses, lists, tuples, maps and structs, binaries, and a keyword list
  # without brackets.

  import Projections.Elixir.Parser.State

  alias Projections.Elixir.Parser.{Calls, Primary}

  # A keyword list without brackets, as after `|` in `%{map | key: value}`.
  @doc false
  def keywords(p, start) do
    {item, p} = Calls.item(p)
    {items, p} = more_keywords(p, [item])
    {expr_at(p, {:list, items}, start), p}
  end

  defp more_keywords(p, items) do
    skip = count_newlines_from(p, 1)

    if punct?(p, ",") and match?({:key, _}, peek_at(p, skip).tok) do
      {item, p} = p |> skip() |> newlines() |> Calls.item()
      more_keywords(p, [item | items])
    else
      {Enum.reverse(items), p}
    end
  end

  @doc false
  def bracket(p, punct, start) do
    case punct do
      "(" ->
        saved = p.no_do
        {inner, p} = Primary.parenthesized(%{skip(p) | no_do: false})
        p = %{p | no_do: saved}

        case inner do
          nil -> {expr_at(p, :other, start), p}
          inner -> {%{inner | text: binary_part(p.text, start.start, p.end - start.start)}, p}
        end

      "[" ->
        {items, p} = p |> skip() |> Calls.items("]")
        {expr_at(p, {:list, items}, start), p}

      "{" ->
        {items, p} = p |> skip() |> Calls.items("}")
        {expr_at(p, {:tuple, items}, start), p}

      "%{" ->
        {items, p} = p |> skip() |> Calls.items("}")
        {expr_at(p, {:map, nil, items}, start), p}

      "%" ->
        struct_literal(skip(p), start)

      "<<" ->
        {_items, p} = p |> skip() |> Calls.items(">>")
        {expr_at(p, :other, start), p}

      _ ->
        error(p, "expected an expression")
    end
  end

  defp struct_literal(p, start) do
    name_start = peek(p)

    called = peek_at(p, 1).tok == {:punct, "("}

    {name, p} =
      case name_start.tok do
        {:ident, _} when called ->
          # `%unquote(name){}`
          {_items, p} = p |> skip() |> skip() |> Calls.items(")")
          {:other, p}

        {kind, _} when kind in [:alias, :ident] ->
          name = binary_part(p.text, name_start.start, name_start.end - name_start.start)
          {name, p} = struct_name(skip(p), name)
          {{:alias, name}, p}

        {:op, "@"} ->
          {attribute, p} = Calls.attribute(p)
          {attribute.kind, p}

        {:op, "^"} ->
          {pinned, p} = Calls.unary(p)
          {pinned.kind, p}

        _ ->
          error(p, "expected a struct's name")
      end

    name = expr_at(p, name, name_start)
    {entries, p} = p |> expect_punct("{") |> Calls.items("}")
    {expr_at(p, {:map, name, entries}, start), p}
  end

  defp struct_name(p, name) do
    if op?(p, ".") and match?({:alias, _}, peek_at(p, 1).tok) do
      {segment, p} = p |> skip() |> next()

      struct_name(
        p,
        name <> "." <> binary_part(p.text, segment.start, segment.end - segment.start)
      )
    else
      {name, p}
    end
  end
end
