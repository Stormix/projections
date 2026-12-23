# SQL schema

This extractor reads a database schema written directly in SQL, without a
database, an ORM or the migration tool: a `schema.sql` of `CREATE TABLE`
statements, or a directory of migrations replayed in the order their tool runs
them. It maps out the tables, views and enum types the SQL declares: columns
with their types, defaults and nullability, primary and unique keys, indexes,
checks and foreign keys. Compared across a pull request, it shows what the
change's DDL does to your schema.

<!-- generated: facts -->

- ID: `sql-schema`
- Extraction schema: [`database/v0`](../../reference/schemas/database.md)
- Drawn by default with: [`database`](../renderers/database.md)
- Needs `--trust`: No (`none`)
- Default timeout: 30 seconds (`execution.timeoutMs` 30000)
- Suggested when the repository has: `**/schema.sql`, `**/migrations/*.sql`,
  `**/migration/*.sql`, `**/sqlc.yaml`, `**/sqlc.yml`, `**/sqlc.json`,
  `**/*.sqlproj`

<!-- end generated: facts -->

## When to use it

Use this extractor when your team writes its schema as SQL rather than ORM
models: hand-written DDL, or migrations run by Flyway, golang-migrate, dbmate,
goose, Liquibase (formatted SQL), Atlas, DbUp or Reylo Migrate, SQL Server Data
Tools (SSDT) projects, and sqlc projects. Projections reads the files, so it
needs no database, credentials or `--trust`, runs in seconds, works on pull
requests from forks, and reads any commit in your history.

If your schema comes from an ORM, use its built-in instead:
[`prisma-schema`](prisma-schema.md), [`rails-schema`](rails-schema.md) (which
reads `db/structure.sql` with this extractor's library),
[`django-schema`](django-schema.md), [`efcore-schema`](efcore-schema.md),
[`ecto-schema`](ecto-schema.md), [`jpa-schema`](jpa-schema.md),
[`laravel-schema`](laravel-schema.md) or [`go-orm-schema`](go-orm-schema.md).

## What it reads

Without inputs, it reads what the repository's one sqlc configuration names as
its schema; otherwise its one `migrations` or `migration` directory with SQL
files in it (Flyway's `db/migration` included); otherwise its one `schema.sql`.
Test, fixture and vendored directories are skipped. When there's more than one,
it asks you to choose one with `schema` or `migrations`, and
`projections explore` proposes it with a blocking need that names the migration
directories or `schema.sql` files (one per database, say) to choose from, so you
set `migrations` or `schema` before adopting it. Its one `schema.sql` can also
be an old baseline: a project compacted its migrations into it, then kept
changing its schema through JavaScript or TypeScript migrations (Sequelize,
Knex, TypeORM or MikroORM files named by their timestamp in a `migrations`
directory), which `sql-schema` doesn't read, so its picture would stop changing.
When some of those came after the schema file's last commit, or, without that
history, sit in a migration directory beside it, `projections explore` proposes
it with a blocking need that says so: set `schema` to a current dump of the
schema (one CI writes, say), or don't adopt it. A Reylo Migrate project keeps
`reylo.lock` beside its migrations directory. When every `.sql` file there is a
Reylo migration and `layout` is unset or `reylo`, it reads the declared
`schema.sql` beside the lock, or replays the migrations if there is no
`schema.sql`.

Migrations run in their tool's order, which it detects from the file names (set
`layout` to choose):

- **Flyway**: `V<version>__<name>.sql` by version, then repeatable
  `R__<name>.sql`; undo files don't run.
- **golang-migrate**: `<version>_<name>.up.sql`; `.down.sql` files don't run.
- **dbmate** and **goose**: `<version>_<name>.sql`, each its up section only.
- **Liquibase**: formatted SQL changelogs, by path.
- **Atlas**: a directory with `atlas.sum`, by version.
- **DbUp**: `Script0001 - <name>.sql` scripts, by name.
- **Reylo Migrate**: `init.sql` and `<yyyymmddhhmmss>_<name>.sql` with
  `reylo.lock` beside the directory (and no other SQL files), in lock order
  followed by unlisted files, whether the directory is found, set with
  `migrations` or named by sqlc. As in Reylo, only the lock beside the directory
  counts: a `reylo.lock` inside it isn't read.
- **Numbered**: any other files, by their leading number, then the others by
  name. A directory with both is a warning: its tool may run the unnumbered ones
  (an `init.sql`, say) first.

An SSDT project's `.sql` files (one per table or view, under the directory of
its `.sqlproj`) are read as its schema, its pre- and post-deployment scripts
left out.

Each file is parsed in one of five dialects: PostgreSQL, MySQL (and MariaDB),
SQLite, SQL Server (T-SQL) or Oracle. Set `dialect` to choose it; otherwise
sqlc's `engine` decides, or the syntax the files hold: backticks and
`AUTO_INCREMENT` are MySQL's, `::` casts and `bigserial` PostgreSQL's,
`AUTOINCREMENT` and `WITHOUT ROWID` SQLite's, `GO` lines, `[bracketed]` names
and `NVARCHAR` SQL Server's, and `VARCHAR2`, `NUMBER(` and `/` lines Oracle's.
When the syntax is ambiguous, a diagnostic says which dialect it assumed.
`projections explore` proposes `dialect` when the application names exactly one
database: its driver in `package.json`, a `Gemfile`, Python's runtime
requirements, `go.mod`, a Maven project's direct dependencies, a Gradle build or
a .NET project's package references, or a Prisma datasource.

It follows each database's rules: PostgreSQL's lower-case and Oracle's
upper-case unquoted names, names SQL Server and SQLite match in any case, T-SQL
batches split at `GO`, Oracle's PL/SQL blocks that end at `/`, and MySQL's
`DELIMITER`.

Each statement is applied to the schema so far:

- `CREATE`, `ALTER` and `DROP TABLE`: columns, types, defaults, nullability,
  identity and auto-increment, generated columns, primary, unique and foreign
  keys, checks, renames of tables and columns, and MySQL's `MODIFY` and
  `CHANGE`. Keys follow a renamed table or column.
- `CREATE INDEX` (unique, partial and expression indexes), its renames and
  drops.
- Views and materialized views, as entities with their definitions.
- PostgreSQL enum types (`CREATE TYPE ... AS ENUM`, `ALTER TYPE ... ADD VALUE`)
  and MySQL's inline `enum(...)` types.
- `COMMENT ON` tables, columns, indexes and types, MySQL's `COMMENT`, and SQL
  Server's `MS_Description` properties from `sp_addextendedproperty`.
- SQL Server's `IDENTITY` and default constraints (`DEFAULT ... FOR`), and
  Oracle's identity columns, sequences and `NUMBER`, `VARCHAR2` and `CLOB`
  types.

Migration tools' bookkeeping tables (`flyway_schema_history`,
`schema_migrations`, `goose_db_version`, `databasechangelog` and the like) are
left out; set `exclude` to leave out more.

A column whose type the dialect doesn't have and nothing in the files declares
is a warning: most often a typo that still parses, as PostgreSQL's
`ALTER TABLE orders ADD COLUM oops` adds a column named `colum` of type `oops`.
A diagnostic names the file and line, About this projection counts the columns,
and `metadata.unknownTypes` lists every one. It checks PostgreSQL and MySQL
only, when the dialect is chosen or shown by syntax only it writes, and counts
as declared any `CREATE TYPE` or `CREATE DOMAIN` in the files (inside a `DO`
block too), enums, tables, and the types of widely used extensions such as
`citext`, PostGIS and pgvector. Set `types` to name more types the database has
from elsewhere.

### What it can't see

It never runs your SQL, so what only running it would tell is listed rather than
guessed:

- **Functions, procedures, packages, triggers, policies** and statements that
  change rows are listed in `metadata.skipped`, with their file and line; a
  T-SQL batch's or a PL/SQL block's body is one of them, and nothing inside it
  is applied.
- **Statements the parser can't read** are listed the same way, and the next
  statement is read as usual. The first 20 are diagnostics, and one more counts
  the rest.
- **A change to something that doesn't exist**, such as dropping a table no
  statement created, is a note, not a failure.

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `dialect` | postgresql, mysql, sqlite, sqlserver or oracle; otherwise sqlc's engine, or detected from the files' syntax. |
| `exclude` | Globs of more table names to leave out, beside the migration tools' bookkeeping tables. |
| `layout` | How the migrations are named and run: flyway, golang-migrate, dbmate, goose, liquibase, atlas, dbup, reylo or numbered; otherwise detected from the files. |
| `migrations` | Migration directories to replay in order; otherwise the repository's one migrations or migration directory. |
| `schema` | Schema files to read, or globs of them; otherwise an SSDT project's files, the schema.sql beside a Reylo Migrate project's reylo.lock, or the repository's one schema.sql when it has no migration directory. |
| `types` | Type names the database has that the files don't declare (an extension's, say), so columns of them aren't reported as of an unknown type. |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the public
[`sql-ddl`](../../../packages/extractors/sql-ddl/README.md) library. When your
SQL carries conventions of its own, such as an `-- @owner <team>` comment above
each table or a `-- @pii` tag beside columns that hold personal data, read them
with a small typed program run as a custom extractor, without forking the
built-in; it keeps every table, column and key the built-in draws, under the
same IDs. See
[Extending](../../../packages/extractors/sql-schema/README.md#extending).

## What a comparison shows

The [`database`](../renderers/database.md) renderer draws each revision's tables
and their foreign keys.

- **Added or dropped tables, views and columns**, from a migration or a schema
  edit. A renamed table or column shows as a removal and an addition.
- **Modified columns**, whose type, nullability or default changed, with the old
  and new values.
- **Added or dropped indexes, keys and checks**, and changes to a key's columns,
  referenced table or `ON DELETE` action.
- **Enum values** added, removed or renamed.

## Start from this definition

<!-- generated: definition -->

```json
{
  "extractor": "sql-schema",
  "id": "sql-schema",
  "renderer": "database",
  "title": "SQL schema"
}
```

<!-- end generated: definition -->

## Limitations

- The schema is the one the SQL declares, applied in order: not a live
  database's. Changes made outside these files aren't seen.
- Types and defaults are shown as written (types lower-cased); a domain or a
  type defined by a function isn't resolved.
- Liquibase's XML, YAML and JSON changelogs, and the master changelogs that
  include SQL files, aren't read: point `migrations` at the directory of
  formatted SQL files. Go migrations of goose are listed, not run.
- One dialect is read per extraction. Other dialects (Db2, Snowflake) aren't
  read; SQL Server's `sp_rename` and other procedures are listed, not followed.

## Related

- [`database`](../renderers/database.md) — the renderer that draws the schema.
- [`rails-schema`](rails-schema.md) — Rails' schema, `db/structure.sql`
  included.
- [The default comparator](../comparators/default.md) — determines what changed
  between revisions.

## How it works

See the [package README](../../../packages/extractors/sql-schema/README.md) for
how statements are applied and how the extraction is shaped.

## Build your own

Consider writing a custom extractor if the SQL doesn't capture what you need:

- **A live database's schema**, by querying `information_schema` with `--trust`.
  Comparing history then requires a database for each revision.
- **Stored procedures and triggers**, as a graph of what each one reads and
  writes.
- **Seed data or lookup tables**, from the `INSERT`s your migrations make.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor**, and
pick a language. You can also choose **Ask an agent to write it** and describe
what you want to see.

**With the CLI**:

```sh
projections init <id> --language node --renderer database
```

An extractor can be any program that prints an extraction. Test your changes as
you go with `projections show -p <id> --trust`.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and the
[`database/v0` schema](../../reference/schemas/database.md) documents the fields
the `database` renderer expects.
