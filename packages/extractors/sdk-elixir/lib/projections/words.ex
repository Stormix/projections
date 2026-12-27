defmodule Projections.Words do
  @moduledoc false
  # How the SDK says the shared protocol messages (Projections.Messages, generated from the contract): each template's
  # `{placeholder}`s filled, and values named in JSON's terms, as every SDK names them.

  @doc false
  @spec say(atom(), keyword() | map()) :: String.t()
  def say(name, values \\ []) do
    values = Map.new(values, fn {key, value} -> {Atom.to_string(key), to_string(value)} end)

    Regex.replace(~r/\{([a-zA-Z]+)\}/, Projections.Messages.template(name), fn whole,
                                                                               placeholder ->
      Map.get(values, placeholder, whole)
    end)
  end

  @doc false
  # `value` as JSON writes it (`"a"`, `1`, `null`), or as Elixir inspects it when JSON can't hold it.
  @spec quoted(term()) :: String.t()
  def quoted(value) do
    value |> Projections.JSON.encode!() |> IO.iodata_to_binary()
  rescue
    ArgumentError -> inspect(value)
  end

  @doc false
  # What kind of JSON value `value` is, with its article: `a string`, `an array`, `null`.
  @spec described(term()) :: String.t()
  def described(nil), do: "null"
  def described(value) when is_boolean(value), do: "a boolean"
  def described(value) when is_number(value), do: "a number"
  def described(value) when is_binary(value), do: "a string"
  def described(value) when is_list(value), do: "an array"
  def described(%module{}), do: article(inspect(module))
  def described(value) when is_map(value), do: "an object"
  def described(value) when is_atom(value), do: "a string"
  def described(value) when is_tuple(value), do: "a tuple"
  def described(_value), do: "a value JSON can't hold"

  @doc false
  @spec article(String.t()) :: String.t()
  def article(<<first::utf8, _::binary>> = noun) do
    if String.downcase(<<first::utf8>>) in ~w(a e i o u), do: "an #{noun}", else: "a #{noun}"
  end
end
