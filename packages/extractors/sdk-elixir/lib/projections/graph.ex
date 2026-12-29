defmodule Projections.Namespace do
  @moduledoc """
  An extractor's prefix for the IDs it adds (`<namespace>:<key>`); a built-in reserves its own, so
  a team's stages add items beside its items, never among them.
  """

  @enforce_keys [:name]
  defstruct [:name]

  @type t :: %__MODULE__{name: String.t()}

  # A namespace or a stage's own name: lowercase words joined by hyphens, starting with a letter (`soft-delete`).
  @name ~r/\A[a-z][a-z0-9]*(?:-[a-z0-9]+)*\z/

  @doc false
  def name?(name), do: is_binary(name) and name =~ @name

  @doc """
  The namespace `name`; raises `ArgumentError` when it isn't lowercase words joined by hyphens, or
  is one of `reserved`.
  """
  @spec new(String.t(), [String.t()]) :: t()
  def new(name, reserved \\ []) do
    unless name?(name),
      do: raise(ArgumentError, "Invalid namespace #{Projections.Words.quoted(name)}")

    if name in reserved,
      do:
        raise(
          ArgumentError,
          "Namespace #{Projections.Words.quoted(name)} is reserved by the built-in"
        )

    %__MODULE__{name: name}
  end

  @doc "The ID `<namespace>:<key>`; raises `ArgumentError` on an empty key."
  @spec id(t(), String.t()) :: String.t()
  def id(%__MODULE__{name: name}, key) do
    unless is_binary(key) and key != "",
      do: raise(ArgumentError, "Namespace #{name} needs a nonempty key")

    "#{name}:#{key}"
  end
end

defmodule Projections.Graph do
  @moduledoc """
  An extraction's items as stages add them, kept once by ID and returned in ID order. A node is a
  map with an `"id"` (`<namespace>:<key>`, stable across revisions), `"kind"`, `"label"` and
  optionally `"labelFormat"`, `"labelParts"`, `"data"` (a JSON object of facts about the item
  itself), `"evidence"`, `"confidence"` and `"previousIds"`; an edge has a `"kind"`, `"from"`,
  `"to"` and optionally an `"id"` (else `kind:from->to`) and the rest. A graph is a value: each
  function returns a new one.
  """

  alias Projections.{CanonicalJSON, Namespace, Normalization}

  defstruct reserved: [], nodes: %{}, edges: %{}

  @type t :: %__MODULE__{
          reserved: [String.t()],
          nodes: %{String.t() => map()},
          edges: %{String.t() => map()}
        }

  @entity_fields ~w(id kind label labelFormat labelParts data evidence confidence previousIds)
  @relationship_fields ~w(kind from to label labelFormat labelParts data evidence confidence previousIds)

  @doc "An empty graph whose `reserved` namespaces are the extractor's own."
  @spec new([String.t()]) :: t()
  def new(reserved \\ []), do: %__MODULE__{reserved: reserved}

  @doc "A relationship's ID unless it gives one: `kind:from->to`, as every SDK derives it."
  @spec relationship_id(String.t(), String.t(), String.t()) :: String.t()
  def relationship_id(kind, from, to), do: "#{kind}:#{from}->#{to}"

  @doc """
  Adds an entity in a namespace the extractor doesn't reserve, as a team's stage does; raises
  `ArgumentError` on a reserved one.
  """
  @spec draw(t(), map()) :: t()
  def draw(%__MODULE__{} = graph, node) do
    node = Projections.JSON.to_term(node)

    case is_map(node) && node["id"] do
      id when is_binary(id) ->
        case String.split(id, ":", parts: 2) do
          [namespace, key] -> namespace |> Namespace.new(graph.reserved) |> Namespace.id(key)
          [_] -> raise ArgumentError, "Node #{Projections.Words.quoted(id)} needs a namespace"
        end

      other ->
        raise ArgumentError, "Node #{Projections.Words.quoted(other)} needs a namespace"
    end

    entity(graph, node)
  end

  @doc """
  Adds an entity in any namespace, reserved ones included: what the extractor's own stages use. An
  entity added again keeps the first.
  """
  @spec entity(t(), map()) :: t()
  def entity(%__MODULE__{} = graph, node) do
    node = Projections.JSON.to_term(node)

    unless is_map(node) and nonempty?(node["id"]) and nonempty?(node["kind"]) and
             is_binary(node["label"]) do
      raise ArgumentError, "A node needs an id, kind and label"
    end

    checked_data!(node["data"])
    id = node["id"]

    if Map.has_key?(graph.edges, id),
      do: raise(ArgumentError, "Entity and relationship share ID #{Projections.Words.quoted(id)}")

    kept = for field <- @entity_fields, node[field] != nil, into: %{}, do: {field, node[field]}
    %{graph | nodes: Map.put_new(graph.nodes, id, kept)}
  end

  @doc "Adds a relationship; its ID is `kind:from->to` unless the edge gives one."
  @spec connect(t(), map()) :: t()
  def connect(%__MODULE__{} = graph, edge) do
    edge = Projections.JSON.to_term(edge)

    unless is_map(edge) and Enum.all?(~w(kind from to), &nonempty?(edge[&1])) do
      raise ArgumentError, "An edge needs a kind and both endpoints"
    end

    id = Map.get(edge, "id") || relationship_id(edge["kind"], edge["from"], edge["to"])
    unless nonempty?(id), do: raise(ArgumentError, "A relationship needs a nonempty ID")
    checked_data!(edge["data"])

    if Map.has_key?(graph.nodes, id),
      do: raise(ArgumentError, "Entity and relationship share ID #{Projections.Words.quoted(id)}")

    case Map.fetch(graph.edges, id) do
      {:ok, existing} ->
        if Enum.any?(~w(kind from to), &(existing[&1] != edge[&1])) do
          raise ArgumentError,
                "Relationship ID #{Projections.Words.quoted(id)} identifies different endpoints or kinds"
        end

        graph

      :error ->
        kept =
          for field <- @relationship_fields,
              edge[field] != nil,
              into: %{"id" => id},
              do: {field, edge[field]}

        %{graph | edges: Map.put(graph.edges, id, kept)}
    end
  end

  @doc "Its entities, in ID order."
  @spec entities(t()) :: [map()]
  def entities(%__MODULE__{nodes: nodes}),
    do: nodes |> Map.values() |> Enum.sort_by(&Normalization.utf16(&1["id"]))

  @doc "Its relationships, in ID order."
  @spec relationships(t()) :: [map()]
  def relationships(%__MODULE__{edges: edges}),
    do: edges |> Map.values() |> Enum.sort_by(&Normalization.utf16(&1["id"]))

  defp nonempty?(value), do: is_binary(value) and String.trim(value) != ""

  defp checked_data!(nil), do: :ok

  defp checked_data!(data) do
    unless is_map(data), do: raise(ArgumentError, "Item data must be a JSON object")

    # As Request.write/3 writes it, with its exact numbers ("Exact numbers" in the extractions contract).
    CanonicalJSON.encode!(Projections.ExactNumbers.fields(data))
    :ok
  end
end
