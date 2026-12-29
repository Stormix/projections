defmodule Projections.Elixir.Heredocs do
  @moduledoc false
  # Heredocs and sigils: their content up to the closing delimiter, the closing line's indentation removed from a
  # heredoc's lines, escapes decoded where Elixir decodes them and interpolation kept as written.

  import Projections.Elixir.Characters
  import Projections.Elixir.Cursor

  alias Projections.Elixir.Literals

  # A heredoc's content, after its opening `"""` or `'''`, with the closing line's indentation removed.
  @doc false
  def heredoc(s, quote, escapes, line) do
    # The rest of the opening line is ignored.
    s = skip_line(s)
    heredoc_lines(s, <<quote, quote, quote>>, escapes, line, [], false)
  end

  defp skip_line(s) do
    case peek(s) do
      nil -> s
      ?\n -> bump(s)
      _ -> s |> bump() |> skip_line()
    end
  end

  defp heredoc_lines(s, close, escapes, line, lines, interpolated) do
    if peek(s) == nil, do: error(line, "unterminated heredoc")
    rest = rest(s)
    indent = byte_size(rest) - byte_size(trim_tabs_and_spaces(rest))

    if String.starts_with?(binary_part(rest, indent, byte_size(rest) - indent), close) do
      body =
        lines
        |> Enum.reverse()
        |> Enum.map_join("\n", &dedent(&1, indent))

      {body, interpolated, advance(s, indent + 3)}
    else
      {current, interpolated, s} = heredoc_line(s, escapes, line, [], interpolated)
      heredoc_lines(s, close, escapes, line, [current | lines], interpolated)
    end
  end

  defp trim_tabs_and_spaces(<<c, more::binary>>) when c in [?\s, ?\t],
    do: trim_tabs_and_spaces(more)

  defp trim_tabs_and_spaces(text), do: text

  # A line of a heredoc without the indentation the closing line has, or as much of its leading whitespace as it has;
  # empty when that would end inside a character.
  defp dedent(text, indent) do
    leading = byte_size(text) - byte_size(trim_leading_whitespace(text))
    from = min(indent, leading)

    case binary_part(text, from, byte_size(text) - from) do
      <<continuation, _::binary>> when continuation in 0x80..0xBF -> ""
      kept -> kept
    end
  end

  defp trim_leading_whitespace(<<c::utf8, more::binary>> = text) do
    if whitespace?(c), do: trim_leading_whitespace(more), else: text
  end

  defp trim_leading_whitespace(text), do: text

  defp heredoc_line(s, escapes, line, current, interpolated) do
    case peek(s) do
      nil ->
        error(line, "unterminated heredoc")

      ?\n ->
        {IO.iodata_to_binary(current), interpolated, bump(s)}

      ?\\ when escapes ->
        s = bump(s)

        case peek(s) do
          # A line continuation: the next line may close the heredoc.
          ?\n ->
            {IO.iodata_to_binary(current), interpolated, bump(s)}

          nil ->
            error(line, "unterminated heredoc")

          escaped ->
            {decoded, s} = Literals.escape(bump(s), escaped, line)
            heredoc_line(s, escapes, line, [current, <<decoded::utf8>>], interpolated)
        end

      ?# when escapes ->
        if peek_at(s, 1) == ?{ do
          s = advance(s, 2)
          start = s.at
          s = Literals.interpolation(s, line)
          heredoc_line(s, escapes, line, [current, "\#{", slice(s, start, s.at)], true)
        else
          heredoc_line(bump(s), escapes, line, [current, ?#], interpolated)
        end

      c ->
        heredoc_line(bump(s), escapes, line, [current, <<c::utf8>>], interpolated)
    end
  end

  @doc false
  def sigil(s, line) do
    s = bump(s)
    rest = rest(s)

    letter =
      case rest do
        <<c, _::binary>> when c in ?A..?Z -> take_ascii(rest, &(&1 in ?A..?Z))
        <<c, _::binary>> when c in ?a..?z -> <<c>>
        _ -> ""
      end

    if letter == "" do
      {{:op, "~"}, s}
    else
      s = advance(s, byte_size(letter))
      escapes = String.match?(letter, ~r/^[a-z]+$/)

      open = peek(s) || error(line, "unterminated sigil")

      close =
        closing(open) ||
          error(line, "sigil ~#{letter} with an unknown delimiter #{quoted(open)}")

      s = bump(s)

      {content, _interpolated, s} =
        if open in [?", ?'] and starts_with?(s, <<open, open>>),
          do: heredoc(advance(s, 2), open, escapes, line),
          else: Literals.delimited(s, close, escapes, line)

      modifiers = take_ascii(rest(s), &ascii_alphanumeric?/1)
      {{:sigil, letter, content, modifiers}, advance(s, byte_size(modifiers))}
    end
  end

  defp take_ascii(text, keep), do: take_ascii(text, keep, "")

  defp take_ascii(<<c, more::binary>>, keep, taken) do
    if keep.(c), do: take_ascii(more, keep, taken <> <<c>>), else: taken
  end

  defp take_ascii(_text, _keep, taken), do: taken
end
