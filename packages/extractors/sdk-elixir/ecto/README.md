---
description: "Ecto for Projections extractors: the core of ecto-schema, public so a team composes its own schema macros on top"
---

# Ecto for Projections extractors

`githubnext_projections_ecto`, its modules under `Projections.Ecto`, is the core
of the [`ecto-schema`](../../ecto-schema/README.md) built-in, public so a team
can encode its own schema conventions on top of it rather than fork it. The
built-in is its default composition, run by the built-in's program
([`cmd/ecto-schema/main.exs`](../cmd/ecto-schema/main.exs)):

```elixir
Projections.Ecto.run(&Projections.Ecto.defaults/1)
```

An extension is a custom extractor in Elixir: the same composition with stages
of its own, run as an extractor process by `run`:

```elixir
Projections.Ecto.run(fn options ->
  options
  |> Projections.Ecto.defaults()
  |> Projections.Pipeline.replace(Projections.Ecto.stage_schemas(), Projections.Ecto.schemas_stage(macros))
end)
```

It needs Elixir 1.16 or newer on Erlang/OTP 25 or newer, and uses the
[Elixir extractor SDK](../README.md), `githubnext_projections`, and the reader
of Elixir source the Elixir built-ins share,
[`githubnext_projections_elixir`](../elixir/README.md). None of them is on Hex
yet: until they are, the CLI bundles all three to run the built-in
([0102](../../../../.decisions/0102-built-ins-bundled-until-their-package-publishes.md)),
and an extension adds them from this repository, at the tag of the Projections
release that runs it. The extension is one script that the machine's `elixir`
runs from the project root. `Mix.install` gives it the library as a path
dependency on a sparse checkout of that tag, so it needs no Mix project, and the
extraction itself never reaches the network. Check the tag out once, outside the
extraction (in CI, a setup step), and keep the checkout and Mix's cache out of
Git:

```sh
git clone --depth 1 --branch vVERSION --filter=blob:none --sparse https://github.com/githubnext/projections.git tools/database/projections
git -C tools/database/projections sparse-checkout set packages/extractors/sdk-elixir
printf '/tools/database/projections/\n/tools/database/.mix/\n' >> .gitignore
```

The script, `tools/database/extract.exs`, starts by installing the library:

```elixir
# Mix keeps its home and the compiled dependencies beside the script, since the runner gives an extractor no HOME.
System.put_env("MIX_HOME", Path.expand(".mix", __DIR__))
System.put_env("MIX_INSTALL_DIR", Path.expand(".mix/installs", __DIR__))

Mix.install([
  {:githubnext_projections_ecto, path: Path.expand("projections/packages/extractors/sdk-elixir/ecto", __DIR__)}
])
```

The library names the SDK and the reader by their paths beside it, so the one
dependency brings all three. The first run compiles them into
`tools/database/.mix/installs`, and later runs reuse them. The definition runs
the script and reads the revision's files from the runner's copy with no links
in it, as every Elixir extractor does
([the SDK's README](../README.md#reading-the-revisions-files)):

```json
"extractor": {"command": ["elixir", "tools/database/extract.exs"], "access": "files", "linkFree": ["linux", "macos", "windows"], "sources": ["tools/database"]}
```

On Windows, where Elixir installs `elixir.bat`, the same command works: the
runner finds a bare name with `.com`, `.exe`, `.bat` and `.cmd`, in that order
([how the runner finds a command's program](../../../../docs/runner/program-search.md)).

## The core

- `Projections.Ecto.Reader` reads a file's schema modules as Ecto's `schema` and
  `embedded_schema` macros define them, with a schema DSL: each
  `Projections.Ecto.Schema`'s table, `Column`s and `Association`s, configured by
  `Defaults` (the module attributes a module or a used module's `__using__`
  sets). `Reader.schemas(statements, path, using, dsl)` reads one file's, and
  `Projections.Ecto.Attributes.using_defaults/3` gathers the `__using__` macros'
  attributes.
- `Projections.Ecto.Dsl` is the schema DSL, each macro by name. `Dsl.ecto()` is
  `Ecto.Schema`'s own (`field`, `timestamps`, `belongs_to`, `has_one`,
  `has_many`, `many_to_many`, `embeds_one`, `embeds_many`). A macro the DSL
  lacks is a condition's or another library's (`Reader.unknown/4`): with a
  block, its fields are read under it as a condition; without one, the statement
  is listed in the table's `data.unread`.
- `Projections.Ecto.Migrations` applies migrations, in order, for their indexes,
  unique indexes and check constraints, and `Projections.Ecto.Drawing` draws the
  tables.

A macro is a function of the reader, the `Schema` being read, the `Invocation`
(the statement, its name, arguments and block) and what it is read `Within` (the
module's defaults, its aliases and the conditions in effect), returning the
reader and the schema after it.
`Reader.expand(reader, schema, statement, elixir, within)` reads the Ecto the
macro stands for, at the macro's line; `Reader.statement/4` reads one statement
as the DSL does; a macro can also add `Column`s and `Association`s itself
(`Schema.add_column/2`, `Schema.add_association/2`), and list a statement it
doesn't understand (`Schema.unread/2`).

## Stages

A stage is a named step over the `Projections.Ecto.Database` stages share: the
request, the parsed `sources`, the `schemas` read, the `migrations` applied and
their files, what was `skipped`, and the `entities`, `relationships` and more
`metadata`. `defaults(options)` is, in order:

| Stage                    | What it does                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------- |
| `ecto-schema/files`      | Reads the selected sources that declare a schema, and those in `lib` that define a `__using__` macro.          |
| `ecto-schema/schemas`    | Reads the schema modules they declare, their blocks with the schema DSL it was made with.                      |
| `ecto-schema/migrations` | Applies the migrations (`inputs.migrations`, else every `priv/<repo>/migrations`), in their timestamps' order. |
| `ecto-schema/entities`   | Draws each table, its columns, keys and indexes, and the foreign keys between them.                            |

Each stage's name is a function (`stage_files/0`, `stage_schemas/0`,
`stage_migrations/0`, `stage_entities/0`), and each has a factory that makes it:
`files(paths)`, `schemas_stage(dsl)`, `migrations(directories)` and
`entities()`. `defaults(options)` builds the pipeline from them, giving the
files stage the sources `Projections.Ecto.Options` selects (`paths`), the
schemas stage Ecto's DSL (`Dsl.ecto()`) and the migrations stage the directories
it names (`migrations`), which `Options.read/1` reads once from the definition's
inputs; no stage reads the inputs while it runs. A stage rejects an empty list
as its input does.

Compose with `Projections.Pipeline`'s `insert_before/3`, `insert_after/3`,
`replace/3` and `without/2`, by stage name. A composition that names a stage it
doesn't have, or has two stages with one name, fails before any stage runs,
naming the stages it has. Make the schemas stage with a DSL that defines your
schema macros; change the schemas read after it, or the entities after
`ecto-schema/entities`.

## Extending

A team's field macros are macros of its own in the DSL. This DSL, Ecto's own
with two more, makes the schemas stage that teaches the reader them:
`money :name` stores an amount and its currency in two columns, and
`soft_delete()` adds the `deleted_at` column every soft-deleted table has.
Without them both are listed in the table's `data.unread`:

```elixir
alias Projections.Ecto
alias Projections.Ecto.{Dsl, Reader, Schema}

# Reads `elixir` in place of the macro's statement, or lists the statement as unread when it isn't Elixir.
expand = fn reader, schema, call, within, elixir ->
  case Reader.expand(reader, schema, call.statement, elixir, within) do
    {:ok, read} -> read
    {:error, _} -> {reader, Schema.unread(schema, call.statement)}
  end
end

macros =
  Dsl.ecto()
  |> Dsl.define("money", fn reader, schema, call, within ->
    case call.args do
      [{:positional, %{kind: {:atom, name}}} | _] ->
        expand.(reader, schema, call, within, "field :#{name}_amount, :decimal\nfield :#{name}_currency, :string")

      _ ->
        {reader, schema}
    end
  end)
  |> Dsl.define("soft_delete", &expand.(&1, &2, &3, &4, "field :deleted_at, :utc_datetime"))

Ecto.run(fn options ->
  options |> Ecto.defaults() |> Projections.Pipeline.replace(Ecto.stage_schemas(), Ecto.schemas_stage(macros))
end)
```

[`test/extend_test.exs`](test/extend_test.exs) is the built-in's extension
conformance test: it composes these macros on top of the default and checks,
with `Projections.Testing.Preservation.compose/3`, that every table, column and
key the built-in draws is there, unchanged, beside the macros' columns.

## Tests

`mix test` runs the library's tests (`npm run test:elixir` runs every Elixir
project's). `test/output_test.exs` holds the library to the goldens the
built-in's crate pins
([`ecto-schema/tests/fixtures/goldens`](../../ecto-schema/tests/fixtures/goldens)),
byte for byte; `PROJECTIONS_UPDATE_GOLDEN=1` writes them.
