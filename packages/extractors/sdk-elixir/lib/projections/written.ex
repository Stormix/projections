defmodule Projections.Written do
  @moduledoc """
  A declaration's written form (`api/v0`'s `data.written`, docs/design/signature-pieces.md),
  built a fragment at a time, so `signature/1` and `fragments/1` come from the same calls and
  always agree: its text as its language writes it, as ordered fragments that join to exactly
  `data.signature`. A written form is a value: `push/3` returns a new one.

      written =
        Projections.Written.new()
        |> Projections.Written.push("def ", kind: "keyword")
        |> Projections.Written.push("run", kind: "name")
        |> Projections.Written.push("(request)", of: "/signatures/0/parameters")

      Projections.Written.signature(written)
      #=> "def run(request)"
  """

  alias Projections.Domains.Api.WrittenFragment

  defstruct fragments: []

  @type t :: %__MODULE__{fragments: [WrittenFragment.t()]}

  @doc "An empty written form."
  @spec new() :: t()
  def new, do: %__MODULE__{}

  @doc """
  Appends `text`, belonging to the `contract` structure `of:` (a JSON Pointer) and of kind
  `kind:` (`keyword`, `name`, `type` …), either absent for none. Empty text appends nothing.
  """
  @spec push(t(), String.t(), keyword()) :: t()
  def push(%__MODULE__{} = written, text, opts \\ []) when is_binary(text) do
    if text == "" do
      written
    else
      fragment = %WrittenFragment{text: text, of: opts[:of], kind: opts[:kind]}
      %{written | fragments: [fragment | written.fragments]}
    end
  end

  @doc "The declaration's text: the fragments' texts joined, `data.signature`."
  @spec signature(t()) :: String.t()
  def signature(%__MODULE__{} = written), do: text(fragments(written))

  @doc "The fragments so far, in order: `data.written`."
  @spec fragments(t()) :: [WrittenFragment.t()]
  def fragments(%__MODULE__{fragments: fragments}), do: Enum.reverse(fragments)

  @doc """
  A written form's text: every fragment's joined, or, given a structure's JSON Pointer `of`, only
  the fragments that belong to it (whose `of` is that pointer or one inside it). The fragments are
  `Projections.Domains.Api.WrittenFragment` records or maps with the protocol's keys.
  """
  @spec text([WrittenFragment.t() | map()], String.t() | nil) :: String.t()
  def text(fragments, of \\ nil) when is_list(fragments) do
    fragments
    |> Enum.filter(&(of == nil or belongs_to?(field(&1, :of), of)))
    |> Enum.map_join(&field(&1, :text))
  end

  defp field(%WrittenFragment{} = fragment, name), do: Map.fetch!(fragment, name)
  defp field(%{} = fragment, name), do: fragment[Atom.to_string(name)]

  defp belongs_to?(nil, _structure), do: false

  defp belongs_to?(of, structure),
    do: of == structure or String.starts_with?(of, structure <> "/")
end
