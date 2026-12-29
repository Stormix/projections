defmodule Projections.Elixir.Literals do
  @moduledoc false
  # Strings and charlists: their content up to the closing delimiter, escapes decoded where Elixir decodes them,
  # interpolation kept as written.

  import Projections.Elixir.Characters
  import Projections.Elixir.Cursor

  alias Projections.Elixir.Heredocs

  # The character an escape stands for, after its `\` and `escaped`: Elixir's single-letter escapes, `\xHH`, `\uHHHH`
  # and `\u{H...}`; any other character stands for itself.
  @doc false
  def escape(s, escaped, line) do
    case escaped do
      ?n ->
        {?\n, s}

      ?t ->
        {?\t, s}

      ?r ->
        {?\r, s}

      ?0 ->
        {0, s}

      ?a ->
        {7, s}

      ?b ->
        {8, s}

      ?d ->
        {0x7F, s}

      ?e ->
        {0x1B, s}

      ?f ->
        {0x0C, s}

      ?s ->
        {?\s, s}

      ?v ->
        {0x0B, s}

      ?x ->
        digits = hex_digits(rest(s), 2)
        hex_escape(s, escaped, digits, byte_size(digits), line)

      ?u ->
        unicode_escape(s, line)

      other ->
        {other, s}
    end
  end

  defp unicode_escape(s, line) do
    if peek(s) == ?{ do
      rest = rest(s)
      digits = hex_digits(binary_part(rest, 1, byte_size(rest) - 1), :infinity)

      after_digits =
        binary_part(rest, 1 + byte_size(digits), byte_size(rest) - 1 - byte_size(digits))

      # Without its `}`, the cursor stays where it is.
      skipped = if String.starts_with?(after_digits, "}"), do: byte_size(digits) + 2, else: 0
      hex_escape(s, ?u, digits, skipped, line)
    else
      digits = hex_digits(rest(s), 4)
      hex_escape(s, ?u, digits, byte_size(digits), line)
    end
  end

  # The character the hexadecimal `digits` name, the cursor `skipped` bytes on.
  defp hex_escape(s, escaped, digits, skipped, line) do
    s = advance(s, skipped)

    with true <- digits != "",
         {value, ""} <- Integer.parse(digits, 16),
         true <- value <= 0x10FFFF and value not in 0xD800..0xDFFF do
      {value, s}
    else
      _ -> error(line, "invalid escape \\#{<<escaped::utf8>>}#{digits}")
    end
  end

  # The leading ASCII hexadecimal digits of `text`, at most `limit`.
  defp hex_digits(text, limit), do: hex_digits(text, limit, "")

  defp hex_digits(_text, 0, taken), do: taken

  defp hex_digits(<<c, more::binary>>, limit, taken) do
    if ascii_hex_digit?(c),
      do: hex_digits(more, if(limit == :infinity, do: limit, else: limit - 1), taken <> <<c>>),
      else: taken
  end

  defp hex_digits(_text, _limit, taken), do: taken

  # Past an interpolation's `#{...}`, the cursor after its `#{`, with the strings and braces inside it.
  @doc false
  def interpolation(s, line), do: interpolation(s, line, 1)

  def interpolation(s, line, depth) do
    case peek(s) do
      nil ->
        error(line, "unterminated interpolation")

      ?{ ->
        interpolation(bump(s), line, depth + 1)

      ?} when depth == 1 ->
        bump(s)

      ?} ->
        interpolation(bump(s), line, depth - 1)

      c when c in [?", ?'] ->
        {_value, _interpolated, s} = quoted(bump(s), c, true, line)
        interpolation(s, line, depth)

      _ ->
        interpolation(bump(s), line, depth)
    end
  end

  # The content up to the first unescaped `close`, after its opening delimiter (delimiters don't nest, as in Elixir):
  # decoded when `escapes`, and whether it interpolates.
  @doc false
  def delimited(s, close, escapes, line), do: delimited(s, close, escapes, line, [], false)

  def delimited(s, close, escapes, line, value, interpolated) do
    case peek(s) do
      nil ->
        error(line, "unterminated string")

      ?\\ ->
        s = bump(s)

        case peek(s) do
          nil ->
            error(line, "unterminated string")

          escaped when not escapes ->
            delimited(
              bump(s),
              close,
              escapes,
              line,
              [value, ?\\, <<escaped::utf8>>],
              interpolated
            )

          ?\n ->
            delimited(bump(s), close, escapes, line, value, interpolated)

          escaped ->
            {decoded, s} = escape(bump(s), escaped, line)
            delimited(s, close, escapes, line, [value, <<decoded::utf8>>], interpolated)
        end

      ?# when escapes ->
        s = bump(s)

        if peek(s) == ?{ do
          s = bump(s)
          start = s.at
          s = interpolation(s, line)
          delimited(s, close, escapes, line, [value, "\#{", slice(s, start, s.at)], true)
        else
          check_close(s, ?#, close, escapes, line, value, interpolated)
        end

      c ->
        check_close(bump(s), c, close, escapes, line, value, interpolated)
    end
  end

  defp check_close(s, c, close, _escapes, _line, value, interpolated) when c == close,
    do: {IO.iodata_to_binary(value), interpolated, s}

  defp check_close(s, c, close, escapes, line, value, interpolated),
    do: delimited(s, close, escapes, line, [value, <<c::utf8>>], interpolated)

  # A string or charlist after its opening quote, or a heredoc when it opens with three.
  @doc false
  def quoted(s, quote, escapes, line) do
    if starts_with?(s, <<quote, quote>>),
      do: Heredocs.heredoc(advance(s, 2), quote, escapes, line),
      else: delimited(s, quote, escapes, line)
  end
end
