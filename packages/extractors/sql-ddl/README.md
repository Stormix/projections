---
description: "The core of sql-schema, public so a team composes its own schema conventions on top, and the SQL reader rails-schema shares"
---

# SQL DDL

`projections-extractor-sql-ddl` reads SQL DDL statically, with
[sqlparser](https://crates.io/crates/sqlparser), into the `database/v0` model
the [`database`](../../renderers/database/README.md) renderer draws. It is the
core of the [`sql-schema`](../sql-schema/README.md) built-in, public so a team
can encode its own schema conventions on top of it rather than fork it, and the
reader [`active-record`](../active-record/README.md) reads Rails'
`db/structure.sql` with. Nothing in it executes SQL or connects to a database.

The built-in is this crate's default composition:

```rust
projections_extractor_sql_ddl::extract(cx, projections_extractor_sql_ddl::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_sql_ddl::run(|options| defaults(options).after(STAGE_APPLY, [tags()]))
}
```

Add it from this repository at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-sql-ddl = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The library

Each part is public and typed, and usable without the others:

- **Parse**: `Script::parse(source, path, dialect)` tokenizes a file in a
  `Dialect` (`Postgres`, `Mysql`, `Sqlite`, `MsSql`, `Oracle`), folds unquoted
  names as PostgreSQL and Oracle store them (`Script::parse_dump` keeps them,
  and splits a dump at its semicolons alone), and splits it into statements: at
  semicolons, T-SQL's `GO` lines and the statements a batch holds without
  semicolons, Oracle's `/` after a PL/SQL block, and MySQL's `DELIMITER`;
  `statements()` gives each `Statement`: its `tokens` (with the source text
  between them, so an expression is kept as written), its `comments`
  (`leading()` are those on the lines above it), its `kind()`
  (`CREATE FUNCTION`) and sqlparser's tree in `ast`, `None` when the parser
  doesn't read all of it; text the tokenizer can't read (an unclosed string or
  comment) fails with a `SyntaxError` naming the file and line.
  `Dialect::detect(sources)` chooses a dialect by the syntax only one writes,
  and says when that's an assumption; `Dialect::of_dump` by what pg_dump,
  mysqldump and sqlite3 write.
- **Order**: a `Layout` (`Flyway`, `GolangMigrate`, `Dbmate`, `Goose`,
  `Liquibase`, `Atlas`, `DbUp`, `Reylo`, `Numbered`) orders a directory's files
  as its tool runs them (`order(files)`, which fails only on a Reylo lock it
  can't read), keeping only the SQL that runs with its line numbers;
  `Layout::detect(files)` chooses one. Reylo's order comes from `reylo.lock`
  beside the directory (passed in `files` with it; one inside the directory
  isn't passed); `detect` picks Reylo from that lock only when every SQL file is
  named as a Reylo migration.
- **Apply**: `apply(schema, statement, source, dialect, rules)` makes one
  statement's change to a `Schema`: its `tables` (each `Table` with its
  `columns`, `constraints`, `data`, `settings` and `comments`), `foreign_keys`,
  `enums` and `extensions`, with each item's `Origin`. It returns whether it
  read the statement; one it didn't changes nothing, and the caller lists it
  (`Schema::skip`). `Rules` say which tables are left out (`excluded`), and
  which statements and `ALTER TABLE` operations are applied (a statement with
  one that isn't is not read). `ignorable(words)` names what sessions and tools
  write around a schema (`SET`, `BEGIN`, `GRANT`, sequences);
  `bookkeeping(table)` the migration tools' own tables.
  `read(files, dialect, rules)` applies files in order without a revision.
  `Schema::finish` resolves foreign keys that name no columns to their target's
  primary key, and names every table and column a key, index or foreign key
  refers to as it was declared.
- **Names**: `names::name(dialect, name)` names a table, view or index as the
  dialect does: without the dialect's own default schema (PostgreSQL's `public`,
  and SQL Server's `dbo` and SQLite's `main` in any case), and with a quoted
  identifier that holds a dot (`"main.users"`, `[dbo.x]`) kept as one name,
  written quoted. `names::split(name)` gives a name's schema and the rest, and
  `model::namespace(name)` the schema a table or view is in, which the model
  draws as its `data.namespace`. An enum's is read from its identifiers when
  it's created (`billing."invoice.state"` is in `billing`) and kept in its data.
- **Types**: `types::unknown(schema, dialect, declared)` lists the columns whose
  type PostgreSQL or MySQL doesn't have and nothing declares, most often a typo
  that still parses (`ADD COLUM oops` adds a column `colum` of type `oops`).
  `types::declarations(sources)` names the types, tables and extensions the
  files' text creates (`CREATE TYPE`, `CREATE DOMAIN`, `CREATE TABLE`,
  `CREATE VIEW` and `CREATE EXTENSION`, in a `DO` block too), past comments and
  without taking a string literal's text for an extension. A column changed to a
  new type is reported where its type was last set (`Column::type_origin`).
  Enums, tables and views count as declared, and so do the column types of
  widely used extensions (`citext`, `hstore`, PostGIS, pgvector and others:
  `types::POSTGRES_EXTENSION_TYPES`), whether or not the files create them. A
  schema-qualified or quoted type is taken as declared elsewhere. The check
  stays off when the dialect is assumed rather than chosen or shown by the
  files' syntax, for SQLite (which takes any name as a type), SQL Server and
  Oracle, and when a file creates an extension whose types it doesn't know.
- **Model**: `model::draw(schema, evidence, emitter)` draws the schema with the
  SDK's [`Emitter`](../sdk/README.md); `table_id`, `enum_id`, `shown_type`,
  `column_data`, `table_data`, `constraint` and `foreign_key_data` are each
  item's ID and data as the extraction writes them.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the SQL `files` in order (each a `SqlFile`: its `path`, the
`sql` that runs, its `version` and `kind`), the `layout`, `ignored` files, the
`dialect` and its `detection`, the `schema` applied, the `emitter` and more
`metadata`. `defaults(options)` is, in order:

| Stage                | What it does                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------- |
| `sql-schema/files`   | Finds the schema files and migration directories (inputs, sqlc's configuration or discovery) and orders them. |
| `sql-schema/dialect` | Chooses the dialect: the one given, one already set (sqlc's `engine`, or a stage's), else detected.           |
| `sql-schema/apply`   | Applies each file's statements with its `handlers`, then `apply` by its `rules`; lists those it doesn't read. |
| `sql-schema/types`   | Reports each column whose type the dialect doesn't have and nothing declares (`types::unknown`).              |
| `sql-schema/tables`  | Draws the enums, tables, views, columns, keys, indexes, checks and foreign keys.                              |

Each stage has a factory that makes it: `files(schema, migrations, layout)`,
`dialect_stage(dialect)`, `apply_stage(exclude, apply)`, `types_stage(types)`
and `tables()`. `defaults(options)` builds the pipeline from them, giving each
stage its part of `Options`, which `options(definition)` reads once from the
definition's inputs, and the apply stage `Apply::default()`; no stage reads the
inputs while it runs. Each stage checks what it's given as its input is checked,
entry by entry, before it reads anything (the files stage resolves its paths
against the project as the inputs' are).

An `Apply` is what the apply stage applies statements with: its `rules` (which
statements and tables it applies; by default every statement it knows, without
migration tools' bookkeeping tables) and a team's `handlers`, each a `Handler`
that sees every statement first, those the default passes over included, and
returns whether it read it. A team's handlers, rules or more type names are the
apply or types stage made with them in place of the built-in's:
`.replace(STAGE_APPLY, apply_stage(options.exclude.clone(), apply))`, or
`.replace(STAGE_TYPES, types_stage([options.types.clone(), ours].concat()))`.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have fails, naming the stages it has.
Set the dialect before `apply`; read conventions from the schema after `apply`;
change or add to entities after `tables`. Items an extension adds use an ID
prefix of its own, never the built-in's (`table:`, `view:`, `enum:`, `column:`,
`constraint:`).

## Extending

This extension reads two comment conventions and one helper. `-- @owner <team>`
above a `CREATE TABLE` names the team that owns the table, and `-- @pii` beside
a column (after it on its line, or on the line above) marks personal data. The
team's migrations also call `SELECT create_audit_trigger('<table>')`, a helper
of its own, which a handler reads as the table being audited. The built-in
passes over the `SELECT` and keeps the comments in `Table::comments` and
`Column::comments` without drawing them:

```rust
use projections_extractor_sql_ddl::sqlparser::ast::Statement as Sql;
use projections_extractor_sql_ddl::{Apply, Handler, STAGE_APPLY, Stage, apply_stage, defaults};
use serde_json::json;

fn tags() -> Stage {
    Stage::new("tags", |database| {
        for table in &mut database.schema.tables {
            let owner = table.comments.iter().find_map(|c| c.strip_prefix("@owner ")).map(str::to_owned);
            if let Some(owner) = owner {
                table.data.insert("owner".into(), json!(owner));
            }
            for column in &mut table.columns {
                if column.comments.iter().any(|c| c == "@pii") {
                    column.options.insert("pii".into(), json!(true));
                }
            }
        }
        Ok(())
    })
}

fn audit_triggers() -> Handler {
    Box::new(|schema, statement, _source| {
        let Some(Sql::Query(_)) = &statement.ast else { return false };
        let text = statement.tokens.text(0, statement.tokens.len() - 1);
        let Some(table) = text.strip_prefix("SELECT create_audit_trigger('").and_then(|t| t.strip_suffix("')")) else {
            return false;
        };
        match schema.table_mut(table) {
            Some(table) => {
                table.data.insert("audited".into(), json!(true));
                true
            }
            None => false,
        }
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_sql_ddl::run(|options| {
        let apply = Apply { handlers: vec![audit_triggers()], ..Apply::default() };
        defaults(options)
            .replace(STAGE_APPLY, apply_stage(options.exclude.clone(), apply))
            .after(STAGE_APPLY, [tags()])
    })
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that every
table, column, key and link the built-in draws is there, unchanged, beside what
the conventions add.

## Follow-up

`laravel-database` reads Laravel's schema dumps with a tokenizer of its own
(`src/dump*`); it can move onto this library's parse and apply steps later.

## Tests

```sh
cargo test -p projections-extractor-sql-ddl
```

The built-in's output, pinned on its fixtures, and its schema tests are
[`sql-schema`](../sql-schema/README.md#tests)'s tests; Rails' `db/structure.sql`
reading is [`rails-schema`](../rails-schema/README.md)'s.
