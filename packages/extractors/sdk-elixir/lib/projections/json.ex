defmodule Projections.JSON do
  @moduledoc """
  JSON as the protocol reads and writes it, with Elixir and OTP alone.

  `decode/1` reads strictly, as the runner's Engine does: one value, in UTF-8, refusing an object
  that has a member twice, a lone surrogate, and a number no float can hold. An object is a map
  with string keys, an array a list, a string a binary, a whole number (without a fraction or an
  exponent) an integer of any size, any other number a float, and `true`, `false` and `null` those
  atoms and `nil`.

  `encode!/1` writes what `decode/1` reads, and also atoms other than `true`, `false` and `nil`
  as strings, atom keys as their names, a `Projections.ExactNumbers.Held` as its number's text, and
  a struct whose module defines `to_json/1` (every record of `Projections.Schema` and
  `Projections.Domains` does) as what that returns. An object's members
  are written in order of their keys' UTF-8 bytes, so the same value is always written the same way.

  Elixir's own `JSON` (from 1.18) would raise the SDK's floor past the oldest Elixir still
  supported, and it keeps the last of a member given twice, where the protocol refuses it.
  """

  defmodule DecodeError do
    @moduledoc "Text that isn't one JSON value: `message` says why, `position` is the byte where it stopped."
    defexception [:message, :position]
  end

  @whitespace [?\s, ?\t, ?\n, ?\r]

  @doc """
  The JSON value `text` holds, or `{:error, %Projections.JSON.DecodeError{}}` saying why it holds none.
  """
  @spec decode(binary()) :: {:ok, term()} | {:error, DecodeError.t()}
  def decode(text) when is_binary(text) do
    {:ok, decode!(text)}
  rescue
    error in DecodeError -> {:error, error}
  end

  @doc """
  The JSON value `text` holds; raises `Projections.JSON.DecodeError` when it holds none.
  """
  @spec decode!(binary()) :: term()
  def decode!(text) when is_binary(text) do
    unless String.valid?(text), do: fail("it isn't UTF-8", invalid_at(text, 0))
    {value, rest} = value(skip(text), text)

    case skip(rest) do
      "" -> value
      more -> fail("unexpected #{describe(more)} after the value", at(text, more))
    end
  end

  @doc """
  `value` as JSON text (iodata); raises `ArgumentError` for a value JSON can't hold, such as a
  tuple or a binary that isn't UTF-8.
  """
  @spec encode!(term()) :: iodata()
  def encode!(value), do: encode(value)

  @doc """
  `value` as a JSON term: what `encode!/1` writes, decoded again (structs as their `to_json/1`,
  atoms as strings, keys as strings), without writing it.
  """
  @spec to_term(term()) :: term()
  def to_term(value) when value in [nil, true, false], do: value
  def to_term(value) when is_atom(value), do: Atom.to_string(value)
  def to_term(value) when is_binary(value) or is_number(value), do: value
  def to_term(value) when is_list(value), do: Enum.map(value, &to_term/1)
  def to_term(%Projections.ExactNumbers.Held{} = held), do: held

  def to_term(%module{} = value) do
    if function_exported?(module, :to_json, 1) do
      to_term(module.to_json(value))
    else
      raise ArgumentError, "JSON can't hold #{inspect(value)}: its module defines no to_json/1"
    end
  end

  def to_term(value) when is_map(value) do
    converted = Map.new(value, fn {key, item} -> {key(key), to_term(item)} end)

    if map_size(converted) < map_size(value) do
      [duplicate | _] =
        value
        |> Map.keys()
        |> Enum.map(&key/1)
        |> Enum.frequencies()
        |> Enum.filter(&(elem(&1, 1) > 1))

      raise ArgumentError,
            "the map #{inspect(value)} has the key #{inspect(elem(duplicate, 0))} twice, as a string and an atom"
    end

    converted
  end

  def to_term(value), do: raise(ArgumentError, "JSON can't hold #{inspect(value)}")

  # Reading.

  defp value(<<?{, rest::binary>>, text), do: object(skip(rest), text, %{})
  defp value(<<?[, rest::binary>>, text), do: array(skip(rest), text, [])
  defp value(<<?", rest::binary>>, text), do: string(rest, text, [])
  defp value(<<"true", rest::binary>>, _text), do: {true, rest}
  defp value(<<"false", rest::binary>>, _text), do: {false, rest}
  defp value(<<"null", rest::binary>>, _text), do: {nil, rest}
  defp value(<<c, _::binary>> = rest, text) when c == ?- or c in ?0..?9, do: number(rest, text)
  defp value(rest, text), do: fail("expected a value, not #{describe(rest)}", at(text, rest))

  defp object(<<?}, rest::binary>>, _text, members) when members == %{}, do: {members, rest}

  defp object(<<?", rest::binary>> = start, text, members) do
    {key, rest} = string(rest, text, [])

    if Map.has_key?(members, key),
      do: fail("the object has the member #{inspect(key)} twice", at(text, start))

    case skip(rest) do
      <<?:, rest::binary>> ->
        {item, rest} = value(skip(rest), text)
        members = Map.put(members, key, item)

        case skip(rest) do
          <<?,, rest::binary>> -> object(skip(rest), text, members)
          <<?}, rest::binary>> -> {members, rest}
          rest -> fail("expected , or } in an object, not #{describe(rest)}", at(text, rest))
        end

      rest ->
        fail("expected : after an object's key, not #{describe(rest)}", at(text, rest))
    end
  end

  defp object(rest, text, _members),
    do: fail("expected an object's key, not #{describe(rest)}", at(text, rest))

  defp array(<<?], rest::binary>>, _text, []), do: {[], rest}

  defp array(rest, text, items) do
    {item, rest} = value(rest, text)

    case skip(rest) do
      <<?,, rest::binary>> -> array(skip(rest), text, [item | items])
      <<?], rest::binary>> -> {Enum.reverse([item | items]), rest}
      rest -> fail("expected , or ] in an array, not #{describe(rest)}", at(text, rest))
    end
  end

  defp string(<<?", rest::binary>>, _text, parts),
    do: {IO.iodata_to_binary(Enum.reverse(parts)), rest}

  defp string(<<?\\, rest::binary>>, text, parts) do
    case rest do
      <<?", rest::binary>> -> string(rest, text, [?" | parts])
      <<?\\, rest::binary>> -> string(rest, text, [?\\ | parts])
      <<?/, rest::binary>> -> string(rest, text, [?/ | parts])
      <<?b, rest::binary>> -> string(rest, text, [?\b | parts])
      <<?f, rest::binary>> -> string(rest, text, [?\f | parts])
      <<?n, rest::binary>> -> string(rest, text, [?\n | parts])
      <<?r, rest::binary>> -> string(rest, text, [?\r | parts])
      <<?t, rest::binary>> -> string(rest, text, [?\t | parts])
      <<?u, hex::binary-size(4), rest::binary>> -> escaped(hex, rest, text, parts)
      rest -> fail("expected an escape after \\, not #{describe(rest)}", at(text, rest))
    end
  end

  defp string(<<c, _::binary>> = rest, text, _parts) when c < 0x20,
    do: fail("a string holds a control character, which JSON escapes", at(text, rest))

  defp string(<<>>, text, _parts), do: fail("a string isn't closed", byte_size(text))

  defp string(rest, text, parts) do
    # The run of characters up to the next quote, backslash or control character, taken whole.
    length = plain(rest, 0)
    <<run::binary-size(^length), rest::binary>> = rest
    string(rest, text, [run | parts])
  end

  defp plain(<<c, _::binary>>, length) when c == ?" or c == ?\\ or c < 0x20, do: length
  defp plain(<<_, rest::binary>>, length), do: plain(rest, length + 1)
  defp plain(<<>>, length), do: length

  defp escaped(hex, rest, text, parts) do
    code = hex_value(hex, text, rest)

    cond do
      code in 0xD800..0xDBFF ->
        case rest do
          <<"\\u", low::binary-size(4), after_low::binary>> ->
            low_code = hex_value(low, text, after_low)

            if low_code in 0xDC00..0xDFFF do
              point = 0x10000 + (code - 0xD800) * 0x400 + (low_code - 0xDC00)
              string(after_low, text, [<<point::utf8>> | parts])
            else
              fail("a string holds a lone surrogate", at(text, rest))
            end

          _ ->
            fail("a string holds a lone surrogate", at(text, rest))
        end

      code in 0xDC00..0xDFFF ->
        fail("a string holds a lone surrogate", at(text, rest))

      true ->
        string(rest, text, [<<code::utf8>> | parts])
    end
  end

  defp hex_value(hex, text, rest) do
    case byte_size(hex) == 4 and hex =~ ~r/\A[0-9a-fA-F]{4}\z/ and Integer.parse(hex, 16) do
      {code, ""} ->
        code

      _ ->
        fail(
          "expected four hexadecimal digits after \\u, not #{inspect(hex)}",
          at(text, rest) - 4
        )
    end
  end

  defp number(start, text) do
    {integer, rest} = integer_part(start, text)
    {fraction, rest} = fraction_part(rest, text)
    {exponent, rest} = exponent_part(rest, text)
    written = binary_part(start, 0, byte_size(start) - byte_size(rest))

    if fraction == "" and exponent == "" do
      {String.to_integer(written), rest}
    else
      # Erlang reads a float only with digits on both sides of its point.
      mantissa = integer <> if(fraction == "", do: ".0", else: fraction)

      try do
        {:erlang.binary_to_float(mantissa <> exponent), rest}
      rescue
        ArgumentError ->
          fail("the number #{written} is larger than a float holds", at(text, start))
      end
    end
  end

  defp integer_part(<<?-, rest::binary>>, text) do
    {digits, rest} = unsigned_part(rest, text)
    {"-" <> digits, rest}
  end

  defp integer_part(rest, text), do: unsigned_part(rest, text)

  defp unsigned_part(<<?0, rest::binary>>, _text), do: {"0", rest}

  defp unsigned_part(<<c, _::binary>> = rest, _text) when c in ?1..?9, do: digits(rest)

  defp unsigned_part(rest, text),
    do: fail("expected a digit, not #{describe(rest)}", at(text, rest))

  defp fraction_part(<<?., c, _::binary>> = rest, _text) when c in ?0..?9 do
    <<?., rest::binary>> = rest
    {digits, rest} = digits(rest)
    {"." <> digits, rest}
  end

  defp fraction_part(<<?., rest::binary>>, text),
    do: fail("expected a digit after the point, not #{describe(rest)}", at(text, rest))

  defp fraction_part(rest, _text), do: {"", rest}

  defp exponent_part(<<e, rest::binary>>, text) when e in [?e, ?E] do
    {sign, rest} =
      case rest do
        <<s, rest::binary>> when s in [?+, ?-] -> {<<s>>, rest}
        _ -> {"", rest}
      end

    case rest do
      <<c, _::binary>> when c in ?0..?9 ->
        {digits, rest} = digits(rest)
        {"e" <> sign <> digits, rest}

      _ ->
        fail("expected a digit in the exponent, not #{describe(rest)}", at(text, rest))
    end
  end

  defp exponent_part(rest, _text), do: {"", rest}

  defp digits(rest), do: digits(rest, 0, rest)

  defp digits(<<c, more::binary>>, length, start) when c in ?0..?9,
    do: digits(more, length + 1, start)

  defp digits(rest, length, start), do: {binary_part(start, 0, length), rest}

  defp skip(<<c, rest::binary>>) when c in @whitespace, do: skip(rest)
  defp skip(rest), do: rest

  defp at(text, rest), do: byte_size(text) - byte_size(rest)

  defp describe(""), do: "the end"

  defp describe(rest) do
    case String.next_grapheme(rest) do
      {grapheme, _} -> inspect(grapheme)
      nil -> "the end"
    end
  end

  defp invalid_at(<<_::utf8, rest::binary>>, position), do: invalid_at(rest, position + 1)
  defp invalid_at(_rest, position), do: position

  defp fail(message, position) do
    raise DecodeError, message: "#{message} (at byte #{position})", position: position
  end

  # Writing.

  defp encode(nil), do: "null"
  defp encode(true), do: "true"
  defp encode(false), do: "false"
  defp encode(value) when is_atom(value), do: encode(Atom.to_string(value))
  defp encode(value) when is_binary(value), do: [?", escape(value), ?"]
  defp encode(value) when is_integer(value), do: Integer.to_string(value)
  defp encode(value) when is_float(value), do: :erlang.float_to_binary(value, [:short])
  defp encode(%Projections.ExactNumbers.Held{} = held), do: Projections.ExactNumbers.text!(held)

  defp encode(value) when is_list(value),
    do: [?[, Enum.intersperse(Enum.map(value, &encode/1), ?,), ?]]

  defp encode(%module{} = value) do
    if function_exported?(module, :to_json, 1) do
      encode(module.to_json(value))
    else
      raise ArgumentError, "JSON can't hold #{inspect(value)}: its module defines no to_json/1"
    end
  end

  defp encode(value) when is_map(value) do
    members =
      value
      |> Enum.map(fn {name, item} -> {key(name), item} end)
      |> Enum.sort_by(&elem(&1, 0))
      |> unique_keys(value)
      |> Enum.map(fn {name, item} -> [encode(name), ?:, encode(item)] end)

    [?{, Enum.intersperse(members, ?,), ?}]
  end

  defp encode(value), do: raise(ArgumentError, "JSON can't hold #{inspect(value)}")

  defp key(name) when is_binary(name), do: name
  defp key(name) when is_atom(name) and name not in [nil, true, false], do: Atom.to_string(name)

  defp key(name),
    do: raise(ArgumentError, "a JSON object's keys are strings, not #{inspect(name)}")

  defp unique_keys(members, value) do
    members
    |> Enum.chunk_every(2, 1, :discard)
    |> Enum.each(fn
      [{same, _}, {same, _}] ->
        raise ArgumentError,
              "the map #{inspect(value)} has the key #{inspect(same)} twice, as a string and an atom"

      _ ->
        :ok
    end)

    members
  end

  defp escape(value) do
    unless String.valid?(value),
      do: raise(ArgumentError, "JSON strings are UTF-8, not #{inspect(value)}")

    escape(value, value, 0, 0, [])
  end

  # Copies runs of characters that need no escape whole: `start` is where the run began, `length` how long it is.
  defp escape(<<c, rest::binary>>, whole, start, length, parts)
       when c == ?" or c == ?\\ or c < 0x20 do
    parts = [escaped_character(c), binary_part(whole, start, length) | parts]
    escape(rest, whole, start + length + 1, 0, parts)
  end

  defp escape(<<_, rest::binary>>, whole, start, length, parts),
    do: escape(rest, whole, start, length + 1, parts)

  defp escape(<<>>, whole, start, length, parts),
    do: Enum.reverse([binary_part(whole, start, length) | parts])

  defp escaped_character(?"), do: "\\\""
  defp escaped_character(?\\), do: "\\\\"
  defp escaped_character(?\b), do: "\\b"
  defp escaped_character(?\f), do: "\\f"
  defp escaped_character(?\n), do: "\\n"
  defp escaped_character(?\r), do: "\\r"
  defp escaped_character(?\t), do: "\\t"

  defp escaped_character(c) do
    hex = c |> Integer.to_string(16) |> String.pad_leading(4, "0") |> String.downcase()
    "\\u" <> hex
  end
end
