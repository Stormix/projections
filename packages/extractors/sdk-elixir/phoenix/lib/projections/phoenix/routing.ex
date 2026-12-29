defmodule Projections.Phoenix.Routing do
  @moduledoc """
  What the stages share: the request for the revision they read, each router file, the router
  modules they define (with the file each is in) and the entities and metadata they draw.

    * `files`: each router file (`Projections.Phoenix.RouterFile`), by the files stage;
    * `routers`: each router module the files define and the path of its file, `{path, router}`, by
      the evaluate stage;
    * `entities`: the extraction's entities, by the entities stage;
    * `metadata`: more metadata of the extraction, beside its framework, routers, unresolved count
      and limitations;
    * `missing_inputs`: the declared router files the revision lacks.
  """

  alias Projections.{Extractor, Request}
  alias Projections.Elixir.Paths
  alias Projections.Phoenix.{Build, Dsl, Options, Router, RouterFile}

  @enforce_keys [:request]
  defstruct request: nil, files: [], routers: [], entities: [], metadata: %{}, missing_inputs: []

  @type t :: %__MODULE__{
          request: Request.t(),
          files: [RouterFile.t()],
          routers: [{String.t(), Router.t()}],
          entities: [map()],
          metadata: map(),
          missing_inputs: [String.t()]
        }

  @doc "What stages start from for the revision `request` examines."
  @spec new(Request.t()) :: t()
  def new(%Request{} = request), do: %__MODULE__{request: request}

  @doc """
  The files stage: each router file `router` selects (`Projections.Phoenix.Options`' `router`), or
  every application's when it's `nil`, and its source.
  """
  @spec read_files(t(), [String.t()] | nil) :: t()
  def read_files(%__MODULE__{request: request} = routing, router) do
    {paths, routing} = router_files(routing, router)

    files = Enum.map(paths, &%RouterFile{path: &1, source: read!(request, &1)})

    %{routing | files: routing.files ++ files}
  end

  # The router file at `path`, failing with what to do when it can't be read as one, as the Rust built-in failed: one the
  # runner's copy with no links in it leaves out (a link, or a file below one) isn't a regular file.
  defp read!(request, path) do
    if left_out?(request, path), do: unreadable(path, "Not a regular file: #{path}")
    Request.read_text!(request, path)
  rescue
    error in [Projections.ExtractorInputError] -> unreadable(path, Exception.message(error))
  end

  # Whether `path`, one of the revision's files, is missing from the runner's copy with no links in it.
  defp left_out?(request, path) do
    case Request.repository(request)["linkFree"] do
      %{"root" => root} when is_binary(root) ->
        relative = Request.repository_path(request, path)
        File.lstat(Path.join([root | String.split(relative, "/")])) == {:error, :enoent}

      _other ->
        false
    end
  end

  defp unreadable(path, why) do
    Extractor.fail(
      "A router file can't be read: save it as UTF-8, at most 32 MiB, or name the routers to read with inputs.router",
      %{message: why, path: path}
    )
  end

  # The router files to read: those `router` selects that the revision has, or every application's.
  defp router_files(%__MODULE__{request: request} = routing, nil) do
    found =
      request
      |> Request.files()
      |> Enum.filter(
        &(not Projections.Phoenix.ignored?(&1) and Projections.Phoenix.discovered?(&1))
      )

    # A revision without any (before the application was added) has no routes.
    Request.subject_matches?(request, Projections.Phoenix.discovered_pattern(), found)
    {found, routing}
  end

  defp router_files(%__MODULE__{request: request} = routing, router) do
    Options.check_router!(router)

    # A revision before the router existed has no routes; a declared one the revision lacks is a missing input even when
    # another is there.
    anchors = Enum.map(router, &{&1, anchor(&1)})

    {present, missing} =
      Enum.split_with(anchors, fn {_path, anchor} -> Request.subject_exists?(request, anchor) end)

    missing = for {_path, anchor} <- missing, do: anchor

    {Enum.map(present, &elem(&1, 0)),
     %{routing | missing_inputs: routing.missing_inputs ++ missing}}
  end

  # A declared router as the subject's anchor: its path in the project (`Projections.Elixir.Paths.normalize/1`), which
  # `Projections.Phoenix.Options.check_router!/1` has checked stays inside it.
  defp anchor(path) do
    {:ok, anchor} = Paths.normalize(path)
    anchor
  end

  @doc "The evaluate stage: the router modules each file defines, evaluated with `dsl`; a file that defines none fails."
  @spec evaluate(t(), Dsl.t()) :: t()
  def evaluate(%__MODULE__{} = routing, %Dsl{} = dsl) do
    routers =
      for file <- routing.files,
          router <- Projections.Phoenix.read_with(file.path, file.source, dsl),
          do: {file.path, router}

    %{routing | routers: routing.routers ++ routers}
  end

  @doc """
  The entities stage: each router's routes, pipelines, live sessions and unresolved declarations.
  Routers that share an application (two in one `lib`, or two modules in one file) are told apart
  by module.
  """
  @spec draw(t()) :: t()
  def draw(%__MODULE__{routers: routers} = routing) do
    apps = Enum.map(routers, fn {path, _router} -> Projections.Phoenix.application(path) end)
    shared = Enum.frequencies(apps)

    entities =
      apps
      |> Enum.zip(routers)
      |> Enum.flat_map(fn {app, {_path, router}} ->
        Build.entities(prefix(app, router, Map.fetch!(shared, app)), router)
      end)

    %{routing | entities: routing.entities ++ entities}
  end

  defp prefix(app, _router, 1), do: app
  defp prefix("", router, _shared), do: router.module
  defp prefix(app, router, _shared), do: "#{app}/#{router.module}"

  @doc """
  The extraction: the entities, and metadata naming the framework, each router, how many
  declarations weren't expanded (with a diagnostic when any weren't) and the limitations.
  """
  @spec extraction(t()) :: keyword()
  def extraction(%__MODULE__{} = routing) do
    unresolved =
      routing.routers
      |> Enum.map(fn {_path, router} -> length(router.unresolved) end)
      |> Enum.sum()

    if unresolved > 0,
      do:
        Extractor.log(
          "#{unresolved} routing declarations weren't expanded; they are listed as unresolved entities"
        )

    metadata =
      Map.merge(routing.metadata, %{
        "framework" => "phoenix",
        "authority" => "Phoenix router, evaluated statically by Projections",
        "routers" =>
          for(
            {path, router} <- routing.routers,
            do: %{"router" => path, "module" => router.module}
          ),
        "unresolved" => unresolved,
        "limitations" => Projections.Phoenix.limitations()
      })

    [
      schema: "api/v0",
      entities: routing.entities,
      relationships: [],
      metadata: metadata,
      missing_inputs: missing_inputs(routing.missing_inputs)
    ]
  end

  # The declared paths the revision lacks, as missing inputs name them: without a leading `./` or a trailing `/`, once
  # each, in byte order.
  defp missing_inputs([]), do: nil

  defp missing_inputs(paths),
    do: paths |> Enum.map(&input_name/1) |> Enum.uniq() |> Enum.sort()

  defp input_name("./" <> rest), do: input_name(rest)

  defp input_name(path) do
    if String.ends_with?(path, "/"),
      do: input_name(binary_part(path, 0, byte_size(path) - 1)),
      else: path
  end
end
