---
description: A Prisma data model as a database schema (database/v0)
---

# Prisma schema — `database/v0`

`prisma-schema` describes a Prisma data model as `table`, `view`, `column`,
`constraint` and `enum` entities. `contains`, `constrains`, `references`,
`foreign-key`, `enum-type` and `many-to-many` relationships connect them. Every
column has a string `data.type`. The extraction is the schema's **desired
model**, not the actual database, migrations, drift or generated SQL.

```json
{
  "id": "database",
  "extractor": "prisma-schema",
  "inputs": { "schema": "prisma/schema" }
}
```

- `inputs.schema`: one repository-relative schema file, or a schema folder.
- `inputs.schemas`: a nonempty array of schema files or folders; takes
  precedence over `schema`.
- A folder contributes every `.prisma` file beneath it, including nested
  folders, as Prisma's multi-file schemas (`prismaSchemaFolder`, and the
  `prisma/schema` folder convention) do. Files are combined into one schema in
  sorted path order; the order doesn't affect the result.
- Without either input, all of the repository's `.prisma` files form one schema.
  Select explicitly when a repository contains independent schemas.
- `inputs.snapshot`: a pre-exported `database/v0` extraction; see below.

- `inputs.conventions`: data fields from documentation tags or CEL hooks; see
  [Conventions](#conventions).

The built-in is composable: it is the default composition of the public
[`prisma`](../prisma/README.md) library's stages, and this crate only describes
it. A team's conventions, written in documentation comments such as `/// @pii`,
are data in its definition ([Conventions](#conventions)) or, beyond what data
and hooks can say, stages it adds in a small custom extractor
([Extending](#extending)).

## How schemas are read

Projections parses Prisma Schema Language itself, in Rust. Extraction needs no
Node.js, no Prisma installation, no database and no trust, and runs no
generators or configuration programs. Datasource URLs and environment variables
are never read or included.

This is a deliberate exception to the rule that extractors use the examined
project's own installed tools. Prisma has no stable public API for its schema:
the schema engine WebAssembly inside the `prisma` package is internal, and its
calling convention has changed between releases without notice. The schema
language, by contrast, is Prisma's documented, stable format. Prisma releases
that add new schema syntax may need a Projections update; until then such
schemas fail explicitly rather than being approximated.

The parser covers:

- `datasource` (its `provider`; `postgres` is read as `postgresql`) and
  `generator` blocks, whose other properties are accepted and ignored.
- `model`, `view`, composite `type` and `enum` blocks; `//` and `///` comments.
- Field types, `?` optional and `[]` list modifiers, `Unsupported("...")`.
- `@id`, `@unique`, `@default`, `@relation`, `@map`, `@updatedAt`, `@ignore`,
  `@db.*` native types, `@@id`, `@@unique`, `@@index`, `@@fulltext`, `@@map`,
  `@@schema` and `@@ignore`, with their arguments: `map`, `name`, `fields`,
  `references`, `onDelete`, `onUpdate`, `sort`, `length`, `ops`, `type` and
  `clustered`.
- One-to-one, one-to-many, self and many-to-many relations, named or unnamed.

Malformed or inconsistent schemas fail with the file and line: syntax errors,
unknown types, attributes or arguments, duplicate names, relations without
exactly one opposite field, relation or index fields that don't exist, invalid
default values, models without a unique criterion, more than one datasource and
unknown providers. Connector-specific capability checks, such as whether a
database supports a native type or index algorithm, are left to Prisma; run
`prisma validate` for them.

## What the extraction contains

- `table`: identified by database namespace (`@@schema`) and table name
  (`@@map`, otherwise the model name). Data: `namespace`, `provider`.
- `view`: a `view` block, identified by its database namespace and name, as for
  tables. Its columns and constraints belong to it as a table's do. Data:
  `namespace`, `provider`.
- `column`: identified by table and column name (`@map`, otherwise the field
  name). Data: `type` (scalar or enum ID), `nativeType` (`[name, [args]]`),
  `databaseType` (the `@db.*` native type as the database names it:
  `@db.VarChar(200)` is `varchar(200)`, `@db.DoublePrecision` is
  `double precision`, MySQL's `@db.UnsignedInt` is `int unsigned`; `null`
  without one), `nullable`, `list`, `hasDefault`, `default`, `updatedAt`.
- `constraint`: identified by table, kind and database name (`map`), or ordered
  columns when unnamed; foreign keys also name their target table. Data: `type`
  (`primary-key`, `unique`, `index` or `foreign-key`); `fields` with
  `sortOrder`, `length` and `operatorClass`; `indexType` (`normal` or
  `fulltext`), `algorithm`, `clustered`, `databaseName`; foreign keys'
  `columns`, `target`, `references`, `onDelete`, `onUpdate`.
- `enum`: identified by database name (`@@map`), within its database namespace
  when multiSchema's `@@schema` names one (`enum:<schema>/<name>`). Data:
  `values`, using mapped value names; `namespace`.

Defaults are literals, or `{name, args}` for functions such as
`autoincrement()`, `uuid()` (`args: [4]`), `cuid()` (`args: [1]`), `nanoid()`,
`now()` and `dbgenerated(...)`. `BigInt` defaults are strings, `DateTime`
defaults are normalized RFC 3339 strings, and enum defaults use mapped value
names.

Implicit many-to-many relations are `many-to-many` relationships between the two
tables, named by the relation, not invented join tables. Fields marked `@ignore`
or typed `Unsupported(...)`, models marked `@@ignore`, composite types and their
fields are not columns; an index over an `Unsupported` column keeps the column
name without a `constrains` relationship. Indexes over composite-type paths fail
explicitly.

These semantics match those of Prisma's own schema engine (`get_dmmf`), which an
earlier version of this extractor ran: the fixtures in `tests/fixtures/expected`
were produced by Prisma 6.19.3 and the tests require the parser to reproduce
them. Two departures are deliberate, because DMMF loses information the database
has: views are `view` entities rather than tables, and enums carry their
`@@schema` namespace. Changing an index's kind, a native type, a sort order, a
default or the datasource provider is a semantic change; moving or reformatting
schema files, comments, and renaming a model or field while keeping its
`@map`/`@@map` are not.

Each item's evidence names its schema file and line. Metadata records the schema
files and the extraction's limitations.

## Prisma 8

A Prisma 8 schema, marked `// use prisma-8` (or the legacy `// use prisma-next`)
on its first line, is read from the `contract.json` Prisma emits from it
(`prisma contract emit`), which the project commits: the one beside it, where
Prisma writes it by default, else the revision's only `contract.json` outside
`migrations/` and `node_modules/`. The contract is deterministic and versioned
(`formatVersion` 1), so reading it runs nothing: no Node, no Prisma, no
`--trust`. Its tables, columns, keys and enums get the IDs and data the same
model gets from a Prisma 7 schema, so a project moving from Prisma 7 keeps its
history: a codec reads as its Prisma scalar, a database type other than the
scalar's default as a native type, a key with Prisma 7's conventional name as an
unnamed one, and an implicit many-to-many relation's join table as the relation.
The late-bound namespace (`unbound`) is the default database schema. An index
Prisma 8 named itself is identified by its content, as Prisma tells its indexes
apart: its columns with their orders (or an expression index's SQL), its type,
its options and its predicate (`index/["placed_at" desc nulls last]`,
`index/["slug"] using hash`, `unique/"lower(handle)"`), as
`@githubnext/projections-prisma` identifies it, with its SQL and option values
compared as Prisma compares them. Evidence names the contract without a line,
and metadata the contract as its source.

It reads SQL contracts (PostgreSQL, MySQL and SQLite) and refuses a MongoDB one,
one of a newer format version, and a Prisma 8 schema without its contract,
saying what to commit. It reads what is committed: if `contract.json` is out of
date with its schema source, so is the extraction.

## Pre-exported extractions

`inputs.snapshot` names a repository-relative, pre-exported `database/v0`
extraction JSON file. It is read natively, requires no trust, validates graph
structure and column types, and labels its authority
`pre-exported database schema`. A pre-exported file's freshness and claims are
its producer's responsibility.

## Conventions

Prisma accepts no attributes of your own, so a team's conventions live in
documentation comments: `/// @pii` above a field that holds personal data,
`/// @owner payments` above a model. The built-in draws no comments, but
`inputs.conventions` turns them into data on the entities, with no code and no
`--trust` ([Conventions](../../../docs/contracts/conventions.md)). Use the first
that says what you mean: data, then a CEL hook (an option of this built-in),
then [a pass of your own](#extending).

**Data: a documentation tag.** `fields` names a data key, the kinds of item it
is drawn on (`table`, `view`, `column` or `enum`), and its tag, without the `@`.
The field is `true` for the tag alone and the tag's text when it has some:

```prisma
/// @audited
/// @owner payments
model Customer {
  id    Int    @id
  /// @pii
  email String @unique
  /// @retention 30
  sessionToken String?
}
```

```json
{
  "id": "database",
  "extractor": "prisma-schema",
  "inputs": {
    "schema": "prisma/schema.prisma",
    "conventions": {
      "fields": {
        "pii": { "on": ["column"], "tag": "pii" },
        "audited": { "on": ["table"], "tag": "audited" },
        "owner": { "on": ["table", "view"], "tag": "owner" }
      }
    }
  }
}
```

The `Customer` table gets `data.audited: true` and `data.owner: "payments"`, and
its `email` column `data.pii: true`.

**An expression: a CEL hook.** `value` is an expression that returns the field's
value, or `null` to leave it out. Here `@retention 30` becomes a number of days:

```json
{
  "retentionDays": {
    "on": ["column"],
    "value": "has(field.tags.retention) ? int(field.tags.retention) : null"
  }
}
```

A hook sees, by the kind it runs on:

| Variable | On                     | Fields                                                                                                                                                                             |
| -------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`  | tables, views, columns | `kind` (`prisma.model`), `id` (`model:<Name>`), `name`, `dbName` (the table or view), `view`, `namespace` (`@@schema`, or null), `docs`, `tags`                                    |
| `field`  | columns                | `kind` (`prisma.field`), `id` (`field:<Model>.<field>`), `model` (its model's ID), `name`, `dbName` (the column), `type` (scalar or enum name), `optional`, `list`, `docs`, `tags` |
| `enum`   | enums                  | `kind` (`prisma.enum`), `id` (`enum:<Name>`), `name`, `dbName`, `namespace`, `values` (database names), `docs`, `tags`                                                             |
| `entity` | every kind             | the entity as the built-in draws it: `id`, `kind`, `label`, `data` and the rest                                                                                                    |

`docs` are the documentation lines without `///`; `tags` maps each tag's name to
its text (`""` for a tag alone), so `has(field.tags.pii)` asks whether it has
one. A field can't replace data the built-in draws (a column's `type`, say), a
hook is type-checked when the definition loads, and a hook that fails when it
runs fails the extraction, naming the item and its line. Prisma names tables and
columns only with `@@map` and `@map`, so the shared `naming` convention doesn't
apply.

Each convention is a stage the library exports, `conventions::tag` and
`conventions::hook`, run by the default composition's `conventions` stage. A
team that outgrows one moves it into its own extractor with the same result.

## Extending

For what a convention can't say (a join across models, another file, state),
write a stage of your own. The library keeps the documentation comments with
each model, field and enum value, so a stage of your own after `entities` reads
them and annotates the entities they are drawn as. The extension is a custom
extractor: a small Rust program that runs the library's `main` with the default
composition and your stage. It draws every entity the built-in draws, under the
same IDs, with your data beside it. This one is the `pii` convention above,
written as code, the starting point for one that needs more:

```rust
use projections_extractor_prisma::{STAGE_ENTITIES, Stage, column_id, defaults};

fn main() -> std::process::ExitCode {
    let pii = Stage::new("pii", |database| {
        let mut marked = Vec::new();
        for model in &database.schema.models {
            for field in model.fields.iter().filter(|field| field.is_column()) {
                if field.docs.iter().any(|line| line.trim() == "@pii") {
                    marked.push(column_id(model, &field.name));
                }
            }
        }
        for entity in database.entities.iter_mut().filter(|entity| marked.iter().any(|id| entity["id"] == *id)) {
            entity["data"]["pii"] = true.into();
        }
        Ok(())
    });
    projections_extractor_prisma::main(|options| defaults(options).after(STAGE_ENTITIES, [pii]))
}
```

```json
{
  "id": "database",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/database/Cargo.toml"],
    "sources": ["tools/database"]
  },
  "renderer": "database"
}
```

The [`prisma` README](../prisma/README.md) describes the core (the parser, the
resolved model, the IDs entities are drawn under), the stages, and the example
its extension conformance test runs.

## Tests

```sh
cargo test -p projections-extractor-prisma-schema
```

`tests/output.rs` pins the extraction (or failure) and the diagnostics the
built-in writes for each fixture and input in `tests/fixtures/goldens`, byte for
byte.
