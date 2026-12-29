defmodule Projections.Ecto do
  @moduledoc """
  The core of the `ecto-schema` built-in, public so a team composes its own schema conventions on
  top of it rather than fork it: the tables, columns, keys and associations an Elixir application's
  Ecto schema modules declare, with the indexes and check constraints its migrations leave, read
  without running the application, Mix or a database, as `database/v0`.

  `schema` and `embedded_schema` are read as Ecto's macros define them, with `@primary_key`,
  `@foreign_key_type`, `@timestamps_opts` and `@schema_prefix` (set in the module, or by a used
  module's `__using__`). Migrations under `priv/<repo>/migrations` are applied in order for their
  indexes, unique indexes and check constraints.

  The built-in is `defaults/1`, a pipeline of named stages over a `Projections.Ecto.Database`, each
  made by its factory: `files/1` (`stage_files/0`) reads the sources `paths` selects that may
  declare or configure schemas, `schemas_stage/1` (`stage_schemas/0`) reads their schema modules
  with the schema DSL (`Projections.Ecto.Dsl`), `migrations/1` (`stage_migrations/0`) applies the
  migrations `migrations` names and `entities/0` (`stage_entities/0`) draws the tables. The
  definition's inputs are read once, into `Projections.Ecto.Options`, and a stage gets its part
  when it's made. A team's field macros are macros of its own in that DSL
  (`Projections.Ecto.Dsl.define/3`, built from `Projections.Ecto.Reader.expand/5` and the others'
  readings), given to the schemas stage it makes in place of the built-in's; `run/1` runs a
  composition as an extractor:

      # `soft_delete()` is the team's macro for the column every soft-deleted table has.
      dsl =
        Projections.Ecto.Dsl.define(Projections.Ecto.Dsl.ecto(), "soft_delete", fn reader, schema, call, within ->
          case Projections.Ecto.Reader.expand(reader, schema, call.statement, "field :deleted_at, :utc_datetime", within) do
            {:ok, read} -> read
            {:error, _} -> {reader, Projections.Ecto.Schema.unread(schema, call.statement)}
          end
        end)

      Projections.Ecto.run(fn options ->
        options
        |> Projections.Ecto.defaults()
        |> Projections.Pipeline.replace(Projections.Ecto.stage_schemas(), Projections.Ecto.schemas_stage(dsl))
      end)
  """

  alias Projections.Ecto.{Database, Dsl, Options}
  alias Projections.{Pipeline, Request, Stage}

  @stage_files "ecto-schema/files"
  @stage_schemas "ecto-schema/schemas"
  @stage_migrations "ecto-schema/migrations"
  @stage_entities "ecto-schema/entities"

  @limitations [
    "The data model the schema modules declare, not a live database: columns come from fields, belongs_to, embeds and timestamps, so nullability, database defaults and columns no schema declares aren't known.",
    "Column types are Ecto types as written (:string, {:array, :string}, Ecto.Enum), not the database's types.",
    "belongs_to is drawn as a foreign key whether or not a migration enforces it; has_one and has_many add one on the related schema's column when that schema has no belongs_to for it.",
    "Indexes, unique indexes and check constraints come from the migrations' change and up functions, applied in order; those created with execute, conditionally or in loops, and those on tables no schema maps, are left out.",
    "@primary_key, @foreign_key_type, @timestamps_opts, @schema_prefix and aliases are read where the module sets them, or where a used module's __using__ (or a module it uses) sets them literally.",
    "Embedded schemas are drawn as cards of their own; the columns that embed them name their module in their type."
  ]

  @typedoc "A composition of the built-in's stages, from its options."
  @type compose :: (Options.t() -> Pipeline.t(Database.t()))

  @doc "The built-in's name."
  @spec extractor() :: String.t()
  def extractor, do: "ecto-schema"

  @doc "The stage that reads the sources that may declare or configure schemas."
  @spec stage_files() :: String.t()
  def stage_files, do: @stage_files

  @doc "The stage that reads the schema modules the sources declare, their blocks with the schema DSL its stage is made with (`schemas_stage/1`)."
  @spec stage_schemas() :: String.t()
  def stage_schemas, do: @stage_schemas

  @doc "The stage that applies the migrations, in order, for their indexes and check constraints."
  @spec stage_migrations() :: String.t()
  def stage_migrations, do: @stage_migrations

  @doc "The stage that draws each table, its columns, keys and indexes, and the foreign keys between them, as entities."
  @spec stage_entities() :: String.t()
  def stage_entities, do: @stage_entities

  @doc "What the reader always leaves out, listed in `metadata.limitations`."
  @spec limitations() :: [String.t()]
  def limitations, do: @limitations

  @doc """
  The files stage (`stage_files/0`): the sources `paths` selects (`Projections.Ecto.Options`' `paths`;
  every `lib` directory's when it's `nil`) that may declare or configure schemas, parsed.
  """
  @spec files([String.t()] | nil) :: Stage.t(Database.t())
  def files(paths), do: Stage.new(@stage_files, &Database.read_files(&1, paths))

  @doc """
  The schemas stage (`stage_schemas/0`): the schema modules, read with `dsl`: Ecto's own
  (`Projections.Ecto.Dsl.ecto/0`), or that with a team's macros defined.
  """
  @spec schemas_stage(Dsl.t()) :: Stage.t(Database.t())
  def schemas_stage(%Dsl{} = dsl), do: Stage.new(@stage_schemas, &Database.read_schemas(&1, dsl))

  @doc """
  The migrations stage (`stage_migrations/0`): the migrations in `directories`
  (`Projections.Ecto.Options`' `migrations`), applied.
  """
  @spec migrations([String.t()] | nil) :: Stage.t(Database.t())
  def migrations(directories),
    do: Stage.new(@stage_migrations, &Database.apply_migrations(&1, directories))

  @doc "The entities stage (`stage_entities/0`): the tables, columns, keys and associations."
  @spec entities() :: Stage.t(Database.t())
  def entities, do: Stage.new(@stage_entities, &Database.draw/1)

  @doc """
  The `ecto-schema` built-in: its stages, in order, the files and migrations stages each given their
  part of `options` and the schemas stage Ecto's DSL.
  """
  @spec defaults(Options.t()) :: Pipeline.t(Database.t())
  def defaults(%Options{} = options) do
    Pipeline.new([
      files(options.paths),
      schemas_stage(Dsl.ecto()),
      migrations(options.migrations),
      entities()
    ])
  end

  @doc """
  The extraction `compose` makes of the revision `request` examines, the definition's inputs read
  into `Projections.Ecto.Options` first: the built-in's, for `&defaults/1`. Its fields, as
  `Projections.Request.finish/2` takes them.
  """
  @spec extract(Request.t(), compose()) :: keyword()
  def extract(%Request{} = request, compose) when is_function(compose, 1) do
    pipeline = compose.(Options.read(request))
    pipeline |> Pipeline.run(Database.new(request)) |> Database.extraction()
  end

  @doc """
  Runs `compose` as an extractor process (`Projections.Extractor.run/2`): reads the request on stdin
  and writes the extraction. The built-in is `run(&defaults/1)`.
  """
  @spec run(compose(), keyword()) :: non_neg_integer() | no_return()
  def run(compose, options \\ []), do: Projections.Extractor.run(&extract(&1, compose), options)
end
