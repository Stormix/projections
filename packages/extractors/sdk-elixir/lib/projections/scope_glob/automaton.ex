defmodule Projections.ScopeGlob.Automaton do
  @moduledoc false
  # A scope glob's tokens (Projections.ScopeGlob.Parser) as a Thompson NFA over a path's bytes, run a state set at a
  # time, so a match takes time linear in the path, whatever the glob: a backtracking regular expression could take
  # exponential time on stars separated by literals (`*a*a*a…b`). A state is a byte test and the state after it, or,
  # without a test, the states it moves to; state 0 is past the glob's end.

  import Bitwise

  @separator ?/

  @doc false
  # The automaton of `tokens`, and its start state.
  @spec build([term()]) :: {non_neg_integer(), map()}
  def build(tokens), do: sequence(tokens, 0, %{0 => {nil, []}})

  # The bytes a class holds, as globset writes it in a byte regular expression: each member's UTF-8 bytes, and a range
  # from the last byte of its start to the first of its end, with the bytes around those as members of their own. A
  # 256-bit mask.
  defp class_bytes(ranges) do
    Enum.reduce(ranges, 0, fn
      {same, same}, held ->
        same |> :binary.bin_to_list() |> Enum.reduce(held, &(&2 ||| 1 <<< &1))

      {start, ending}, held ->
        first = :binary.bin_to_list(start)
        last = :binary.bin_to_list(ending)
        around = Enum.drop(first, -1) ++ tl(last)
        held = Enum.reduce(around, held, &(&2 ||| 1 <<< &1))
        Enum.reduce(List.last(first)..hd(last)//1, held, &(&2 ||| 1 <<< &1))
    end)
  end

  # Whether `tokens` write nothing: alternatives, each of whose branches does too, which globset leaves out.
  defp empty?(tokens) do
    Enum.all?(tokens, fn
      {:alternates, branches} -> Enum.all?(branches, &empty?/1)
      _ -> false
    end)
  end

  defp add(automaton, test, following) do
    index = map_size(automaton)
    {index, Map.put(automaton, index, {test, following})}
  end

  defp byte(automaton, test, following), do: add(automaton, test, [following])

  defp repeated(automaton, test, following) do
    {loop, automaton} = add(automaton, nil, [])
    {body, automaton} = byte(automaton, test, loop)
    {loop, Map.put(automaton, loop, {nil, [body, following]})}
  end

  defp sequence(tokens, following, automaton) do
    tokens
    |> Enum.reverse()
    |> Enum.reduce({following, automaton}, fn token, {following, automaton} ->
      token(token, following, automaton)
    end)
  end

  defp token({:alternates, branches}, following, automaton) do
    {starts, automaton} =
      branches
      |> Enum.reject(&empty?/1)
      |> Enum.map_reduce(automaton, fn branch, automaton ->
        sequence(branch, following, automaton)
      end)

    if starts == [], do: {following, automaton}, else: add(automaton, nil, starts)
  end

  defp token({:literal, character}, following, automaton) do
    character
    |> :binary.bin_to_list()
    |> Enum.reverse()
    |> Enum.reduce({following, automaton}, fn value, {following, automaton} ->
      byte(automaton, {:is, value}, following)
    end)
  end

  defp token({:class, negated, ranges}, following, automaton),
    do: byte(automaton, {:class, class_bytes(ranges), negated}, following)

  defp token(:any, following, automaton), do: byte(automaton, :not_separator, following)

  defp token(:zero_or_more, following, automaton),
    do: repeated(automaton, :not_separator, following)

  defp token(:recursive_suffix, following, automaton) do
    {across, automaton} = repeated(automaton, :any, following)
    byte(automaton, {:is, @separator}, across)
  end

  defp token(kind, following, automaton) do
    {slash, automaton} = byte(automaton, {:is, @separator}, following)
    {then_slash, automaton} = byte(automaton, {:is, @separator}, following)
    {across, automaton} = repeated(automaton, :any, then_slash)

    case kind do
      :recursive_prefix ->
        add(automaton, nil, [slash, following, across])

      :recursive_zero_or_more ->
        {slash_then_across, automaton} = byte(automaton, {:is, @separator}, across)
        add(automaton, nil, [slash, slash_then_across])
    end
  end

  defp passes?({:is, value}, byte), do: byte == value
  defp passes?(:not_separator, byte), do: byte != @separator
  defp passes?(:any, _byte), do: true
  defp passes?({:class, held, negated}, byte), do: (held >>> byte &&& 1) == 1 != negated

  defp closure(automaton, states), do: closure(automaton, states, MapSet.new())

  defp closure(_automaton, [], reached), do: reached

  defp closure(automaton, [state | pending], reached) do
    if MapSet.member?(reached, state) do
      closure(automaton, pending, reached)
    else
      reached = MapSet.put(reached, state)

      case Map.fetch!(automaton, state) do
        {nil, following} -> closure(automaton, following ++ pending, reached)
        _ -> closure(automaton, pending, reached)
      end
    end
  end

  @doc false
  # Whether the automaton, from `start`, matches all of `path`'s bytes.
  @spec matches?(map(), non_neg_integer(), binary()) :: boolean()
  def matches?(automaton, start, path) do
    final =
      path
      |> :binary.bin_to_list()
      |> Enum.reduce_while(closure(automaton, [start]), fn byte, current ->
        following =
          for state <- current,
              {test, after_it} = Map.fetch!(automaton, state),
              test != nil,
              passes?(test, byte),
              reduce: [] do
            acc -> after_it ++ acc
          end

        next = closure(automaton, following)
        if MapSet.size(next) == 0, do: {:halt, next}, else: {:cont, next}
      end)

    MapSet.member?(final, 0)
  end
end
