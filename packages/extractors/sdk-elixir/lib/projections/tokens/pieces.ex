defmodule Projections.Tokens.Pieces do
  @moduledoc false
  # The reference estimator's pre-tokenizer (packages/tokens/src/pieces.rs), ported: a text's pieces, each with the
  # weight tables its characters cost in and how many of them.

  @fixed_tables ~w(spaces newlines lower capitalized upper common prefix digits punct breaks cjk emoji)
  @table @fixed_tables |> Enum.with_index() |> Map.new()

  defp ascii_class(c) when c in ?A..?Z, do: "upper"
  defp ascii_class(c) when c in ?a..?z, do: "lower"
  defp ascii_class(c) when c in ?0..?9, do: "digit"
  defp ascii_class(?\s), do: "space"
  defp ascii_class(c) when c in [?\n, ?\r], do: "newline"
  defp ascii_class(c) when c in [?\t, ?\v, ?\f], do: "blank"
  defp ascii_class(_c), do: "punct"

  # A character's class: ASCII by its rules, anything else by the range holding it, else the `other` script.
  defp classify(c, _table) when c < 0x80, do: ascii_class(c)

  defp classify(c, table) do
    ranges = table.ranges
    low = search(ranges, c, 0, tuple_size(ranges))

    case low < tuple_size(ranges) and elem(ranges, low) do
      {first, _last, class} when first <= c -> class
      _ -> table.other
    end
  end

  defp search(_ranges, _code, low, high) when low >= high, do: low

  defp search(ranges, code, low, high) do
    middle = div(low + high, 2)

    if elem(elem(ranges, middle), 1) < code,
      do: search(ranges, code, middle + 1, high),
      else: search(ranges, code, low, middle)
  end

  defp letter?(c), do: c in ["upper", "lower"] or is_integer(c)
  defp whitespace?(c), do: c in ["space", "blank", "newline"]
  defp lower?(c), do: c == "lower" or is_integer(c)

  # Whether a blank joins the piece after it, as o200k's pattern joins it: a space joins a word, punctuation, CJK or
  # emoji (digits take none), and any other blank, such as a tab, joins a word as its prefix.
  defp joins?("space", following),
    do: letter?(following) or following in ["punct", "cjk", "emoji"]

  defp joins?("blank", following), do: letter?(following)
  defp joins?(_blank, _following), do: false

  defp run_table("digit"), do: @table["digits"]
  defp run_table("cjk"), do: @table["cjk"]
  defp run_table("emoji"), do: @table["emoji"]
  defp run_table(_c), do: @table["punct"]

  # A word's ASCII letters by its shape: lowercase, uppercase, capitalized, or an uppercase run before a capitalized
  # word (`HTTPServer` costs as `HTTP` and `Server`).
  defp word_terms(0, lowers), do: [{@table["lower"], lowers}]
  defp word_terms(uppers, 0), do: [{@table["upper"], uppers}]
  defp word_terms(1, lowers), do: [{@table["capitalized"], 1 + lowers}]

  defp word_terms(uppers, lowers),
    do: [{@table["upper"], uppers - 1}, {@table["capitalized"], 1 + lowers}]

  @doc false
  # The pieces the reference pre-tokenizer makes (packages/tokens/src/pieces.rs): [{text, [{table, length}, …]}].
  def split(text, table) do
    points = String.to_charlist(text)
    classes = points |> Enum.map(&classify(&1, table)) |> List.to_tuple()
    # Where each character starts in `text`, and where it ends.
    offsets =
      points |> Enum.scan(0, &(byte_size(<<&1::utf8>>) + &2)) |> then(&List.to_tuple([0 | &1]))

    state = %{
      text: text,
      offsets: offsets,
      classes: classes,
      size: tuple_size(classes),
      table: table,
      pieces: []
    }

    state |> pieces_from(0) |> Map.fetch!(:pieces) |> Enum.reverse()
  end

  defp pieces_from(%{size: size} = state, index) when index >= size, do: state

  defp pieces_from(state, index) do
    c = elem(state.classes, index)

    {state, next} =
      cond do
        whitespace?(c) ->
          whitespace(state, index)

        letter?(c) ->
          word(state, index, index, false)

        c == "punct" and index + 1 < state.size and letter?(elem(state.classes, index + 1)) ->
          word(state, index, index + 1, true)

        true ->
          run_piece(state, index, index)
      end

    pieces_from(state, next)
  end

  defp run(state, start, belongs) do
    if start < state.size and belongs.(elem(state.classes, start)),
      do: run(state, start + 1, belongs),
      else: start
  end

  # The text of the characters from `start` to `finish`.
  defp slice(state, start, finish) do
    from = elem(state.offsets, start)
    binary_part(state.text, from, elem(state.offsets, finish) - from)
  end

  defp emit(state, start, finish, terms) do
    text = slice(state, start, finish)
    %{state | pieces: [{text, Enum.filter(terms, fn {_t, n} -> n > 0 end)} | state.pieces]}
  end

  defp run_piece(state, origin, start) do
    c = elem(state.classes, start)
    finish = run(state, start, &(&1 == c))
    breaks = if c == "punct", do: run(state, finish, &(&1 == "newline")), else: finish

    {emit(state, origin, breaks, [
       {run_table(c), finish - start},
       {@table["breaks"], breaks - finish}
     ]), breaks}
  end

  defp word(state, origin, start, prefixed) do
    uppers = run(state, start, &(&1 == "upper"))

    finish =
      if uppers < state.size and lower?(elem(state.classes, uppers)),
        do: run(state, uppers, &lower?/1),
        else: uppers

    prefix = if prefixed, do: [{@table["prefix"], 1}], else: []

    scripts =
      for index <- start..(finish - 1)//1,
          is_integer(elem(state.classes, index)),
          do: elem(state.classes, index)

    word = slice(state, start, finish)

    terms =
      cond do
        MapSet.member?(state.table.common, word) -> [{@table["common"], 1}]
        scripts != [] -> [{length(@fixed_tables) + Enum.max(scripts), finish - start}]
        true -> word_terms(uppers - start, finish - uppers)
      end

    {emit(state, origin, finish, prefix ++ terms), finish}
  end

  defp whitespace(state, start) do
    finish = run(state, start, &whitespace?/1)

    breaks =
      for index <- start..(finish - 1)//1, elem(state.classes, index) == "newline", do: index

    cond do
      breaks != [] ->
        last = List.last(breaks) + 1
        {emit(state, start, last, [{@table["newlines"], last - start}]), last}

      true ->
        last = finish - 1
        following = if finish < state.size, do: elem(state.classes, finish)

        cond do
          following == nil or not joins?(elem(state.classes, last), following) ->
            {emit(state, start, finish, [{@table["spaces"], finish - start}]), finish}

          true ->
            state =
              if last > start,
                do: emit(state, start, last, [{@table["spaces"], last - start}]),
                else: state

            if letter?(following),
              do: word(state, last, finish, elem(state.classes, last) == "blank"),
              else: run_piece(state, last, finish)
        end
    end
  end
end
