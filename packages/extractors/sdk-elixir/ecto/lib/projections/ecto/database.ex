defmodule Projections.Ecto.Database do
  @moduledoc """
  What the stages share: the request for the revision they read, the sources, the schemas they
  declare, the migrations applied, and the entities, relationships and metadata they draw.

    * `sources`: the sources that may declare or configure schemas (`Projections.Ecto.Source`), by
      the files stage;
    * `schemas`: the schemas they declare, by the schemas stage;
    * `migrations` and `migration_files`: the migrations applied, in order, and their files, by
      the migrations stage;
    * `skipped`: what wasn't read, each `{file, line, why}`: whole files (line 0, a diagnostic
      each) and migration statements (in `metadata.skipped`);
    * `entities` and `relationships`: the extraction's items, by the entities stage;
    * `metadata`: more of the extraction's metadata, beside its framework, sources, migrations,
      skipped statements and limitations;
    * `missing_inputs`: the declared paths the revision lacks.
  """

  alias Projections.Ecto.{
    Attributes,
    Drawing,
    Dsl,
    Migrations,
    Options,
    Reader,
    Reads,
    SchemaStart,
    Source
  }

  alias Projections.{Extractor, Request}

  @enforce_keys [:request]
  defstruct request: nil,
            sources: [],
            schemas: [],
            migrations: %Migrations{},
            migration_files: [],
            skipped: [],
            entities: [],
            relationships: [],
            metadata: %{},
            missing_inputs: []

  @type t :: %__MODULE__{
          request: Request.t(),
          sources: [Source.t()],
          schemas: [Projections.Ecto.Schema.t()],
          migrations: Migrations.t(),
          migration_files: [String.t()],
          skipped: [{String.t(), non_neg_integer(), String.t()}],
          entities: [map()],
          relationships: [map()],
          metadata: map(),
          missing_inputs: [String.t()]
        }

  # Directories whose sources describe other applications: tests, fixtures, dependencies and build output.
  @ignored ~w(test tests fixtures examples vendor node_modules tmp deps _build priv)

  # The sources discovered without `inputs.paths`.
  @discovered "**/lib/**/*.ex"

  @doc "What stages start from for the revision `request` examines."
  @spec new(Request.t()) :: t()
  def new(%Request{} = request), do: %__MODULE__{request: request}

  @doc """
  The files stage: the sources `selected` names (every `lib` directory's when it's `nil`) that
  declare a schema, and those anywhere in `lib` that define a `__using__` macro, parsed. A revision
  without schema modules has no schema.
  """
  @spec read_files(t(), [String.t()] | nil) :: t()
  def read_files(%__MODULE__{request: request} = database, selected) do
    selected = if selected, do: Options.checked_paths!(selected)

    chosen = fn file ->
      if selected,
        do: String.ends_with?(file, ".ex") and Enum.any?(selected, &under?(file, &1)),
        else: in_lib?(file) and not ignored?(file)
    end

    # Schemas come from the selected files; the `__using__` macros that configure them may be anywhere in `lib`.
    database =
      request
      |> Request.files()
      |> Enum.filter(&(chosen.(&1) or (in_lib?(&1) and not ignored?(&1))))
      |> Enum.reduce(database, fn path, database ->
        text = Reads.read!(request, path)
        schema = chosen.(path) and SchemaStart.declares?(text)

        if schema or configures_schemas?(text) do
          case Projections.Elixir.parse(text, path) do
            {:ok, statements} ->
              source = %Source{path: path, statements: statements, schemas: schema}
              %{database | sources: database.sources ++ [source]}

            {:error, error} ->
              %{database | skipped: database.skipped ++ [{path, 0, Exception.message(error)}]}
          end
        else
          database
        end
      end)

    # A revision without schema modules (before the application had any) has no schema.
    if selected do
      # A declared one the revision lacks is a missing input even when another is there.
      missing = Enum.reject(selected, &Request.subject_exists?(request, &1))
      %{database | missing_inputs: database.missing_inputs ++ Enum.map(missing, &input_name/1)}
    else
      Request.subject_matches?(request, @discovered, schema_files(database))
      database
    end
  end

  @doc """
  The schemas stage: the schema modules the sources declare, their blocks read with `dsl`,
  configured by the `__using__` macros any source defines.
  """
  @spec read_schemas(t(), Dsl.t()) :: t()
  def read_schemas(%__MODULE__{sources: sources} = database, %Dsl{} = dsl) do
    using = Enum.reduce(sources, %{}, &Attributes.using_defaults(&1.statements, nil, &2))

    schemas =
      for %Source{schemas: true} = source <- sources,
          schema <- Reader.schemas(source.statements, source.path, using, dsl),
          do: schema

    %{database | schemas: database.schemas ++ schemas}
  end

  @doc """
  The migrations stage: the migrations in `directories` (every `priv/<repo>/migrations` when it's
  `nil`, none when it's empty), applied in their timestamps' order.
  """
  @spec apply_migrations(t(), [String.t()] | nil) :: t()
  def apply_migrations(%__MODULE__{request: request} = database, directories) do
    directories = if directories, do: Options.checked_migrations!(directories)

    files =
      request
      |> Request.files()
      |> Enum.filter(fn file ->
        if directories,
          do: String.ends_with?(file, ".exs") and Enum.any?(directories, &under?(file, &1)),
          else: migration?(file) and not ignored_outside_priv?(file)
      end)
      # Migrations run in their timestamps' order, which their names start with.
      |> Enum.sort_by(&{&1 |> String.split("/") |> List.last(), &1})

    database =
      Enum.reduce(files, database, fn path, database ->
        case Projections.Elixir.parse(Reads.read!(request, path), path) do
          {:ok, statements} ->
            %{database | migrations: Migrations.apply(database.migrations, path, statements)}

          {:error, error} ->
            %{database | skipped: database.skipped ++ [{path, 0, Exception.message(error)}]}
        end
      end)

    %{database | migration_files: files}
  end

  @doc "The entities stage: each table, its columns, keys and indexes, and the foreign keys between them."
  @spec draw(t()) :: t()
  def draw(%__MODULE__{} = database) do
    {entities, relationships, unmatched} =
      Drawing.extraction(database.schemas, database.migrations)

    %{
      database
      | entities: database.entities ++ entities,
        relationships: database.relationships ++ relationships,
        skipped: database.skipped ++ database.migrations.skipped ++ unmatched
    }
  end

  @doc """
  The extraction, with a diagnostic on stderr for each file not read and the counts of statements
  not read.
  """
  @spec extraction(t()) :: keyword()
  def extraction(%__MODULE__{} = database) do
    for {path, 0, reason} <- database.skipped, do: Extractor.log("#{path}: not read: #{reason}")
    quiet = Enum.count(database.skipped, fn {_, line, _} -> line > 0 end)

    if quiet > 0,
      do:
        Extractor.log(
          "#{quiet} migration statements weren't read; they are listed in metadata.skipped"
        )

    unread = database.schemas |> Enum.map(&length(&1.unread)) |> Enum.sum()

    if unread > 0,
      do:
        Extractor.log(
          "#{unread} statements in schema blocks aren't Ecto's; each table lists them in data.unread"
        )

    metadata =
      Map.merge(database.metadata, %{
        "framework" => "ecto",
        "authority" => "Ecto schema modules and migrations, read statically by Projections",
        "sources" => schema_files(database),
        "migrations" => length(database.migration_files),
        "skipped" =>
          for(
            {source, line, reason} <- database.skipped,
            do: %{"source" => source, "line" => line, "reason" => reason}
          ),
        "limitations" => Projections.Ecto.limitations()
      })

    [
      schema: "database/v0",
      entities: database.entities,
      relationships: database.relationships,
      metadata: metadata,
      missing_inputs:
        if(database.missing_inputs == [],
          do: nil,
          else: database.missing_inputs |> Enum.uniq() |> Enum.sort()
        )
    ]
  end

  # The sources whose schema modules are read.
  defp schema_files(database),
    do: for(%Source{schemas: true, path: path} <- database.sources, do: path)

  # A declared path as a missing input names it: without a leading `./` or a trailing `/`.
  defp input_name(path), do: path |> trim_dot_slashes() |> trim_trailing_slashes()

  defp trim_dot_slashes("./" <> rest), do: trim_dot_slashes(rest)
  defp trim_dot_slashes(path), do: path

  defp trim_trailing_slashes(path) do
    if String.ends_with?(path, "/"),
      do: path |> binary_part(0, byte_size(path) - 1) |> trim_trailing_slashes(),
      else: path
  end

  # The directories `path` is in, innermost first.
  defp directories(path), do: path |> String.split("/") |> Enum.reverse() |> tl()

  defp ignored?(path), do: path |> directories() |> Enum.any?(&(&1 in @ignored))

  # Whether a migration is under a directory that holds other applications' files (a dependency's, a test's).
  defp ignored_outside_priv?(path),
    do: path |> directories() |> Enum.any?(&(&1 != "priv" and &1 in @ignored))

  # Whether `path` is an Elixir source in a `lib` directory.
  defp in_lib?(path), do: String.ends_with?(path, ".ex") and "lib" in directories(path)

  # Whether `path` is a migration: `[<app>/]priv/<repo>/migrations/<name>.exs`.
  defp migration?(path) do
    case path |> String.split("/") |> Enum.reverse() do
      [name, "migrations", _repo, "priv" | _] -> String.ends_with?(name, ".exs")
      _ -> false
    end
  end

  defp under?(path, directory) do
    directory = input_name(directory)
    directory in ["", "."] or path == directory or String.starts_with?(path, directory <> "/")
  end

  # Whether source text defines a `__using__` macro, which may configure the schemas that use it or alias their
  # associations' modules.
  defp configures_schemas?(text), do: String.contains?(text, "defmacro __using__")
end
