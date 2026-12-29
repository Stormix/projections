defmodule Projections.Elixir.Cursor do
  @moduledoc false
  # A cursor over Elixir source, for the lexer: the source, the byte offset it is at and the line. Its functions read
  # characters at it and move it on; a lexing error is thrown as `{:syntax_error, line, message}`.

  # The source after the cursor.
  @doc false
  def rest(%{text: text, at: at}), do: binary_part(text, at, byte_size(text) - at)

  @doc false
  def starts_with?(s, prefix), do: String.starts_with?(rest(s), prefix)

  # The character at the cursor, or nil at the end.
  @doc false
  def peek(s) do
    case rest(s) do
      <<c::utf8, _::binary>> -> c
      _ -> nil
    end
  end

  # The character `n` after the cursor's.
  @doc false
  def peek_at(s, n), do: nth(rest(s), n)

  defp nth(<<c::utf8, _::binary>>, 0), do: c
  defp nth(<<_::utf8, more::binary>>, n), do: nth(more, n - 1)
  defp nth(_, _), do: nil

  @doc false
  def bump(s) do
    case peek(s) do
      nil -> s
      ?\n -> %{s | at: s.at + 1, line: s.line + 1}
      c -> %{s | at: s.at + byte_size(<<c::utf8>>)}
    end
  end

  @doc false
  def advance(s, bytes), do: %{s | at: s.at + bytes}

  @doc false
  def slice(%{text: text}, from, to), do: binary_part(text, from, to - from)

  @doc false
  def error(line, message), do: throw({:syntax_error, line, message})

  # The closing delimiter of a sigil opened with `open`.
  @doc false
  def closing(?(), do: ?)
  def closing(?[), do: ?]
  def closing(?{), do: ?}
  def closing(?<), do: ?>
  def closing(c) when c in [?", ?', ?|, ?/], do: c
  def closing(_), do: nil

  # Past the ASCII characters `keep` keeps.
  @doc false
  def while_ascii(s, keep) do
    if keep.(peek(s)), do: s |> advance(1) |> while_ascii(keep), else: s
  end
end
