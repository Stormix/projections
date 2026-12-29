defmodule Projections.Elixir.Names do
  @moduledoc false
  # Names, atoms, numbers and character literals, as the lexer reads them.

  import Projections.Elixir.Characters
  import Projections.Elixir.Cursor

  alias Projections.Elixir.{Lexer, Literals}

  # The operators named as atoms (`:+`, `:<<>>`), longest first.
  @operator_atoms ["..//", "<<>>", "%{}", "{}", "%", "[]" | Lexer.operators()]

  @doc false
  def number(s) do
    start = s.at
    rest = rest(s)

    s =
      if String.starts_with?(rest, ["0x", "0b", "0o"]) do
        s |> advance(2) |> while_ascii(&(ascii_hex_digit?(&1) or &1 == ?_))
      else
        s = while_ascii(s, &(ascii_digit?(&1) or &1 == ?_))

        if peek(s) == ?. and ascii_digit?(peek_at(s, 1)) do
          s = s |> advance(1) |> while_ascii(&(ascii_digit?(&1) or &1 == ?_))

          if peek(s) in [?e, ?E] do
            sign = if peek_at(s, 1) in [?+, ?-], do: 1, else: 0

            if ascii_digit?(peek_at(s, 1 + sign)),
              do: s |> advance(1 + sign) |> while_ascii(&ascii_digit?/1),
              else: s
          else
            s
          end
        else
          s
        end
      end

    {{:number, s |> slice(start, s.at) |> String.replace("_", "")}, s}
  end

  # A name's characters, with a trailing `?` or `!`.
  defp name(s) do
    start = s.at
    s = while_name(s)

    s =
      if peek(s) in [??, ?!] and peek_at(s, 1) != ?=, do: bump(s), else: s

    {slice(s, start, s.at), s}
  end

  defp while_name(s), do: if(Lexer.name_char?(peek(s)), do: s |> bump() |> while_name(), else: s)

  # A name: a keyword key, `not in`, an alias's segment or an identifier.
  @doc false
  def word(s, c) do
    {name, s} = name(s)

    cond do
      Lexer.key_colon?(s) -> {{:key, name}, bump(s)}
      name == "not" and starts_with?(s, " in ") -> {{:op, "not in"}, advance(s, 3)}
      uppercase?(c) -> {{:alias, name}, s}
      true -> {{:ident, name}, s}
    end
  end

  # An atom after a `:`: quoted, a name (`:nonode@nohost`), or an operator's (`:+`, `:<<>>`, `:"."`); nil for none.
  @doc false
  def colon_atom(s, line) do
    next = peek_at(s, 1)

    cond do
      next in [?", ?'] ->
        {value, _interpolated, s} = Literals.quoted(advance(s, 2), next, true, line)
        {{:atom, value}, s}

      Lexer.name_start?(next) ->
        {name, s} = s |> bump() |> name()
        {name, s} = node_name(name, s)
        {{:atom, name}, s}

      true ->
        after_colon = binary_part(rest(s), 1, byte_size(rest(s)) - 1)

        case Enum.find(@operator_atoms, &String.starts_with?(after_colon, &1)) do
          nil -> nil
          op -> {{:atom, op}, advance(s, 1 + byte_size(op))}
        end
    end
  end

  defp node_name(name, s) do
    if peek(s) == ?@ and Lexer.name_char?(peek_at(s, 1)) do
      {more, s} = s |> bump() |> name()
      node_name(name <> "@" <> more, s)
    else
      {name, s}
    end
  end

  # A character literal (`?a`, `?\n`), or nil when whitespace or nothing follows the `?`.
  @doc false
  def question(s) do
    case peek_at(s, 1) do
      nil ->
        nil

      next ->
        if whitespace?(next) do
          nil
        else
          start = s.at
          s = advance(s, 1 + byte_size(<<next::utf8>>))

          s =
            case {next, peek(s)} do
              {?\\, escaped} when escaped != nil -> advance(s, byte_size(<<escaped::utf8>>))
              _ -> s
            end

          {{:char, slice(s, start, s.at)}, s}
        end
    end
  end
end
