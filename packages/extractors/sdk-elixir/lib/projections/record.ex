defmodule Projections.Record do
  @moduledoc """
  A protocol or domain record: a struct over a JSON object, declared by the generated modules under
  `Projections.Schema` and `Projections.Domains` with `use Projections.Record`.

  `from_json/1` reads a decoded JSON object (a map with string keys) leniently: each field the
  record knows is set from its camelCase key, a nested record is read as its own struct, and every
  key the record doesn't know is kept in `extra`, so a request from a newer runner still reads.
  `to_json/1` writes the record back as the object it was read from: its set fields under their
  camelCase keys, then `extra`. A field that is `nil` is left out, so a field JSON's `null` held is
  written without it.

      iex> entity = Projections.Schema.Entity.from_json(%{"id" => "a", "kind" => "k", "label" => "A"})
      iex> entity.label
      "A"
      iex> Projections.Schema.Entity.to_json(%{entity | label: "B"})
      %{"id" => "a", "kind" => "k", "label" => "B"}
  """

  @typedoc """
  How a field is read and written: `:value` as it is, a record's module as that record, and a
  list or map of them.
  """
  @type codec :: :value | module() | {:list, codec()} | {:map, codec()}

  @doc false
  defmacro __using__(options) do
    fields = Keyword.fetch!(options, :fields)
    required = Keyword.get(options, :required, [])

    quote bind_quoted: [fields: fields, required: required] do
      @fields fields

      defstruct Enum.map(@fields, fn {name, _key, codec} ->
                  {name, Projections.Record.__default__(name in required, codec)}
                end) ++ [extra: %{}]

      @doc """
      The record the JSON object `json` (a map with string keys) holds, read leniently: a key it
      doesn't know is kept in `extra`.
      """
      @spec from_json(map()) :: t()
      def from_json(json) when is_map(json),
        do: Projections.Record.__read__(__MODULE__, @fields, json)

      @doc """
      The record as the JSON object it was read from: its set fields under their JSON names, then
      `extra`.
      """
      @spec to_json(t()) :: map()
      def to_json(%__MODULE__{} = record), do: Projections.Record.__write__(record, @fields)

      @doc false
      def __fields__, do: @fields
    end
  end

  @doc false
  def __default__(true, {:list, _}), do: []
  def __default__(_required, _codec), do: nil

  @doc false
  def __read__(module, fields, json) do
    known = Map.new(fields, fn {_name, key, _codec} -> {key, true} end)
    extra = Map.reject(json, fn {key, _value} -> Map.has_key?(known, key) end)

    Enum.reduce(fields, struct(module, extra: extra), fn {name, key, codec}, record ->
      case Map.fetch(json, key) do
        {:ok, value} -> Map.put(record, name, read(codec, value))
        :error -> Map.put(record, name, nil)
      end
    end)
  end

  @doc false
  def __write__(record, fields) do
    Enum.reduce(fields, record.extra, fn {name, key, codec}, json ->
      case Map.fetch!(record, name) do
        nil -> json
        value -> Map.put(json, key, write(codec, value))
      end
    end)
  end

  defp read(:value, value), do: value
  defp read({:list, codec}, values) when is_list(values), do: Enum.map(values, &read(codec, &1))

  defp read({:map, codec}, values) when is_map(values),
    do: Map.new(values, fn {key, value} -> {key, read(codec, value)} end)

  defp read(module, value) when is_atom(module) and is_map(value), do: module.from_json(value)
  # A value of another shape than the schema gives is kept as it is, for the runner to report.
  defp read(_codec, value), do: value

  defp write(:value, value), do: value
  defp write({:list, codec}, values) when is_list(values), do: Enum.map(values, &write(codec, &1))

  defp write({:map, codec}, values) when is_map(values),
    do: Map.new(values, fn {key, value} -> {key, write(codec, value)} end)

  defp write(module, %module{} = record), do: module.to_json(record)
  defp write(_codec, value), do: value
end
