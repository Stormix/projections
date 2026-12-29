defmodule Projections.Ecto.Dsl do
  @moduledoc """
  The schema DSL a `Projections.Ecto.Reader` reads schema blocks with: each macro by its name.
  `ecto/0` is `Ecto.Schema`'s own; a team's field macros are macros of its own beside them.

  A macro is a function of the reader, the schema being read, the `Projections.Ecto.Invocation`
  and the `Projections.Ecto.Within` it is read in, returning the reader and the schema after it:

      dsl =
        Projections.Ecto.Dsl.define(Projections.Ecto.Dsl.ecto(), "soft_delete", fn reader, schema, call, within ->
          case Projections.Ecto.Reader.expand(reader, schema, call.statement, "field :deleted_at, :utc_datetime", within) do
            {:ok, read} -> read
            {:error, _} -> {reader, Projections.Ecto.Schema.unread(schema, call.statement)}
          end
        end)

  A macro the DSL doesn't have is a condition or another library's macro
  (`Projections.Ecto.Reader.unknown/4`).
  """

  alias Projections.Ecto.{Invocation, Reader, Within}

  defstruct macros: %{}

  @typedoc "How a macro reads an invocation into the schema being read."
  @type macro ::
          (Reader.t(), Projections.Ecto.Schema.t(), Invocation.t(), Within.t() ->
             {Reader.t(), Projections.Ecto.Schema.t()})

  @type t :: %__MODULE__{macros: %{String.t() => macro()}}

  # `Ecto.Schema`'s association and embed macros.
  @associations ~w(belongs_to has_one has_many many_to_many embeds_one embeds_many)

  @doc "`Ecto.Schema`'s DSL: `field`, `timestamps`, the associations and the embeds."
  @spec ecto() :: t()
  def ecto do
    dsl =
      %__MODULE__{}
      |> define("field", &Reader.field/4)
      |> define("timestamps", &Reader.timestamps/4)

    Enum.reduce(@associations, dsl, fn name, dsl ->
      define(dsl, name, fn reader, schema, call, within ->
        Reader.association(reader, schema, call, within, name)
      end)
    end)
  end

  @doc "The DSL with the macro `name`, replacing any it had."
  @spec define(t(), String.t(), macro()) :: t()
  def define(%__MODULE__{macros: macros} = dsl, name, read) when is_function(read, 4),
    do: %{dsl | macros: Map.put(macros, name, read)}

  @doc "The DSL without the macro `name`, so its uses are listed as unread (or, with a block, read as a condition's)."
  @spec remove(t(), String.t()) :: t()
  def remove(%__MODULE__{macros: macros} = dsl, name),
    do: %{dsl | macros: Map.delete(macros, name)}

  @doc "The macro `name`, if the DSL has it."
  @spec get(t(), String.t()) :: macro() | nil
  def get(%__MODULE__{macros: macros}, name), do: Map.get(macros, name)

  @doc "The names of its macros, in byte order."
  @spec names(t()) :: [String.t()]
  def names(%__MODULE__{macros: macros}), do: macros |> Map.keys() |> Enum.sort()
end
