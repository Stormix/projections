# Ecto schema

This extractor reads an Elixir application's Ecto schema modules directly and
maps out the tables they declare: columns with their Ecto types and defaults,
primary keys, `belongs_to` foreign keys, many-to-many associations and embedded
schemas, plus the indexes, unique indexes and check constraints its migrations
create. Compared across a pull request, it shows what a change does to your data
model: which tables, columns, keys and indexes are added or removed, and which
types, defaults or foreign keys changed.

<!-- generated: facts -->

- ID: `ecto-schema`
- Extraction schema: [`database/v0`](../../reference/schemas/database.md)
- Drawn by default with: [`database`](../renderers/database.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `lib/**/*.ex`, `**/lib/**/*.ex`

<!-- end generated: facts -->

## When to use it

Use this extractor in any Elixir application that uses Ecto (a Phoenix
application, typically) to review data-model changes as an entity-relationship
diagram instead of reading schema modules and migrations side by side.

It needs Elixir 1.16 or newer, on Erlang/OTP 25 or newer, on `PATH`: the
built-in is written in Elixir, and the machine's Elixir runs it. A revision with
no Elixir source in a `lib` directory and no migration needs no Elixir. Earlier
releases needed nothing; built-ins for a code ecosystem are written in its
language, so a team extends them in the language it already writes
([decision 0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)).
Projections never installs Elixir: one missing or too old fails the extraction,
saying what it found.

It reads the source as text and never compiles or runs your application, so it
needs no Mix, no dependencies, no database connection, and no `--trust`. It
works safely on pull requests from forks, and handles any commit in your
history, even older ones whose dependencies you no longer have. It reads the
revision's files from a copy with no links in it, which the runner makes for it
on every operating system, since Erlang can't open a file without following a
link; a link or special file the copy leaves out is named in the extraction's
limitations.

Keep in mind that it reflects what the schema modules declare, not a live
database: it won't connect, run migrations, or detect drift. For other
frameworks, see [`rails-schema`](rails-schema.md),
[`prisma-schema`](prisma-schema.md), [`django-schema`](django-schema.md), or
[`efcore-schema`](efcore-schema.md). Pair it with
[`phoenix-routes`](phoenix-routes.md) to review your routes alongside your
schema.

## What it reads

By default, the extractor reads every `.ex` file in a `lib` directory at any
depth (so an umbrella's applications are read too), skipping `deps/`, `_build/`,
`test/` and the like, and keeps the modules that declare a
`schema "table" do ... end` or an `embedded_schema do ... end`. You can narrow
it to directories or files with `paths`.

`projections explore` writes the files that declare a schema today, with the
migrations, into its proposal's `relevance`, so `explore --sweep` samples the
changes that touch them rather than every change to `lib` (nearly all of an
Elixir application's). A schema in a file added later is outside those hints:
the sweep's sample outside them can still catch it, and says so
(`changedOutsideHints`); add the file to `relevance` when it does.

From each schema module, it reads what Ecto's macros define:

- The table, from `schema "customers"`, in the `@schema_prefix` the module sets.
- The primary key: `id` of type `:id` by default,
  `@primary_key {name, type, options}`, or none with `@primary_key false`, plus
  any field marked `primary_key: true` (a composite key). An embedded schema's
  key is a `:binary_id` unless `@primary_key` says otherwise.
- `field` with its type (`:string` when none is given), `default:`, `source:`
  (the column's name when it differs from the field's), `Ecto.Enum`'s `values:`,
  and its other options. Virtual fields aren't columns.
- `belongs_to`, which adds its foreign-key column (`customer_id`, or
  `foreign_key:`), typed by `type:` or `@foreign_key_type`, and a foreign key to
  the related schema's primary key (or `references:`), unless
  `define_field: false`.
- `has_one` and `has_many`, which add a foreign key from the related schema's
  column when that schema declares the column only as a field; `many_to_many`,
  drawn as a many-to-many link between the two tables, with its `join_through`;
  and `embeds_one` and `embeds_many`, which add a column holding the embed,
  typed as written (an embed with a `do` block defines that schema inline).
- `timestamps`, with `@timestamps_opts` and its own `type:`, `inserted_at:` and
  `updated_at:` options.
- Fields inside `if` blocks or another macro's block (a feature flag's), each
  with the condition it is under in `data.conditions`.

`@primary_key`, `@foreign_key_type`, `@timestamps_opts` and `@schema_prefix` are
read where the module sets them, or where a module it uses (`use MyApp.Schema`)
sets them in its `__using__` macro. Association targets are resolved through the
module's `alias` directives, including those a used module's `__using__` adds
(and those of the modules it uses in turn).

The extractor also reads each repository's migrations,
`priv/<repo>/migrations/*.exs`, in the order their timestamps give, applying the
`change` (or `up`) function of each: `create` and `create_if_not_exists` add
`index`, `unique_index` and `constraint` (check and exclusion constraints),
`drop` and `drop_if_exists` remove them, and dropping or renaming a table takes
its indexes along. Index names follow Ecto's default (`customers_email_index`)
unless `name:` gives one. Indexes on tables no schema maps (a `many_to_many`'s
join table, say), `execute` statements, and indexes created conditionally or in
loops are left out and listed in `metadata.skipped`. Set `migrations` to `false`
to skip migrations, or name the directories to read.

Each table becomes a `table` entity, each column a `column` entity whose
`data.type` keeps the Ecto type as written (`:string`, `{:array, :string}`,
`Ecto.Enum`, `embeds_one Address`, with the embedded module in
`data.options.embeds`), and each key, index and check a `constraint` entity. An
embedded schema's card is a `table` entity marked `data.embedded`, labeled with
its module (`Address (embedded)`). Statements in a schema block that aren't
Ecto's (a library's macro) are listed in its `data.unread`, unless you teach the
extractor them (see
[Extending it with your conventions](#extending-it-with-your-conventions)).

## Options

<!-- generated: inputs -->

| Input        | Meaning                                                                                      |
| ------------ | -------------------------------------------------------------------------------------------- |
| `migrations` | Migration directories, or false to read none; otherwise every priv/<repo>/migrations.        |
| `paths`      | Directories or files to read schema modules from; otherwise every lib directory's .ex files. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public Elixir library
[`githubnext_projections_ecto`](../../../packages/extractors/sdk-elixir/ecto/README.md).
When your schemas use field macros of your own or a library's, such as
`money :balance` for an amount and its currency or `soft_delete()` for a
`deleted_at` column, teach the extractor each one as a macro of its schema DSL:
say which Ecto fields it stands for. You write this in a small Elixir script,
run as a custom extractor, without forking the built-in; it keeps every table,
column and key the built-in draws, under the same IDs. See
[Extending](../../../packages/extractors/ecto-schema/README.md#extending).

## What a comparison shows

The [`database`](../renderers/database.md) renderer draws each table and
embedded schema as a card showing its columns, keys and indexes, each foreign
key as a link from the dependent column to the referenced one, each many-to-many
as a link between the two tables; an embed is the column holding it.

- **Tables and embedded schemas** that were added, removed, or modified, along
  with **columns** added or removed inside them.
- **Column changes**, including an Ecto type changing (such as `:string` to
  `Ecto.Enum`), a default, or an `Ecto.Enum`'s values.
- **Keys, indexes, and foreign keys** that were added, removed, or modified,
  like an index made unique, a partial index's `where:` clause, or a
  `belongs_to` pointing at another schema.

The summary bar counts tables, columns, constraints and foreign keys with their
deltas. Because renaming a table or column changes its ID, it appears as a
removal and an addition unless you map the old ID in the definition's
`correspondence`.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "ecto-schema",
  "id": "ecto-schema",
  "renderer": "database",
  "title": "Ecto schema"
}
```

<!-- end generated: definition -->

## Limitations

- It reflects the schema modules, not the database: nullability and database
  defaults aren't known, and columns no schema declares don't appear.
- Column types are Ecto types, not the database's types (`:string` rather than
  `varchar(255)`).
- `belongs_to` is drawn as a foreign key whether or not a migration enforces it.
- Attributes, association targets and `values:` set by computed code (a function
  call, a module attribute built at compile time) are recorded as written, not
  evaluated; attributes a `__using__` macro sets are read only when it sets them
  literally.
- Indexes come from migrations' `create` and `drop` calls; those created with
  `execute` or in loops aren't read.
- Large schemas open at a readable zoom level and scroll rather than shrinking
  to fit the viewport.

## Related

- [`database`](../renderers/database.md) — the renderer that draws the diagram.
- [`phoenix-routes`](phoenix-routes.md) — your application's routes.
- [`rails-schema`](rails-schema.md), [`prisma-schema`](prisma-schema.md),
  [`django-schema`](django-schema.md), and [`efcore-schema`](efcore-schema.md) —
  the same schema model for other frameworks.
- [The default comparator](../comparators/default.md) — determines what changed
  between revisions.

## How it works

See the [package README](../../../packages/extractors/ecto-schema/README.md) for
what the reader covers and how the extraction is shaped.

## Build your own

Consider writing a custom extractor if the schema modules aren't the view you
need:

- **The live database**, to see what's actually deployed or spot drift, by
  querying `information_schema` from a script with `--trust`.
- **The compiled schemas**, including fields other libraries' macros add, by
  calling each schema's `__schema__/1` from `mix run` with `--trust`. Comparing
  history then requires an environment that compiles each revision.
- **Metadata outside the schema**, such as which context owns each table or
  which fields hold personal data.

Before building one, check whether the built-in options already cover you:
`paths` can narrow it to one application or context, `migrations` can name the
migration directories to read, and a custom comparator file can flag destructive
changes like dropped columns.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor**, and
pick a language. You can also choose **Ask an agent to write it** and describe
what you want to see.

**With the CLI**, keep the `database` renderer:

```sh
projections init <id> --language node --renderer database
```

An extractor can be any program that prints an extraction. Test it as you go
with `projections show -p <id> --trust`.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the
[`database/v0` schema](../../reference/schemas/database.md) documents the fields
the `database` renderer expects.
