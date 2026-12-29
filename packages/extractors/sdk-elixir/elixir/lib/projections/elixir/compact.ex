defmodule Projections.Elixir.Compact do
  @moduledoc false
  # Source text on one line (Projections.Elixir.compact/1), and a sigil's words.

  import Projections.Elixir.Characters, only: [whitespace?: 1, ascii_alphabetic?: 1]

  alias Projections.Elixir.Cursor

  @doc false
  # `text` on one line: runs of whitespace collapsed and comments removed outside strings, charlists and sigils, which
  # are kept as written.
  @spec compact(String.t()) :: String.t()
  def compact(text) do
    chars = text |> String.to_charlist() |> List.to_tuple()
    run(chars, 0, false, []) |> Enum.reverse() |> List.to_string()
  end

  # `out` is the characters written so far, last first.
  defp run(chars, index, _space, out) when index >= tuple_size(chars), do: out

  defp run(chars, index, space, out) do
    c = elem(chars, index)
    previous = if index > 0, do: elem(chars, index - 1)

    cond do
      whitespace?(c) ->
        run(chars, index + 1, true, out)

      # A comment starts at a `#` after whitespace, and runs to the end of its line.
      c == ?# and (previous == nil or whitespace?(previous)) ->
        run(chars, line_end(chars, index), space, out)

      true ->
        out =
          if space and out != [] and c not in [?), ?], ?}, ?,] and hd(out) not in [?(, ?[, ?{],
            do: [?\s | out],
            else: out

        literal(chars, index, c, previous, out)
    end
  end

  defp literal(chars, index, c, previous, out) do
    # `?"` and `?'` are characters, not the start of a string.
    if c in [?", ?'] and previous != ?? do
      {index, out} = copy_literal(chars, index, c, out)
      run(chars, index, false, out)
    else
      sigil(chars, index, c, out)
    end
  end

  defp sigil(chars, index, c, out) do
    with true <- c == ?~ and ascii_alphabetic?(at(chars, index + 1)),
         letters_end = letters_end(chars, index + 1),
         close when close != nil <- Cursor.closing(at(chars, letters_end)) do
      out = Enum.reduce(index..(letters_end - 1)//1, out, &[elem(chars, &1) | &2])
      {index, out} = copy_literal(chars, letters_end, close, out)
      run(chars, index, false, out)
    else
      _ -> run(chars, index + 1, false, [c | out])
    end
  end

  defp letters_end(chars, index) do
    if ascii_alphabetic?(at(chars, index)), do: letters_end(chars, index + 1), else: index
  end

  defp line_end(chars, index) do
    if index < tuple_size(chars) and elem(chars, index) != ?\n,
      do: line_end(chars, index + 1),
      else: index
  end

  defp at(chars, index) when index < tuple_size(chars), do: elem(chars, index)
  defp at(_chars, _index), do: nil

  defp triple?(chars, index, close),
    do:
      at(chars, index) == close and at(chars, index + 1) == close and
        at(chars, index + 2) == close

  # Copies a literal from `index` through its closing `close` (a heredoc's three), escapes included.
  defp copy_literal(chars, index, close, out) do
    triple = close in [?", ?'] and triple?(chars, index, close)
    opening = if triple, do: 3, else: 1
    out = Enum.reduce(index..(index + opening - 1), out, &[elem(chars, &1) | &2])
    copy_inside(chars, index + opening, close, triple, out)
  end

  defp copy_inside(chars, index, _close, _triple, out) when index >= tuple_size(chars),
    do: {index, out}

  defp copy_inside(chars, index, close, triple, out) do
    c = elem(chars, index)

    cond do
      c == ?\\ and index + 1 < tuple_size(chars) ->
        copy_inside(chars, index + 2, close, triple, [elem(chars, index + 1), c | out])

      triple and triple?(chars, index, close) ->
        {index + 3, [close, close, close | out]}

      not triple and c == close ->
        {index + 1, [c | out]}

      true ->
        written = if c == ?\n and not triple, do: ?\s, else: c
        copy_inside(chars, index + 1, close, triple, [written | out])
    end
  end

  @doc false
  # `text` split at runs of whitespace.
  @spec words(String.t()) :: [String.t()]
  def words(text) do
    text
    |> String.to_charlist()
    |> Enum.chunk_by(&whitespace?/1)
    |> Enum.reject(&whitespace?(hd(&1)))
    |> Enum.map(&List.to_string/1)
  end
end
