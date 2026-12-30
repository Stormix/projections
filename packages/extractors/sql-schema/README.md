---
description: The tables a schema written in SQL declares, or its migrations build (database/v0)
---

# SQL schema — `database/v0`

`sql-schema` describes the tables a database has after its SQL: a schema file
written in DDL, or migrations replayed in the order their tool runs them. It
draws one `table` or `view` entity per table and view with its `column`
entities, an `enum` per enum type, and a `constraint` entity per primary key,
unique key, index, check and foreign key, linked as the
[`database`](../../renderers/database/README.md) renderer draws them. It's for
teams whose schema is SQL rather than an ORM's models.

```json
{
  "id": "schema",
  "extractor": "sql-schema",
  "inputs": {"migrations": "db/migrations", "layout": "golang-migrate", "dialect": "postgresql"}
}
```

- `inputs.schema`: schema files to read first, or globs of them.
- `inputs.migrations`: migration directories to replay, after the schema files.
- `inputs.layout`: how the migrations are named and run (below); otherwise the
  layout their files show.
- `inputs.dialect`: `postgresql`, `mysql` (or `mariadb`), `sqlite`, `sqlserver`
  (or `mssql`) or `oracle`; otherwise sqlc's `engine`, or the dialect the files'
  syntax shows.
- `inputs.exclude`: globs of more table names to leave out.
- `inputs.types`: type names the database has that the files don't declare (an
  extension's, say), so columns of them aren't reported as of an unknown type
  (below).
- Without `schema` or `migrations`: what the repository's one sqlc configuration
  (`sqlc.yaml`, `sqlc.yml` or `sqlc.json`) names as its `schema`, its files and
  directories ordered and read as migrations; else the `.sql` files of its one
  SSDT project (a `.sqlproj`'s directory, by path, without `bin/`, `obj/` and
  pre- and post-deployment scripts); else its one `migrations` or `migration`
  directory with SQL files in it (or `schema.sql` beside a `reylo.lock` when
  every SQL file in that directory is a Reylo migration and `layout` is unset or
  `reylo`); else its one `schema.sql`. A sqlc configuration with more than one
  schema is an error that asks you to choose. Test, fixture and vendored
  directories are left out, and more than one candidate is an error that asks
  you to choose.

It's files-only (`access: files`): it reads the SQL and never runs it, connects
to a database or runs the migration tool, so it needs no trust.

It reads each file as UTF-8, or as UTF-16 when it starts with UTF-16's byte
order mark (SQL Server Management Studio saves scripts so), past a leading byte
order mark (SSDT and other Windows editors start UTF-8 files with one). Any
other file that isn't UTF-8 fails the extraction, asking for UTF-8.

## Migration layouts

| Layout           | Files and order                                                                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `flyway`         | `V<version>__<name>.sql` by version (`1.10` after `1.9`), then repeatable `R__<name>.sql` by name; from the latest `B<version>__` baseline; `U` undo files don't run.                                                                             |
| `golang-migrate` | `<version>_<name>.up.sql` by version; `.down.sql` files don't run.                                                                                                                                                                                |
| `dbmate`         | `<version>_<name>.sql` by version, each its `-- migrate:up` section.                                                                                                                                                                              |
| `goose`          | `<version>_<name>.sql` by version, each its `-- +goose Up` section; Go migrations are listed, not run.                                                                                                                                            |
| `liquibase`      | Formatted SQL changelogs (`--liquibase formatted sql`) by path, as `includeAll` runs them.                                                                                                                                                        |
| `atlas`          | A directory with `atlas.sum`, its `<version>_<name>.sql` files by version.                                                                                                                                                                        |
| `dbup`           | DbUp's `Script<number> - <name>.sql` scripts, by file name.                                                                                                                                                                                       |
| `reylo`          | Reylo Migrate's `init.sql` and `<yyyymmddhhmmss>_<name>.sql`, in the order the `reylo.lock` beside the directory lists them; those it doesn't list yet after, `init.sql` first. Detected from the lock when the directory has no other SQL files. |
| `numbered`       | Files with a leading number by it, then the others by name; detected with both kinds of file, it warns that the unnumbered ones run last.                                                                                                         |

A migration's lines outside the section that runs are read as blank, so every
item's evidence points at its line in the file.

A Reylo directory is ordered by the `reylo.lock` beside it, whether it is found,
set with `migrations` or named by sqlc. As in Reylo, a `reylo.lock` inside the
directory isn't read.

## Dialects

sqlparser reads each file in one of five dialects: PostgreSQL, MySQL (and
MariaDB), SQLite, SQL Server (T-SQL) and Oracle. With `inputs.dialect` unset
(and no sqlc `engine`), the dialect is the one whose syntax the files hold the
most of, outside comments and strings and as whole words (a column named
`auto_increment_enabled` isn't MySQL syntax):

| Dialect      | Signals                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------ |
| `postgresql` | `::` casts, `bigserial`, `jsonb`, `timestamptz`, `AS ENUM`, `CREATE EXTENSION`                               |
| `mysql`      | backticks, `ENGINE=`, `AUTO_INCREMENT`, `UNSIGNED`, `CHARSET`                                                |
| `sqlite`     | `AUTOINCREMENT`, `WITHOUT ROWID`, `STRICT`, `PRAGMA`                                                         |
| `sqlserver`  | `GO` lines, `[bracketed]` names, `NVARCHAR`, `IDENTITY(`, `DATETIME2`, `CLUSTERED`, `sp_addextendedproperty` |
| `oracle`     | `/` lines, `VARCHAR2`, `NUMBER(`, `SYSDATE`, `.NEXTVAL`, `CASCADE CONSTRAINTS`                               |

When none or more than one dialect's syntax shows, it reads the files as
PostgreSQL (or the one with the most), says so in a diagnostic, and records the
assumption in `metadata.dialect.assumed`. Configure `dialect` to settle it.

`projections explore` (and `adopt`) sets `dialect` in the definition it proposes
when the application names exactly one database family. It reads the family from
a database driver in `package.json` dependencies, a `Gemfile`, requirements,
`pyproject.toml`, `go.mod`, a Maven or Gradle build, or a .NET project, or from
a Prisma datasource's `provider`. npm's `devDependencies`, and manifests in
test, fixture, example and vendored directories (named in any case, so `Tests/`
as well as `tests/`), don't count. A second database (SQLite for tests in a
`Gemfile`), or one it doesn't read (H2, CockroachDB), leaves the dialect to the
files' syntax. It reads each manifest past a UTF-8 byte order mark, and
evaluates nothing a build tool would:

- **.NET.** Each `<PackageReference>` element's `Include` attribute (found by
  its exact name, wherever it is, so `IncludeAssets` isn't it) names each of its
  `;`-separated packages. A package ID counts in any case, as a driver's ID or
  one under it (`Npgsql` and `Npgsql.EntityFrameworkCore.PostgreSQL`, not
  `NpgsqlFakeTool`). A later `Remove` in the same project file removes a
  package. An item, or its `ItemGroup`, whose `Condition` is literally false
  (`false` or `'false'`, XML references such as `&apos;` decoded) doesn't count;
  any other condition isn't evaluated, so the item counts. `Update` items and
  central `PackageVersion` pins reference nothing.
- **Maven.** Only direct dependencies count: each `<dependency>` directly under
  the project's `<dependencies>`. `dependencyManagement`, the build's plugins
  and their dependencies, and profiles don't count, neither for a family nor
  against one, since whether a profile is active isn't known. Comments and CDATA
  sections are left out. A coordinate counts only when its group and artifact
  are exactly a driver's (`org.postgresql:postgresql`, Oracle's `ojdbc11`), so a
  BOM such as `postgresql-bom` isn't one. Gradle coordinates match the same way,
  and its `buildscript` block and `classpath` declarations (the build's own
  tooling) don't count.
- **Python.** Names are compared as PyPI normalizes them (`psycopg2__binary` is
  `psycopg2-binary`), and a line names a package only when the name ends at the
  line's end, a space, extras, a version, markers or `@`, so options, URLs and
  paths (`psycopg/`) name none. Poetry dependencies marked `optional = true`
  don't count. A requirements file (`requirements*.txt`, or a `.txt` under a
  `requirements` directory) counts unless its name, or a directory between it
  and its `requirements` directory, marks it as something other than the
  application's runtime: one of its `-`, `_` and `.`-separated words is `dev`,
  `develop`, `development`, `test`, `tests`, `testing`, `ci`, `docs`, `doc`,
  `lint`, `typing`, `types`, `constraints` or `local`. So `requirements.txt`,
  `requirements-prod.txt` and `requirements/base.txt` count, and
  `requirements-dev.txt`, `requirements/test.txt` and `constraints.txt` don't.

Each dialect's own rules apply:

- **Names.** PostgreSQL folds an unquoted name to lower case and Oracle to upper
  case, as they store them; a quoted name keeps its case. SQL Server and SQLite
  match table names in any case, and they and MySQL match column and constraint
  names in any case. Each dialect's own default schema is left out of names:
  PostgreSQL's `public.`, and SQL Server's `dbo.` and SQLite's `main.` in any
  case; another schema is kept, `dbo.` in PostgreSQL among them. A quoted name
  with a dot in it (`"main.users"`, `[dbo.x]`) is one name. An index is in its
  table's schema, but an Oracle index is its owner's, named with it (`s1.ix`)
  when the statement names one. A key, index or foreign key names its tables and
  columns as they were declared, however a statement spells them.
- **Batches.** A T-SQL `GO` line ends a batch, and a batch's statements need no
  semicolons; a procedure, function, trigger or view is its batch's one
  statement. An Oracle PL/SQL unit (package, procedure, function, trigger, type)
  or anonymous block runs to its `/` line. MySQL's `DELIMITER` sets what ends a
  statement, so a routine's body is one statement. Each of these is listed as
  not read, as one statement, and nothing inside it is applied.
- **SQL Server**: `IDENTITY`, `CONSTRAINT ... DEFAULT` on a column and
  `ALTER TABLE ... ADD CONSTRAINT ... DEFAULT ... FOR <column>` (dropped by its
  name), `ALTER TABLE ... ADD` without `COLUMN`, and the descriptions
  `sp_addextendedproperty` adds (`MS_Description` on a table, view or column) as
  comments.
- **Oracle**: `NUMBER`, `VARCHAR2`, `CLOB` and the other types as written,
  identity columns, `<sequence>.NEXTVAL` defaults, `ALTER TABLE ... ADD (...)`
  and `MODIFY (...)`, and `COMMENT ON`.
- **SQLite**: a primary-key column may hold NULL unless it is declared
  `NOT NULL`, is an `INTEGER PRIMARY KEY` or is in a `WITHOUT ROWID` table.

## What it applies

Each statement is parsed on its own and applied to the schema so far, whole or
not at all: a statement with a part it doesn't read is listed as not read and
changes nothing.

- `CREATE TABLE` with its columns (type, `NULL`/`NOT NULL`, `DEFAULT`,
  `PRIMARY KEY`, `UNIQUE`, `REFERENCES`, `CHECK`, `COLLATE`, `COMMENT`,
  identity, `AUTO_INCREMENT`/`AUTOINCREMENT` and generated columns) and its
  table constraints (primary, unique, foreign and exclusion keys, checks and
  MySQL's inline `KEY`/`INDEX`), plus MySQL's table options and SQLite's
  `WITHOUT ROWID` and `STRICT`. `IF NOT EXISTS` on a table that exists changes
  nothing.
- `ALTER TABLE`: add, drop, rename and retype columns (`ALTER COLUMN ... TYPE`,
  MySQL's `MODIFY` and `CHANGE` with `FIRST`/`AFTER`), set and drop defaults and
  `NOT NULL`, add and drop constraints, foreign keys, indexes and the primary
  key, rename constraints and the table. Keys to a renamed table or column
  follow it, and a dropped column takes its indexes and keys with it. For
  PostgreSQL, `DROP CONSTRAINT ... CASCADE` follows the index a foreign key
  bound to at declaration. A table rename keeps the generated primary key name.
  Extractions from v0.12.0 can still show keys that the database dropped. For
  histories with these drops, re-extract both revisions with the same updated
  CLI so a replay correction doesn't look like a new schema change.
- `CREATE INDEX` (unique, partial, expression, `USING`, `INCLUDE`, per-column
  order and collation), `ALTER INDEX ... RENAME`, `DROP INDEX`. A key's columns
  may have an order and a collation too.
- `CREATE VIEW` and `CREATE MATERIALIZED VIEW` as `view` entities with their
  `definition`; `DROP VIEW`.
- `CREATE TYPE ... AS ENUM`, `ALTER TYPE ... ADD VALUE` (with `BEFORE`/`AFTER`),
  `RENAME VALUE` and `RENAME TO`; `DROP TYPE`.
- `RENAME TABLE`, `DROP TABLE`, `COMMENT ON` tables, views, columns, indexes and
  types, and `CREATE EXTENSION` (in `metadata.extensions`).

Session settings, transactions, grants, ownership and schemas are passed over;
sequences are listed in `metadata.sequences`. Anything else (functions,
procedures, triggers, policies, rows changed by `INSERT` or `UPDATE`, and
statements the parser can't read) is listed in `metadata.skipped` with its
`source`, `line`, `kind` and first line, up to 500 (`metadata.skippedCount`
counts them all). A `CREATE TABLE` or `ALTER TABLE` it can't read leaves a table
missing or wrong, so past 500 it takes the place of the last other statement
listed, and it comes first among the 20 that are diagnostics (one more sums up
the rest) and among the kinds the limitation counts. A statement's `kind` is
named from its first word, past a stray character before it. A file that can't
be tokenized at all (an unclosed string) is a note, and the files after it are
still applied. A change to something that doesn't exist (dropping a missing
table, adding a column twice) is a note in `metadata.notes` and a diagnostic,
never a failure.

**Unknown column types.** A column whose type the dialect doesn't have and
nothing declares is a diagnostic, and is listed in `metadata.unknownTypes` with
its `table`, `column`, `type`, `source` and `line` (`metadata.unknownTypeCount`
counts them). It's most often a typo that still parses: PostgreSQL's
`ALTER TABLE orders ADD COLUM oops` adds a column named `colum` of type `oops`,
since `COLUMN` is optional there. The check is built to stay quiet on real
schemas:

- It runs only for PostgreSQL and MySQL, and only when the dialect is chosen or
  the files show syntax only it writes, never when it's assumed:
  `DOUBLE PRECISION`, `SERIAL` and backtick-quoted names, which other dialects
  write too, don't count. SQLite takes any name as a type, and SQL Server and
  Oracle aren't checked.
- Only a type the parser keeps by name is checked; a schema-qualified or quoted
  name is taken as declared elsewhere.
- Declared types are those any file's text creates (`CREATE TYPE`,
  `CREATE DOMAIN`, in a `DO` block or a string of dynamic SQL too) or renames to
  (`ALTER TYPE ... RENAME TO`), a range type's multirange type, enums, tables
  and views, the column types of widely used PostgreSQL extensions (`citext`,
  `hstore`, `ltree`, PostGIS, pgvector and others) whether or not the files
  create them, and `inputs.types`.
- A file that creates a PostgreSQL extension whose types it doesn't know turns
  the check off.

One diagnostic names each unknown type, its first column and how many more have
it, up to 20 types, and a line in `metadata.limitations` (which the viewer shows
in About this projection) counts the columns. The column is still drawn as
written; it's a warning and never fails the extraction.

Migration tools' bookkeeping tables are left out: `flyway_schema_history`,
`schema_version`, `schema_migrations`, `goose_db_version`,
`atlas_schema_revisions`, `databasechangelog`, `databasechangeloglock`,
`__diesel_schema_migrations`, `_sqlx_migrations`, `knex_migrations`,
`knex_migrations_lock`, `ar_internal_metadata` and SQLite's `sqlite_*`.

## What the extraction contains

- `table` and `view`: `table:customers`, `view:active_products`, a name in
  another schema kept whole (`table:audit.events`); the dialect's own default
  schema (PostgreSQL's `public.`, SQL Server's `dbo.`, SQLite's `main.`) is left
  out. Data: the `namespace` a name in another schema is in (`audit`), the
  table's `comment`, `charset`, `collation`, `temporary`, `unlogged`,
  `withoutRowid`, `strict` and other `options` as written; a view's `definition`
  and `materialized`.
- `column`: `column:table%3Acustomers/email`. Data: `table`, `type` (the SQL
  type lower-cased, an enum type by its own name: `varchar(64)`, `timestamptz`,
  `text[]`, `invoice_status`), `nullable`, `primaryKey`, `hasDefault`, `default`
  (as written: `now()`, `'draft'`), `autoIncrement` (`identity` too for
  `GENERATED ... AS IDENTITY`), a generated column's `generated` and `stored`,
  `comment` and `collation`. A column of an enum type links to it (`enum-type`).
- `enum`: `enum:invoice_status`, its `values` in order, and the `namespace` a
  name in another schema is in.
- `constraint`: `constraint:table%3Ainvoices/unique/invoices_number_key`, an
  unnamed one by its expression or columns. The first unnamed index keeps that
  ID; later collisions use the normalized predicate (empty for a plain index).
  Removing or reordering the first declaration can therefore change which index
  owns the original ID. For example, v0.12.0 recorded only the first of two
  unnamed indexes on `t(x)` with predicates `x > 0` and `x < 0`. Comparing that
  extraction with a new one can report an unchanged index as added or miss the
  removal of the second index. Re-extract both revisions with the same updated
  CLI when indexes collide; the old extraction lacks that history. Data:
  `table`, `type` (`primary-key`, `unique`, `index`, `check`, `exclusion` or
  `foreign-key`), `columns`, `databaseName`, and `expression`, `where`, `using`,
  `include`, `order`, `collation`, `opclass`, `length`, `indexType`,
  `nullsNotDistinct`, `deferrable` and `notValid` as declared; a foreign key's
  `target`, `references`, `onDelete` and `onUpdate` (`cascade`, `set null`,
  `restrict`, ...).
- Relationships: `contains`, `constrains`, `references`, `foreign-key` and
  `enum-type`.
- `metadata`: `authority`, `dialect` (its `name`, whether it was `detected`, the
  `signals` it was detected by and any `assumed`), `layout`, `sources` (schema
  files), `sequences`, `migrations` (each `source` and `version`, in order),
  `ignored` (files that don't run, with why), `extensions`, `skipped`,
  `skippedCount`, `notes` and `limitations`.

## Extending

Teams often encode conventions in their SQL that no database knows: an owner in
a comment above each table, a tag beside each column that holds personal data, a
helper function their migrations call. Read them with a stage of your own on top
of the built-in. The extension is a custom extractor: a small Rust program that
runs the library's `run` with the default composition and your stages. It draws
every table, column and key the built-in draws, under the same IDs, plus what
your stages add:

```rust
use projections_extractor_sql_ddl::{STAGE_APPLY, Stage, defaults};

fn main() -> std::process::ExitCode {
    // `-- @owner growth` above a CREATE TABLE, and `-- @pii` beside a column.
    let tags = Stage::new("tags", |database| {
        for table in &mut database.schema.tables {
            let owner = table.comments.iter().find_map(|c| c.strip_prefix("@owner ")).map(str::to_owned);
            if let Some(owner) = owner {
                table.data.insert("owner".into(), owner.into());
            }
            for column in &mut table.columns {
                if column.comments.iter().any(|c| c == "@pii") {
                    column.options.insert("pii".into(), true.into());
                }
            }
        }
        Ok(())
    });
    projections_extractor_sql_ddl::run(|options| defaults(options).after(STAGE_APPLY, [tags]))
}
```

```json
{
  "id": "schema",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/schema/Cargo.toml"],
    "sources": ["tools/schema"]
  },
  "renderer": "database"
}
```

**Without Rust (experimental):** the same stage can be a
[Starlark script](../../../docs/guides/starlark-scripts.md#sql-schemas) the CLI
runs itself, with no toolchain or build. The definition names the built-in and
the script, and runs with `--trust`:

```python
load("@projections/sql", "sql")
load("@projections/sdk/extractor", "stage")

def pipeline(options, inputs):
    return sql.defaults(options).after(sql.APPLY, stage("acme/tags", tags))

def tags(context):
    for table in context.tables():
        for comment in table["comments"]:
            if comment.startswith("@owner "):
                context.value(table["name"], "owner", comment[len("@owner "):])
        for column in table["columns"]:
            if "@pii" in column["comments"]:
                context.value(table["name"], "pii", True, column = column["name"])
```

```json
{
  "id": "schema",
  "extractor": { "builtin": "sql-schema", "script": ".github/projections/schema/extract.star" },
  "renderer": "database"
}
```

[`tests/script.rs`](tests/script.rs) checks that a script's conventions give
exactly the extraction the same stage in Rust does.

The [`sql-ddl` README](../sql-ddl/README.md) describes the library (parse,
order, apply and model), the stages, statement handlers, and the complete
example its extension conformance test runs.

## Tests

```sh
npm run tools -- test projections-extractor-sql-schema
```

`tests/fixtures` holds synthetic projects: `billing` (golang-migrate,
PostgreSQL) at two revisions, `catalog` (Flyway, MySQL), `notes` (dbmate,
SQLite), `inventory` (a hand-written PostgreSQL `schema.sql`), `sqlc` (goose
migrations an sqlc configuration names), `crm` (Flyway, SQL Server) and
`library` (Liquibase formatted SQL, Oracle) at two revisions each, `warehouse`
(an SSDT project), `renames` (constraint and index renames that share a name)
and `circulation` (a hand-written PostgreSQL `schema.sql` in two schemas, whose
keys reach across them) at two revisions. The `database` renderer's
`sql-billing` and `sql-circulation` scenario fixtures are the billing and
circulation extractions; regenerate them with
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-sql-schema`.
`tests/output.rs` pins the extraction (or failure) and diagnostics for each
fixture and input in `tests/fixtures/goldens`, byte for byte.

### Against real databases

sql-schema re-implements what PostgreSQL and SQLite do when they apply DDL, so
`tests/databases` checks it against them: every PostgreSQL and SQLite fixture,
and each script in `tests/databases/cases` (its first line names its dialect,
`-- dialect: sqlite`), runs through sql-schema's pipeline, which records the SQL
it applied, and through a new database, statement by statement. The test reads
each database's catalog back (tables, columns with their types, nullability,
defaults and generated expressions, keys and indexes with their columns, order
and predicates, checks, foreign keys and enums), brings both sides to the same
form and fails where they disagree:

```sh
npm run tools -- test projections-extractor-sql-schema --filter agrees_with_the_model
```

It needs the `sqlite3` shell and PostgreSQL's `initdb`, `pg_ctl` and `psql` on
`PATH` (or `PROJECTIONS_SQL_POSTGRES_BIN` naming their directory, such as
`/usr/lib/postgresql/18/bin`). It starts a PostgreSQL server of its own in a
temporary directory, listening only on a Unix socket there, never on a TCP port,
and stops and removes it when it ends (or, if the test process is killed first,
on its next run); it never touches another server or database.
`PROJECTIONS_SQL_POSTGRES_URL` names throwaway servers, separated by spaces, to
run the cases in as well, such as other versions in containers; the test only
creates and drops databases of its own in them. A missing program skips the test
with a message; `PROJECTIONS_SQL_DATABASES=1` makes it fail instead.

In CI, the Linux Rust suites run it on the runner's SQLite and PostgreSQL (a
server the test starts), and on PostgreSQL 16 and 19, the oldest it pins and the
newest, in containers. The other jobs skip it.

`tests/databases/known-divergences.txt` lists where the model and a database are
known to disagree, each with why. A difference it doesn't list fails, and a
listed one that no longer differs fails until its line is removed. It's recorded
debt: a line records a gap the model on `main` already has, added with the case
that first finds it, never one a change introduces. Add a script to `cases/` for
a divergence you find, so it stays fixed.

`tests/databases/generate.rs` also generates short random sequences of the
statements migrations write (tables, columns, keys, checks, indexes, partial
indexes and foreign keys created, altered, renamed and dropped) and runs each
through the model and the databases, to find what nobody wrote a case for. Only
a sequence the database runs without rejecting a statement counts. A sequence
the two disagree on fails the test with its seed and a minimized script; turn it
into a script in `cases/`. Every run explores a fixed set of seeds and a few new
ones:

```sh
npm run tools -- test projections-extractor-sql-schema --filter generated_ddl
PROJECTIONS_SQL_GENERATED_SEED=<seed> cargo test -p projections-extractor-sql-schema --test databases <engine>_agrees_with_the_model_on_generated_ddl
PROJECTIONS_SQL_GENERATED_RANDOM=1000 cargo test -p projections-extractor-sql-schema --test databases generated_ddl
```

The second runs one seed again in one engine, `sqlite` or `postgresql`, as the
failure names it: each engine generates its own sequence from a seed, so the
failure prints the whole command. It fails, saying why, when the database
rejects its sequence, so a replay never passes having compared nothing; the
third explores a thousand new seeds rather than a few. The generator steers
around each gap `known-divergences.txt` lists, while its case is listed: once a
gap is fixed and its lines go, it generates that again.
