defmodule Projections.CanonicalJSON do
  @moduledoc """
  RFC 8785 canonical JSON, the bytes the Engine hashes, as every SDK writes it: object keys in
  UTF-16 code-unit order, numbers and strings as JavaScript's `JSON.stringify` writes them, no
  whitespace.
  """

  alias Projections.{JSON, Words}

  # The longest run of digits JavaScript writes before switching to exponent notation, and the most leading zeros.
  @plain_digits 21
  @leading_zeros 6

  @doc """
  `value` as canonical JSON. A whole number too large for a float is the infinity JavaScript reads
  it as, which JSON can't hold: an `ArgumentError`, in the words every SDK says.
  """
  @spec encode!(term()) :: String.t()
  def encode!(value), do: value |> JSON.to_term() |> write() |> IO.iodata_to_binary()

  defp write(nil), do: "null"
  defp write(true), do: "true"
  defp write(false), do: "false"
  defp write(value) when is_binary(value), do: JSON.encode!(value)
  defp write(value) when is_number(value), do: number(value)

  # A held number as JavaScript reads its text: past a float's range, an infinity JSON can't hold.
  defp write(%Projections.ExactNumbers.Held{text: text} = held) do
    case Projections.ExactNumbers.float(held) do
      nil ->
        named = if String.starts_with?(text, "-"), do: "-Infinity", else: "Infinity"
        raise ArgumentError, Words.say(:number_not_finite, value: named)

      float ->
        number(float)
    end
  end

  defp write(value) when is_list(value),
    do: [?[, Enum.intersperse(Enum.map(value, &write/1), ?,), ?]]

  defp write(value) when is_map(value) do
    members =
      value
      |> Enum.sort_by(fn {key, _} -> Projections.Normalization.utf16(key) end)
      |> Enum.map(fn {key, item} -> [JSON.encode!(key), ?:, write(item)] end)

    [?{, Enum.intersperse(members, ?,), ?}]
  end

  # A number as JavaScript's Number.prototype.toString writes it, which RFC 8785 adopts.
  defp number(value) do
    float = finite(value)

    if float == 0 do
      "0"
    else
      sign = if float < 0, do: "-", else: ""
      {digits, point} = shortest(abs(float))
      sign <> plain(digits, point, String.length(digits))
    end
  end

  defp finite(value) when is_float(value), do: value

  defp finite(value) do
    value * 1.0
  rescue
    ArithmeticError ->
      raise ArgumentError,
            Words.say(:number_not_finite, value: if(value > 0, do: "Infinity", else: "-Infinity"))
  end

  # The shortest digits that read back as `float`, without leading or trailing zeros, and where its point is: after
  # that many of them (negative, or past their end, for zeros before or after).
  defp shortest(float) do
    {mantissa, exponent} =
      case String.split(:erlang.float_to_binary(float, [:short]), "e") do
        [mantissa, exponent] -> {mantissa, String.to_integer(exponent)}
        [mantissa] -> {mantissa, 0}
      end

    [whole, fraction] = String.split(mantissa, ".")
    raw = whole <> fraction
    digits = String.trim_leading(raw, "0")
    point = String.length(whole) + exponent - (String.length(raw) - String.length(digits))
    {String.trim_trailing(digits, "0"), point}
  end

  defp plain(digits, point, count) when count <= point and point <= @plain_digits,
    do: digits <> String.duplicate("0", point - count)

  defp plain(digits, point, _count) when 0 < point and point <= @plain_digits,
    do: String.slice(digits, 0, point) <> "." <> String.slice(digits, point..-1//1)

  defp plain(digits, point, _count) when -@leading_zeros < point and point <= 0,
    do: "0." <> String.duplicate("0", -point) <> digits

  defp plain(digits, point, count) do
    power = point - 1

    mantissa =
      if count == 1,
        do: digits,
        else: String.first(digits) <> "." <> String.slice(digits, 1..-1//1)

    "#{mantissa}e#{if power >= 0, do: "+", else: "-"}#{abs(power)}"
  end
end
