defmodule Projections.Phoenix.Options do
  @moduledoc """
  The built-in's inputs, read once from the definition (`read/1`) into the typed options a
  composition is built from: the only module that reads `inputs`, so each stage gets its part when
  it's created, never while it runs.

    * `router`: `inputs.router`, the router files to read, at least one, the part
      `Projections.Phoenix.files/1` takes; `nil` finds every application's. Each is a path in the
      project: the files stage checks each as the subject by its normalized path
      (`Projections.Elixir.Paths.normalize/1`), and one that leaves the project is an invalid input.
  """

  alias Projections.Elixir.Paths
  alias Projections.Extractor

  defstruct router: nil

  @type t :: %__MODULE__{router: [String.t()] | nil}

  @doc """
  The built-in's inputs, read from the definition `request` names, or from `inputs` (a map),
  failing as the built-in does on an invalid one (`Projections.Extractor.fail/2`).
  """
  @spec read(Projections.Request.t() | map()) :: t()
  def read(%Projections.Request{} = request),
    do: request |> Projections.Request.inputs() |> read()

  def read(inputs) when is_map(inputs) do
    router =
      case Map.fetch(inputs, "router") do
        :error -> nil
        {:ok, path} when is_binary(path) -> [path]
        {:ok, value} when is_list(value) -> value
        {:ok, _value} -> invalid_router("inputs.router must be an array")
      end

    if router, do: check_router!(router)
    %__MODULE__{router: router}
  end

  @doc false
  # That `router` names at least one router file, each a nonempty string without NULs inside the project, as
  # `inputs.router` must (a single file as a list of one); the files stage checks it so too.
  @spec check_router!([String.t()]) :: :ok
  def check_router!(router) do
    Enum.each(router, fn
      path when is_binary(path) ->
        if Projections.Phoenix.Syntax.trim(path) == "" or String.contains?(path, <<0>>),
          do: invalid_router("inputs.router must be a nonempty string without NULs")

      _ ->
        invalid_router("inputs.router must be a nonempty string")
    end)

    if router == [], do: invalid_router("inputs.router must name at least one router file")

    Enum.each(router, fn path ->
      if Paths.normalize(path) == {:error, :outside_project},
        do: invalid_router("inputs.router must stay inside the project, and `#{path}` leaves it")
    end)
  end

  defp invalid_router(why) do
    Extractor.fail(
      "inputs.router doesn't name router files: name each router to read, such as lib/shop_web/router.ex, or leave it out to find them",
      why
    )
  end
end
