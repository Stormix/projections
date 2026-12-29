defmodule Projections.Testing.Preservation do
  @moduledoc """
  The check for an extension, a pipeline composed on top of a built-in's: it preserves every item
  the built-in draws, unchanged, keeps its schema, and draws the same extraction when run again.
  `compose/3` returns both extractions and the items the extension adds, for its own assertions.
  """

  alias Projections.{CanonicalJSON, Normalization, Words}
  alias Projections.Testing.PreservationError

  defstruct [:built_in, :extraction, :added]

  @typedoc "What `compose/3` returns: both extractions, checked and in ID order, and the IDs the extension adds."
  @type t :: %__MODULE__{built_in: map(), extraction: map(), added: [String.t()]}

  @doc """
  Runs `built_in` once and `extend` twice, each a function that runs a fresh analysis and pipeline
  and returns its extraction (a JSON map, as `Projections.Request.finish/2` makes one), and checks
  the extension preserves the built-in, raising `Projections.Testing.PreservationError` in the
  words every SDK says when it doesn't. `equivalent:` is a documented built-in-specific exception to
  exact preservation, if any: whether an item the extension changed still counts as the built-in's.
  """
  @spec compose((-> map()), (-> map()), keyword()) :: t()
  def compose(built_in, extend, options \\ []) do
    equivalent = Keyword.get(options, :equivalent)
    before = normalized(built_in.())
    drawn = Projections.JSON.to_term(extend.())

    if not is_map(drawn) or before["schema"] != drawn["schema"],
      do: fail(Words.say(:extension_changed_schema))

    extended = normalized(drawn)
    repeated = normalized(extend.())

    if CanonicalJSON.encode!(extended) != CanonicalJSON.encode!(repeated),
      do: fail(Words.say(:extension_not_deterministic))

    Enum.each(["entities", "relationships"], &preserved!(before[&1], extended[&1], equivalent))
    existing = MapSet.new(before["entities"] ++ before["relationships"], & &1["id"])

    added =
      (extended["entities"] ++ extended["relationships"])
      |> Enum.map(& &1["id"])
      |> Enum.reject(&MapSet.member?(existing, &1))
      |> Enum.sort_by(&Normalization.utf16/1)

    %__MODULE__{built_in: before, extraction: extended, added: added}
  end

  # Every item of the built-in's, `before`, among the extension's, `extended`, unchanged.
  defp preserved!(before, extended, equivalent) do
    by_id = Map.new(extended, &{&1["id"], &1})

    for item <- before do
      case Map.fetch(by_id, item["id"]) do
        :error ->
          fail(Words.say(:extension_lost_item, id: item["id"]))

        {:ok, found} ->
          unless same?(item, found, equivalent),
            do: fail(Words.say(:extension_changed_item, id: item["id"]))
      end
    end
  end

  defp same?(old, new, equivalent),
    do:
      CanonicalJSON.encode!(old) == CanonicalJSON.encode!(new) or
        (equivalent != nil and equivalent.(old, new) == true)

  defp fail(message), do: raise(PreservationError, message)

  # `document` checked as an extraction (Projections.Testing.Extraction) as Request.write/3 writes it, with its exact
  # numbers, its items in ID order.
  defp normalized(document) do
    document = document |> Projections.JSON.to_term() |> Projections.ExactNumbers.written()
    Projections.Testing.Extraction.check!(document)

    sorted =
      Map.new(
        ["entities", "relationships"],
        &{&1, Enum.sort_by(document[&1], fn item -> Normalization.utf16(item["id"]) end)}
      )

    normalized = Map.merge(document, sorted)
    items = normalized["entities"] ++ normalized["relationships"]
    ids = MapSet.new(items, & &1["id"])

    if MapSet.size(ids) != length(items),
      do:
        Projections.Testing.Extraction.malformed(
          "two items have the id #{Words.quoted(duplicate(items))}"
        )

    check_previous_ids(normalized, ids)
    drawn = MapSet.new(normalized["entities"], & &1["id"])

    for edge <- normalized["relationships"],
        not (MapSet.member?(drawn, edge["from"]) and MapSet.member?(drawn, edge["to"])) do
      fail("Relationship #{edge["id"]} has an endpoint not drawn by the extraction")
    end

    normalized
  end

  defp duplicate(items) do
    items
    |> Enum.map(& &1["id"])
    |> Enum.frequencies()
    |> Enum.find_value(fn {id, count} -> if count > 1, do: id end)
  end

  # A previous ID claims an item's past: none may still be an item's, or be claimed by an entity and a relationship.
  defp check_previous_ids(normalized, ids) do
    Enum.reduce(["entities", "relationships"], %{}, fn field, claims ->
      for item <- normalized[field], previous <- item["previousIds"] || [], reduce: claims do
        claims ->
          claimed = Map.get(claims, previous)

          if MapSet.member?(ids, previous) or (claimed != nil and claimed != field),
            do: fail(Words.say(:extension_ambiguous_previous_id, id: Words.quoted(previous)))

          Map.put(claims, previous, field)
      end
    end)
  end
end

defmodule Projections.Testing.PreservationError do
  @moduledoc """
  An extension that doesn't preserve its built-in (`Projections.Testing.Preservation.compose/3`):
  the message says which item it lost or changed, or that it changed the schema or isn't
  deterministic, in the words every SDK says.
  """
  defexception [:message]
end
