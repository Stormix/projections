defmodule Projections.ExactNumbers do
  @moduledoc false
  # The extraction's writer for numbers past JavaScript's safe-integer range and the objects that look like the form it
  # writes them in ("Exact numbers" and "Reserved forms" in the extractions contract), and the reader that reads them
  # back.

  alias Projections.ExactNumbers.Held

  # The largest integer JavaScript holds exactly, `Number.MAX_SAFE_INTEGER`, as the Engine checks numbers against it.
  @safe_integer 9_007_199_254_740_991
  # The reserved name of an exact number.
  @exact_number "exactNumber"
  # An integer's text as an exact number writes it.
  @integer_text ~r/\A-?(?:0|[1-9][0-9]*)\z/
  # A double's text as an exact number writes it.
  @exponent_text ~r/\A-?[1-9](?:\.[0-9]*[1-9])?e[+-](?:0|[1-9][0-9]*)\z/

  @doc """
  `document`, a finished extraction, as the Engine holds it: in its items' `data` and its `metadata`, each one-key
  object whose key is `exactNumber` after any `~` escaped with one more `~`, whatever its value, then each number past
  JavaScript's safe-integer range as an exact number, `%{"exactNumber" => text}`.
  """
  @spec written(map()) :: map()
  def written(document) do
    document
    |> update("entities", &items/1)
    |> update("relationships", &items/1)
    |> update("metadata", &fields/1)
  end

  defp update(document, key, write) do
    case document do
      %{^key => value} -> Map.put(document, key, write.(value))
      _ -> document
    end
  end

  defp items(listed) when is_list(listed) do
    Enum.map(listed, fn
      %{"data" => data} = item when is_map(data) and not is_struct(data) ->
        Map.put(item, "data", fields(data))

      item ->
        item
    end)
  end

  defp items(other), do: other

  @doc """
  An item's `data` or the `metadata`, `fields`, as `written/1` writes it: each of its values, never `fields` itself,
  which isn't a form.
  """
  @spec fields(term()) :: term()
  def fields(fields) when is_map(fields) and not is_struct(fields),
    do: Map.new(fields, fn {key, value} -> {key, value(value)} end)

  def fields(other), do: other

  defp value(%Held{} = held), do: %{@exact_number => text!(held)}
  defp value(value) when is_list(value), do: Enum.map(value, &value/1)

  defp value(value) when is_map(value) and not is_struct(value) and map_size(value) == 1 do
    [{key, inner}] = Map.to_list(value)

    if collides?(key),
      do: %{("~" <> name(key)) => value(inner)},
      else: %{key => value(inner)}
  end

  defp value(value) when is_map(value) and not is_struct(value), do: fields(value)

  defp value(value) when is_number(value) do
    case exact_text(value) do
      nil -> value
      text -> %{@exact_number => text}
    end
  end

  defp value(value), do: value

  @doc """
  The canonical text of a number the Engine can't hold, nil for one it can: an integer outside ±(2^53 − 1) as its
  digits, and an integer-valued float of that magnitude in exponent form, so it never shares a text with an integer.
  """
  @spec exact_text(number()) :: String.t() | nil
  def exact_text(value) when is_integer(value) and abs(value) > @safe_integer,
    do: Integer.to_string(value)

  def exact_text(value) when is_float(value) and abs(value) > @safe_integer do
    if Float.floor(value) == value, do: exponential(value), else: nil
  end

  def exact_text(_value), do: nil

  # A float as ECMAScript's `Number#toExponential()` writes it: its shortest round-trip digits, one before the point,
  # and a signed exponent (`1e+308`, `9.223372036854776e+18`).
  defp exponential(value) do
    {sign, unsigned} =
      case :erlang.float_to_binary(value, [:short]) do
        "-" <> rest -> {"-", rest}
        rest -> {"", rest}
      end

    {mantissa, power} =
      case String.split(unsigned, "e") do
        [mantissa, power] -> {mantissa, String.to_integer(power)}
        [mantissa] -> {mantissa, 0}
      end

    {whole, fraction} =
      case String.split(mantissa, ".") do
        [whole, fraction] -> {whole, fraction}
        [whole] -> {whole, ""}
      end

    all = whole <> fraction
    significant = String.trim_leading(all, "0")
    power = power + String.length(whole) - 1 - (String.length(all) - String.length(significant))

    places =
      case String.trim_trailing(significant, "0") do
        <<first::binary-size(1)>> -> first
        <<first::binary-size(1), rest::binary>> -> first <> "." <> rest
      end

    "#{sign}#{places}e#{if power >= 0, do: "+", else: "-"}#{abs(power)}"
  end

  @doc """
  `value` as an extractor holds it, read back from what a writer wrote (a generated value the generation store
  replays): each exact number as the number it is, an integer as an integer and a double as a float (or, when no float
  writes its text, a `Projections.ExactNumbers.Held`), and each escaped key with one `~` less. `written/1` writes it
  back as it was. An `exactNumber` object whose text isn't canonical (`"n/a"`, `"007"`, `"1E+20"`) holds no number: it
  is an ordinary object.
  """
  @spec decoded(term()) :: term()
  def decoded(value) when is_list(value), do: Enum.map(value, &decoded/1)

  def decoded(%{@exact_number => text} = value) when map_size(value) == 1 and is_binary(text) do
    cond do
      text =~ @integer_text -> String.to_integer(text)
      text =~ @exponent_text -> float_or_held(text)
      true -> value
    end
  end

  def decoded(value) when is_map(value) and not is_struct(value) and map_size(value) == 1 do
    [{key, inner}] = Map.to_list(value)

    if is_binary(key) and String.starts_with?(key, "~") and collides?(key),
      do: %{String.slice(key, 1..-1//1) => decoded(inner)},
      else: %{key => decoded(inner)}
  end

  def decoded(value) when is_map(value) and not is_struct(value),
    do: Map.new(value, fn {key, item} -> {key, decoded(item)} end)

  def decoded(value), do: value

  @doc "The float nearest a held number, or nil when it is past a float's range (`1e+400`)."
  @spec float(Held.t()) :: float() | nil
  def float(%Held{text: text}), do: parse_float(text)

  # The float whose exponent form is `text`, or a held number of `text` when no float writes it.
  defp float_or_held(text) do
    float = parse_float(text)

    # A text past a float's range either way (`1e+400`, or `1e-400`, which underflows to zero) is held as given.
    if float != nil and float != 0.0 and exponential(float) == text,
      do: float,
      else: %Held{text: text}
  end

  # The float `text` parses to, or nil when it is past a float's range. Erlang reads a float only with a point.
  defp parse_float(text) do
    [mantissa, exponent] = String.split(text, "e")
    mantissa = if String.contains?(mantissa, "."), do: mantissa, else: mantissa <> ".0"
    :erlang.binary_to_float(mantissa <> "e" <> exponent)
  rescue
    ArgumentError -> nil
  end

  # A key as the JSON writer names it: an atom by its name.
  defp name(key) when is_binary(key), do: key
  defp name(key) when is_atom(key) and key not in [nil, true, false], do: Atom.to_string(key)
  defp name(_key), do: nil

  defp collides?(key) do
    case name(key) do
      nil -> false
      named -> String.trim_leading(named, "~") == @exact_number
    end
  end

  @doc """
  A held number's text, a double's exponent form as an exact number writes it; raises `ArgumentError` for any other
  text, which isn't a number JSON can be written with.
  """
  @spec text!(Held.t()) :: String.t()
  def text!(%Held{text: text}) do
    if is_binary(text) and text =~ @exponent_text,
      do: text,
      else:
        raise(
          ArgumentError,
          "A held number's text is a double's exponent form, not #{inspect(text)}"
        )
  end
end
