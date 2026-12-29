defmodule Projections.Elixir.Lexer do
  @moduledoc false
  # Elixir source as tokens: names, aliases, atoms, keyword keys, strings, charlists, sigils (heredocs included),
  # numbers, character literals, operators and brackets. Comments are dropped; newlines are kept, since they end
  # statements. Offsets are bytes of the source; a lexing error is thrown as `{:syntax_error, line, message}`.

  import Projections.Elixir.Characters
  import Projections.Elixir.Cursor

  alias Projections.Elixir.{Heredocs, Literals, Names}

  @typedoc false
  @type tok ::
          {:ident, String.t()}
          | {:alias, String.t()}
          | {:atom, String.t()}
          | {:key, String.t()}
          | {:str, String.t(), boolean()}
          | {:charlist, String.t()}
          | {:sigil, String.t(), String.t(), String.t()}
          | {:number, String.t()}
          | {:char, String.t()}
          | {:capture, String.t()}
          | {:op, String.t()}
          | {:punct, String.t()}
          | :newline
          | :eof

  @typedoc false
  # A token: `spaced` when whitespace precedes it on its line.
  @type token :: %{
          tok: tok(),
          start: non_neg_integer(),
          end: non_neg_integer(),
          line: pos_integer(),
          spaced: boolean()
        }

  # Operators, longest first so the longest match wins.
  @operators ~w(~~~ === !== <<< // >>> <<~ ~>> <~> ||| &&& ^^^ +++ --- ... \\\\ |> == != =~ <= >= && || ++ -- .. <> -> <- => :: <~ ~> ** < > + - * / = | ! ^ & @ . ~ ? :)

  @puncts ["(", ")", "[", "]", "{", "}", ",", ";"]

  @doc false
  @spec operators() :: [String.t()]
  def operators, do: @operators

  @doc false
  # The tokens of `text`, ending with `:eof`.
  @spec tokens(String.t(), String.t()) :: [token()]
  def tokens(text, path), do: loop(%{text: text, at: 0, line: 1, path: path}, [])

  defp loop(s, tokens) do
    before = s.at
    s = skip_spaces(s)

    if starts_with?(s, "\\\n") do
      # A backslash at the end of a line continues it.
      s |> bump() |> bump() |> loop(tokens)
    else
      s = if peek(s) == ?#, do: skip_comment(s), else: s
      spaced = s.at > before
      {start, line} = {s.at, s.line}

      if peek(s) == nil do
        Enum.reverse([
          %{tok: :eof, start: start, end: start, line: line, spaced: spaced} | tokens
        ])
      else
        {tok, s} = token(s, line)
        loop(s, [%{tok: tok, start: start, end: s.at, line: line, spaced: spaced} | tokens])
      end
    end
  end

  defp skip_spaces(s) do
    c = peek(s)
    if c != nil and c != ?\n and whitespace?(c), do: s |> bump() |> skip_spaces(), else: s
  end

  defp skip_comment(s) do
    c = peek(s)
    if c != nil and c != ?\n, do: s |> bump() |> skip_comment(), else: s
  end

  @doc false
  def name_start?(c), do: alphabetic?(c) or c == ?_
  def name_char?(c), do: alphanumeric?(c) or c == ?_

  # Whether a `:` at the cursor ends a keyword key: one followed by whitespace, not `::`.
  @doc false
  def key_colon?(s) do
    peek(s) == ?: and
      case peek_at(s, 1) do
        nil -> true
        c -> whitespace?(c)
      end
  end

  defp token(s, line) do
    c = peek(s)

    cond do
      c == ?\n ->
        {:newline, bump(s)}

      c in [?", ?'] ->
        {value, interpolated, s} = Literals.quoted(bump(s), c, true, line)

        cond do
          c == ?" and key_colon?(s) -> {{:key, value}, bump(s)}
          c == ?" -> {{:str, value, interpolated}, s}
          true -> {{:charlist, value}, s}
        end

      c == ?~ and ascii_alphabetic?(peek_at(s, 1)) ->
        Heredocs.sigil(s, line)

      ascii_digit?(c) ->
        Names.number(s)

      name_start?(c) ->
        Names.word(s, c)

      true ->
        (c == ?: and not starts_with?(s, "::") and Names.colon_atom(s, line)) ||
          (c == ?? && Names.question(s)) || symbol(s, c, line)
    end
  end

  # What else starts with `c`: a capture, a bracket or other punctuation, or an operator.
  defp symbol(s, c, line) do
    rest = rest(s)

    cond do
      c == ?& and ascii_digit?(peek_at(s, 1)) ->
        start = s.at
        s = s |> bump() |> while_ascii(&ascii_digit?/1)
        {{:capture, slice(s, start, s.at)}, s}

      String.starts_with?(rest, "%{") or
        (String.starts_with?(rest, "<<") and not String.starts_with?(rest, ["<<<", "<<~"])) or
          (String.starts_with?(rest, ">>") and not String.starts_with?(rest, ">>>")) ->
        {{:punct, binary_part(rest, 0, 2)}, advance(s, 2)}

      c == ?% ->
        {{:punct, "%"}, bump(s)}

      punct = Enum.find(@puncts, &String.starts_with?(rest, &1)) ->
        {{:punct, punct}, bump(s)}

      op = Enum.find(@operators, &String.starts_with?(rest, &1)) ->
        s = advance(s, byte_size(op))

        # An operator's keyword key, as in `import Kernel, except: [==: 2]`.
        if not String.contains?(op, ":") and key_colon?(s),
          do: {{:key, op}, bump(s)},
          else: {{:op, op}, s}

      true ->
        error(line, "unexpected character #{quoted(c)}")
    end
  end
end
