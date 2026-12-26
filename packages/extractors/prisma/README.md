---
description: "The core of prisma-schema, public so a team composes its own documented conventions on top"
---

# Prisma

`projections-extractor-prisma` is the core of the
[`prisma-schema`](../prisma-schema/README.md) built-in, public so a team can
encode its own schema conventions on top of it rather than fork it. The built-in
is this crate's default composition:

```rust
projections_extractor_prisma::extract(cx, projections_extractor_prisma::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `main`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_prisma::main(|options| defaults(options).after(STAGE_ENTITIES, [conventions()]))
}
```

It parses the Prisma Schema Language itself, with no Node or Prisma, and uses
the [Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-prisma = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
serde_json = "1"
```

## The core

- `parse(source, path, file)` parses one schema file into its `Block`s
  (`datasource`, `generator`, `model`, `view`, composite `type` and `enum`),
  each with its `Field`s or `EnumValue`s, `Attribute`s and `Span`.
- `resolve(files)` resolves the `File`s of a schema into one validated `Schema`:
  its `Model`s with their `ModelField`s (each of a `Kind`, with its `Relation`)
  and `Index`es, its `Enum`s and its provider.
- `extraction(schema, paths)` draws a schema as `database/v0` entities and
  relationships, and `extract_sources(sources)` runs all three on files in
  memory. `table_id(model)`, `column_id(model, field)` and
  `enum_id(schema, index)` are the IDs it draws them under, and `database_type`
  the type it shows for a field.
- `schema_files(cx, files, selected)` finds the schema files as the built-in
  does.

### Prisma 8 contracts

A Prisma 8 schema (its first line `// use prisma-8`, or the legacy
`// use prisma-next`; `is_prisma_8(source)`) isn't parsed. The files stage reads
the `contract.json` Prisma emits from it, which the project commits: the one
Prisma writes beside it by default (`prisma/contract.prisma` emits
`prisma/contract.json`), else the revision's only `contract.json` outside
`migrations/` and `node_modules/`. Then `sources` is that contract alone. The
parse stage reads it (format version 1, SQL targets only; no `files`), and the
resolve stage resolves it into the `Schema` a Prisma 7 schema with the same
tables resolves to: each table a `Model` by its domain model's name, each column
a `ModelField` with the Prisma scalar its codec reads, its native type when that
isn't the scalar's default, and its default; each foreign key a relation field,
and each implicit many-to-many relation's join table the relation. So the
entities stage draws it with the same IDs. Items' `Span`s have line 0, and their
evidence names the contract without a line. An `Index` Prisma 8 named itself has
the `prefix` it hashed into its name, and is identified by its columns with
their orders (`IndexField::sort`, `desc nulls last`), its `method` and its
`options` and its `predicate` (`["placed_at" desc nulls last] using btree`,
`["slug"] using btree with {"fillfactor":"70"}`), as Prisma tells its indexes
apart; an expression index has its SQL as `expression` and no fields, and is
identified by that SQL (`"lower(handle)"`). The SQL and option values in an
identity are compared as Prisma compares them (its `normalizeSqlBody` and
`normalizeIndexOptionValue`), so a respelling keeps the ID. `Index` and
`Database` are `#[non_exhaustive]`: build an `Index` with `Index::new` and set
its fields.

### Documentation comments

Prisma accepts no attributes of a team's own, so teams write their conventions
in documentation comments (`/// @pii`, `/// @audited`), which Prisma keeps with
what they document. The parser does too: each block, field and enum value has
the `docs` on the lines just above it (without the `///` and one space), and the
resolved `Model`, `ModelField` and `Enum` keep them. A run of comments a blank
line separates from a declaration isn't its, and a `///` after code on its line
belongs to that line. The built-in draws no docs; a stage reads them.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the schema files' `sources`, their parsed `files`, the resolved
`schema`, the `entities`, `relationships` and more `metadata`, the `budget` its
conventions' hooks share and the entities as `drawn` before them, which those
hooks see. `defaults(options)` is, in order:

| Stage                       | What it does                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `prisma-schema/files`       | Finds the schema files (`inputs.schema`, `inputs.schemas` or every `.prisma` file) and reads them, or a Prisma 8 schema's contract. |
| `prisma-schema/parse`       | Parses each file into its blocks, with their documentation comments, or reads the contract.                                         |
| `prisma-schema/resolve`     | Resolves the blocks, or the contract, into one validated data model.                                                                |
| `prisma-schema/entities`    | Draws each table and view, its columns, keys and indexes, the relations, and the enums.                                             |
| `prisma-schema/conventions` | Draws the definition's `inputs.conventions` on the entities; nothing without them.                                                  |

Each stage has a factory that makes it: `files(schemas)`, `parse_stage()`,
`resolve_stage()`, `entities()` and `conventions(fields)`. `defaults(options)`
builds the pipeline from them, giving the files stage the schema files and the
conventions stage the definition's field conventions of `Options`, which
`options(definition)` reads once from the definition's inputs, conventions
included; no stage reads the inputs while it runs. The files stage and
`schema_files` check the schemas as the inputs are checked, and the conventions
stage and a convention's own stage (`conventions::tag`, `conventions::hook`,
`conventions::stage`) check their fields as the definition's conventions are
checked (`conventions::check_fields`).

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Change the blocks after `parse`, the data model
after `resolve`, or annotate the entities after `entities`. With
`inputs.snapshot`, the extraction is the pre-exported schema and no stage runs.

## Conventions

The built-in's tier 1 and 2 conventions (`inputs.conventions`; see the
[`prisma-schema` README](../prisma-schema/README.md#conventions)) are the
`conventions` module: `conventions::read` checks a definition's, and each one
builds a stage, `conventions::tag(key, on, tag)` for a documentation tag and
`conventions::hook(key, on, source)` for a CEL hook, which a custom extractor
composes as it would its own. The `conventions` stage runs a definition's. The
extension conformance test checks each against the hand-written stage it stands
for.

## Extending

This stage reads a team's conventions from documentation comments: `/// @pii`
marks a field's column as personal data, and `/// @audited` a model's table as
audited, in their entities' data:

```rust
use projections_extractor_prisma::{STAGE_ENTITIES, Stage, column_id, defaults, table_id};
use serde_json::json;

fn conventions() -> Stage {
    Stage::new("house-conventions", |database| {
        let tagged = |docs: &[String], tag: &str| docs.iter().any(|line| line.trim() == tag);
        let mut marks: Vec<(String, &str)> = Vec::new();
        for model in &database.schema.models {
            if tagged(&model.docs, "@audited") {
                marks.push((table_id(model), "audited"));
            }
            for field in model.fields.iter().filter(|field| field.is_column() && tagged(&field.docs, "@pii")) {
                marks.push((column_id(model, &field.name), "pii"));
            }
        }
        for entity in &mut database.entities {
            for (id, key) in &marks {
                if entity["id"] == *id {
                    entity["data"][*key] = json!(true);
                }
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_prisma::main(|options| defaults(options).after(STAGE_ENTITIES, [conventions()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes this stage on top of the default and checks that every entity
the built-in draws is there, unchanged, beside the conventions' data.

## Tests

```sh
cargo test -p projections-extractor-prisma
```

The built-in's output, pinned on its fixtures, is
[`prisma-schema`](../prisma-schema/README.md#tests)' test.
