defmodule Projections.Testing.ExtractionItem do
  @moduledoc false
  # An extraction's item checked against the extraction schema's structure, as the harness reads one: the fields its
  # kind needs, no other, and each one's shape.

  import Projections.Testing.Extraction, only: [malformed: 1]

  # The largest number JSON may hold in an extraction: JavaScript's safe integers, as the schema's `$defs/number` bounds.
  @max_safe 9_007_199_254_740_991
  @item_fields ~w(label labelFormat labelParts data previousIds evidence confidence)
  @needs %{"entities" => ~w(id kind), "relationships" => ~w(id kind from to)}
  @label_formats ~w(code text)
  @confidence ~w(authoritative derived inferred)

  defp text?(value), do: is_binary(value) and String.trim(value) != ""

  defp unique_texts?(value),
    do: is_list(value) and Enum.all?(value, &text?/1) and Enum.uniq(value) == value

  defp position?(value),
    do: is_number(value) and value >= 1 and value <= @max_safe and trunc(value) == value

  @doc false
  @spec check!(term(), String.t(), String.t()) :: :ok
  def check!(item, field, at) do
    unless is_map(item), do: malformed("#{at} must be an object")
    needs = @needs[field]

    for name <- needs,
        not text?(item[name]),
        do: malformed("#{at}/#{name} must be a nonblank string")

    case Enum.sort(Map.keys(item) -- (needs ++ @item_fields)) do
      [unknown | _] -> malformed("#{at} has no field #{unknown}")
      [] -> :ok
    end

    # An entity always has a label; a relationship has one when it has labelParts (extraction/v0's dependentRequired).
    if (field == "entities" or Map.has_key?(item, "label") or Map.has_key?(item, "labelParts")) and
         not is_binary(item["label"]),
       do: malformed("#{at}/label must be a string")

    if Map.has_key?(item, "labelFormat") and item["labelFormat"] not in @label_formats,
      do: malformed("#{at}/labelFormat must be code or text")

    if Map.has_key?(item, "labelParts") and not label_parts?(item["labelParts"]),
      do: malformed("#{at}/labelParts must be runs of text, each with its format")

    # As the Engine reads an extraction: the runs' texts join exactly to the label.
    if Map.has_key?(item, "labelParts") and
         Enum.map_join(item["labelParts"], & &1["text"]) != item["label"],
       do: malformed("#{at}/labelParts must join exactly to the label")

    if Map.has_key?(item, "data") and not is_map(item["data"]),
      do: malformed("#{at}/data must be an object")

    if Map.has_key?(item, "previousIds") and not unique_texts?(item["previousIds"]),
      do: malformed("#{at}/previousIds must be distinct nonblank strings")

    if Map.has_key?(item, "evidence"), do: check_evidence(item["evidence"], "#{at}/evidence")

    if Map.has_key?(item, "confidence") and item["confidence"] not in @confidence,
      do: malformed("#{at}/confidence must be one of #{Enum.join(@confidence, ", ")}")
  end

  defp label_parts?(parts) do
    is_list(parts) and parts != [] and
      Enum.all?(parts, fn part ->
        is_map(part) and Enum.sort(Map.keys(part)) == ["format", "text"] and
          is_binary(part["text"]) and part["text"] != "" and
          part["format"] in @label_formats
      end)
  end

  defp check_evidence(evidence, at) do
    unless is_list(evidence), do: malformed("#{at} must be an array")

    evidence
    |> Enum.with_index()
    |> Enum.each(fn {each, index} ->
      where = "#{at}/#{index}"

      unless is_map(each) and Map.keys(each) -- ["kind", "source", "location"] == [] and
               text?(each["kind"]) and text?(each["source"]) do
        malformed(
          "#{where} must be an object with a kind and a source, and nothing else but a location"
        )
      end

      if Map.has_key?(each, "location") and not location?(each["location"]) do
        malformed("#{where}/location must be an object with a line, and a column, from 1")
      end
    end)
  end

  defp location?(location) do
    is_map(location) and Map.keys(location) -- ["line", "column"] == [] and
      position?(location["line"]) and
      (not Map.has_key?(location, "column") or position?(location["column"]))
  end
end
