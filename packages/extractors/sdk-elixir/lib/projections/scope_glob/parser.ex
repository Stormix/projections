defmodule Projections.ScopeGlob.Parser do
  @moduledoc false
  # A scope glob's tokens, as globset parses it: `{:literal, character}`, `:any`, `:zero_or_more`, `{:class, negated,
  # ranges}`, `{:alternates, branches}` and the three recursive kinds; `:unparsed` for a glob globset doesn't compile.

  @doc false
  @spec parse(String.t()) :: [term()] | :unparsed
  def parse(glob) do
    state = %{
      characters: List.to_tuple(String.codepoints(glob)),
      index: 0,
      previous: nil,
      current: nil,
      branches: [[]],
      alternates: []
    }

    try do
      state |> bump() |> parse_loop()
    catch
      :unparsed -> :unparsed
    end
  end

  defp parse_loop({nil, state}) do
    if length(state.branches) > 1, do: throw(:unparsed)
    state.branches |> hd() |> Enum.reverse()
  end

  defp parse_loop({character, state}) do
    state =
      case character do
        "?" ->
          push(state, :any)

        "*" ->
          star(state)

        "[" ->
          character_class(state)

        "{" ->
          %{
            state
            | alternates: [length(state.branches) | state.alternates],
              branches: [[] | state.branches]
          }

        "}" ->
          case state.alternates do
            [] ->
              throw(:unparsed)

            [start | alternates] ->
              count = length(state.branches) - start
              {branches, rest} = Enum.split(state.branches, count)
              branches = branches |> Enum.reverse() |> Enum.map(&Enum.reverse/1)
              push(%{state | branches: rest, alternates: alternates}, {:alternates, branches})
          end

        "," when state.alternates != [] ->
          %{state | branches: [[] | state.branches]}

        "\\" ->
          case bump(state) do
            {nil, _} -> throw(:unparsed)
            {escaped, state} -> push(state, {:literal, escaped})
          end

        literal ->
          push(state, {:literal, literal})
      end

    state |> bump() |> parse_loop()
  end

  defp bump(state) do
    current = peek(state)
    {current, %{state | previous: state.current, current: current, index: state.index + 1}}
  end

  defp peek(%{characters: characters, index: index}) when index < tuple_size(characters),
    do: elem(characters, index)

  defp peek(_state), do: nil

  defp push(%{branches: [branch | rest]} = state, token),
    do: %{state | branches: [[token | branch] | rest]}

  defp pair(state), do: state |> push(:zero_or_more) |> push(:zero_or_more)

  defp star(state) do
    before = state.previous

    if peek(state) != "*" do
      push(state, :zero_or_more)
    else
      {_, state} = bump(state)
      [branch | _] = state.branches

      cond do
        branch == [] ->
          following = peek(state)

          if following != nil and following != "/" do
            pair(state)
          else
            {_, state} = state |> push(:recursive_prefix) |> bump()
            state
          end

        before != "/" and (length(state.branches) <= 1 or before not in [",", "{"]) ->
          pair(state)

        true ->
          following = peek(state)

          {suffix, state} =
            cond do
              following == nil -> {true, elem(bump(state), 1)}
              following in [",", "}"] and length(state.branches) >= 2 -> {true, state}
              following == "/" -> {false, elem(bump(state), 1)}
              true -> {:pair, state}
            end

          if suffix == :pair do
            pair(state)
          else
            [[popped | branch] | rest] = state.branches
            state = %{state | branches: [branch | rest]}

            cond do
              popped in [:recursive_prefix, :recursive_suffix] -> push(state, popped)
              suffix -> push(state, :recursive_suffix)
              true -> push(state, :recursive_zero_or_more)
            end
          end
      end
    end
  end

  defp character_class(state) do
    {negated, state} =
      if peek(state) in ["!", "^"], do: {true, elem(bump(state), 1)}, else: {false, state}

    {ranges, state} = class_members(state, [], true, false)
    push(state, {:class, negated, ranges})
  end

  defp class_members(state, ranges, first, in_range) do
    case bump(state) do
      {nil, _state} ->
        throw(:unparsed)

      {"]", state} when not first ->
        ranges = if in_range, do: [{"-", "-"} | ranges], else: ranges
        {Enum.reverse(ranges), state}

      {"]", state} ->
        class_members(state, [{"]", "]"} | ranges], false, in_range)

      {"-", state} ->
        cond do
          first -> class_members(state, [{"-", "-"} | ranges], false, in_range)
          in_range -> class_members(state, extend(ranges, "-"), false, false)
          true -> class_members(state, ranges, false, true)
        end

      {character, state} ->
        ranges =
          if in_range, do: extend(ranges, character), else: [{character, character} | ranges]

        class_members(state, ranges, false, false)
    end
  end

  defp extend([{start, _} | ranges], ending) do
    <<start_point::utf8>> = start
    <<end_point::utf8>> = ending
    if end_point < start_point, do: throw(:unparsed)
    [{start, ending} | ranges]
  end
end
