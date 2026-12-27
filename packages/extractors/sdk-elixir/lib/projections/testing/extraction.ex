defmodule Projections.Testing.Extraction do
  @moduledoc false
  # An extraction checked against the extraction schema's structure, as the harness reads one: its fields, closed, and
  # its items'. The names of domain schemas and vocabularies, and their rules, are the Engine's to check.

  alias Projections.{CanonicalJSON, Contract}

  # The deepest an extraction's JSON nests, counted from the document as depth zero, as the TypeScript harness allows.
  @max_depth 50
  # The largest number JSON may hold in an extraction: JavaScript's safe integers, as the schema's `$defs/number` bounds.
  @max_safe 9_007_199_254_740_991
  @document_fields ~w(protocolVersion schema vocabularies entities relationships volatile presentation missingInputs presence metadata)

  @doc false
  @spec malformed(String.t()) :: no_return()
  def malformed(where),
    do: raise(Projections.Testing.PreservationError, "Extraction is not well formed: #{where}")

  @doc false
  @spec check!(term()) :: :ok
  def check!(document) do
    unless is_map(document), do: malformed("an extraction is an object")
    CanonicalJSON.encode!(document)
    depth!(document, 0)

    case Enum.sort(Map.keys(document) -- @document_fields) do
      [unknown | _] -> malformed("an extraction has no field #{unknown}")
      [] -> :ok
    end

    if document["protocolVersion"] != Contract.protocol_version(),
      do: malformed("/protocolVersion must be #{Contract.protocol_version()}")

    unless is_binary(document["schema"]) and String.contains?(document["schema"], "/"),
      do: malformed("/schema must name a domain schema")

    for field <- ["entities", "relationships"] do
      unless is_list(document[field]), do: malformed("/#{field} must be an array")

      document[field]
      |> Enum.with_index()
      |> Enum.each(fn {item, index} ->
        Projections.Testing.ExtractionItem.check!(item, field, "/#{field}/#{index}")
      end)
    end

    check_optional(document)
    check_numbers(document, "")
  end

  defp depth!(_value, depth) when depth > @max_depth,
    do: malformed("its JSON nests deeper than #{@max_depth} levels")

  defp depth!(value, depth) when is_map(value),
    do: Enum.each(value, fn {_key, child} -> depth!(child, depth + 1) end)

  defp depth!(value, depth) when is_list(value), do: Enum.each(value, &depth!(&1, depth + 1))
  defp depth!(_value, _depth), do: :ok

  defp text?(value), do: is_binary(value) and String.trim(value) != ""

  defp unique_texts?(value),
    do: is_list(value) and Enum.all?(value, &text?/1) and Enum.uniq(value) == value

  defp check_optional(document) do
    if Map.has_key?(document, "vocabularies") and not unique_texts?(document["vocabularies"]),
      do: malformed("/vocabularies must be distinct vocabulary names")

    for field <- ["volatile", "presentation"],
        Map.has_key?(document, field),
        not (is_list(document[field]) and Enum.all?(document[field], &is_map/1)) do
      malformed("/#{field} must be an array of objects")
    end

    if Map.has_key?(document, "missingInputs") and not unique_texts?(document["missingInputs"]),
      do: malformed("/missingInputs must be distinct nonblank paths")

    if Map.has_key?(document, "metadata") and not is_map(document["metadata"]),
      do: malformed("/metadata must be an object")

    presence = document["presence"]

    if Map.has_key?(document, "presence") and presence not in ["present", "absent"],
      do: malformed("/presence must be present or absent")

    if presence == "absent" and
         (document["entities"] != [] or document["relationships"] != [] or
            document["missingInputs"] in [nil, []]),
       do:
         malformed(
           "an absent extraction has no items, and names what is missing in /missingInputs"
         )
  end

  defp check_numbers(value, at) when is_number(value) and abs(value) > @max_safe,
    do: malformed("#{at} is a number beyond ±#{@max_safe}")

  defp check_numbers(value, at) when is_map(value),
    do: Enum.each(value, fn {key, child} -> check_numbers(child, "#{at}/#{key}") end)

  defp check_numbers(value, at) when is_list(value),
    do:
      value
      |> Enum.with_index()
      |> Enum.each(fn {child, index} -> check_numbers(child, "#{at}/#{index}") end)

  defp check_numbers(_value, _at), do: :ok
end
