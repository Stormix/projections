defmodule Projections.Normalization do
  @moduledoc false
  # An extraction checked and normalized as the runner reads it: its items listed (or keyed by ID), each with an ID and
  # the fields its kind needs, no ID shared, in order of ID's UTF-16 code units, its schema a domain schema, and only the
  # fields an extraction has, null ones left out. Every SDK checks the same and says it in the same words.

  alias Projections.{Contract, Words}

  # An extraction's optional fields, besides its entities and relationships.
  @optional ~w(metadata missingInputs presence presentation vocabularies volatile)
  # The extraction's fields as an Elixir map or keyword list may name them, in snake_case.
  @snake %{"missing_inputs" => "missingInputs", "protocol_version" => "protocolVersion"}
  @required %{
    "entities" => {["kind", "label"], "entity"},
    "relationships" => {["kind", "from", "to"], "relationship"}
  }

  @doc false
  @spec normalize(term()) :: map()
  def normalize(given) do
    fields = fields(given)

    schema =
      case Projections.JSON.to_term(Map.get(fields, "schema")) do
        nil -> Contract.default_schema()
        given -> given
      end

    unless is_binary(schema) and String.contains?(schema, "/") do
      raise ArgumentError,
            Words.say(:schema_not_domain,
              defaultSchema: Words.quoted(Contract.default_schema()),
              schema: Words.quoted(schema)
            )
    end

    document = %{
      "protocolVersion" => Contract.protocol_version(),
      "schema" => schema,
      "entities" => items(Map.get(fields, "entities", []), "entities"),
      "relationships" => items(Map.get(fields, "relationships", []), "relationships")
    }

    check_unique(document["entities"] ++ document["relationships"])

    fields
    |> Map.drop(["schema", "entities", "relationships", "protocolVersion"])
    |> Enum.sort()
    |> Enum.reduce(document, fn {name, value}, document ->
      unless name in @optional do
        raise ArgumentError,
              Words.say(:extraction_unknown_field,
                field: Words.quoted(name),
                fields: Enum.join(@optional, ", ")
              )
      end

      if value == nil,
        do: document,
        else: Map.put(document, name, Projections.JSON.to_term(value))
    end)
  end

  # The extraction's fields as a map with string keys: from a map or keyword list (with string or atom keys) or a
  # record, its values as JSON terms (records written as JSON, atoms as strings).
  defp fields(%Projections.Schema.Extraction{} = extraction),
    do: fields(Projections.Schema.Extraction.to_json(extraction))

  defp fields(given) when is_list(given) do
    if Keyword.keyword?(given),
      do: given |> unique_fields(given) |> Map.new() |> fields(),
      else:
        raise(
          ArgumentError,
          "An extraction is a map or keyword list of its fields, not #{inspect(given)}"
        )
  end

  defp fields(given) when is_map(given) and not is_struct(given) do
    given
    |> Enum.map(fn {name, value} ->
      name = if is_atom(name), do: Atom.to_string(name), else: name
      {Map.get(@snake, name, name), value}
    end)
    |> unique_fields(given)
    |> Map.new()
  end

  defp fields(given),
    do:
      raise(
        ArgumentError,
        "An extraction is a map or keyword list of its fields, not #{inspect(given)}"
      )

  # The fields, when no two name the same protocol field (`:entities` and `"entities"`, or `:missing_inputs` and
  # `"missingInputs"`), which would keep one and drop the other.
  defp unique_fields(fields, given) do
    case fields
         |> Enum.map(&elem(&1, 0))
         |> Enum.frequencies()
         |> Enum.find(&(elem(&1, 1) > 1)) do
      nil ->
        fields

      {name, _} ->
        raise ArgumentError, "The extraction #{inspect(given)} gives its #{name} field twice"
    end
  end

  defp items(items, field) when is_map(items) and not is_struct(items) do
    items
    |> Enum.sort_by(fn {key, _item} -> key end)
    |> Enum.map(fn {key, item} ->
      key = if is_atom(key), do: Atom.to_string(key), else: key
      item = object(item, field, Words.quoted(key))

      case Map.fetch(item, "id") do
        {:ok, id} when id != key ->
          raise ArgumentError,
                Words.say(:item_key_mismatch,
                  field: field,
                  key: Words.quoted(key),
                  id: Words.quoted(id)
                )

        _ ->
          Map.put(item, "id", key)
      end
    end)
    |> checked(field)
  end

  defp items(items, field) when is_list(items) do
    items
    |> Enum.with_index()
    |> Enum.map(fn {item, index} ->
      item = object(item, field, index)

      unless Map.has_key?(item, "id"),
        do: raise(ArgumentError, Words.say(:item_no_id, field: field, index: index))

      item
    end)
    |> checked(field)
  end

  defp items(items, field),
    do:
      raise(
        ArgumentError,
        Words.say(:items_not_collection, field: field, kind: Words.described(items))
      )

  # An item as a JSON object, or the shared error naming it at `key` and what it is instead.
  defp object(item, field, key) do
    case Projections.JSON.to_term(item) do
      object when is_map(object) ->
        object

      _ ->
        raise ArgumentError,
              Words.say(:item_not_object, field: field, key: key, kind: Words.described(item))
    end
  end

  defp checked(listed, field) do
    {required, singular} = Map.fetch!(@required, field)

    for item <- listed do
      id = item["id"]

      unless is_binary(id) and id != "" do
        raise ArgumentError,
              Words.say(:item_id_not_string,
                item: String.capitalize(Words.article(singular)),
                id: Words.quoted(id)
              )
      end

      for name <- required, not is_binary(item[name]) do
        raise ArgumentError,
              Words.say(:item_needs_field, item: singular, id: Words.quoted(id), field: name)
      end
    end

    Enum.sort_by(listed, &utf16(&1["id"]))
  end

  @doc false
  # The Engine's order of IDs: their UTF-16 code units, which big-endian UTF-16 bytes compare in.
  @spec utf16(String.t()) :: binary()
  def utf16(text), do: :unicode.characters_to_binary(text, :utf8, {:utf16, :big})

  defp check_unique(items) do
    Enum.reduce(items, %{}, fn item, seen ->
      id = item["id"]

      case seen do
        %{^id => first} ->
          raise ArgumentError,
                Words.say(:duplicate_id,
                  id: Words.quoted(id),
                  first: named(first),
                  second: named(item)
                )

        _ ->
          Map.put(seen, id, item)
      end
    end)
  end

  # An item as a duplicate ID's message names it, as the Engine does: its label (a relationship without one, its
  # endpoints), and where its first evidence is.
  defp named(item) do
    name =
      if item["label"] == nil and Map.has_key?(item, "from") do
        "#{Words.quoted(item["from"])} \u2192 #{Words.quoted(item["to"])}"
      else
        Words.quoted(item["label"])
      end

    # Evidence is the runner's to check: a malformed one names nothing, rather than failing here.
    case item["evidence"] do
      [%{"source" => source} = first | _] when is_binary(source) ->
        line =
          case first["location"] do
            %{"line" => line} when is_integer(line) -> ":#{line}"
            # A whole number written as `3.0` is line 3, as the Engine reads it.
            %{"line" => line} when is_float(line) and line == trunc(line) -> ":#{trunc(line)}"
            _ -> ""
          end

        "#{name} (#{source}#{line})"

      _ ->
        name
    end
  end
end
