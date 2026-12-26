---
description: "The core of openrewrite-data-tables, public so a team composes its own conventions on top"
---

# OpenRewrite

`projections-extractor-openrewrite` is the core of the
[`openrewrite-data-tables`](../openrewrite-data-tables/README.md) built-in,
public so a team can encode its own conventions on top of it rather than fork
it. The built-in is this crate's default composition:

```rust
projections_extractor_openrewrite::extract(cx, projections_extractor_openrewrite::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_openrewrite::run(|options| defaults(options).after(STAGE_USES, [flags(options.root.clone())]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-openrewrite = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
serde_json = "1"
```

## The core

- `parse(text)` reads a CSV file as OpenRewrite exports it (RFC 4180, CRLF or
  LF) into a `Csv` of its `header` and `rows`; `comments(text)` reads the
  `# @name …` lines above the header, which identify a data table without
  parsing it.
- `Table` is a data table the built-in knows (`TypeUses`, `MethodCalls` and
  `DependenciesInUse`), with its columns; `read(path, text)` reads one into a
  `Read` of its rows (`None` for any other table) and `identify` says which it
  is.
- `options(definition)` reads the definition's inputs once into `Options` (the
  tables, detail, packages, projects and root, as written). A `Drawing` is how
  the tables are drawn from a revision: the detail, packages and projects, the
  definition's project, and where the tables' source paths start
  (`source_root(cx, root)`, checked as `inputs.root` is). `options.drawing(cx)`
  is the definition's: its detail and project mappings, and its package prefixes
  as the uses stage keeps them (`org.junit.*` keeps `org.junit.jupiter`), each
  checked as its input is. `drawing(cx, root)` is the default for a root,
  without the definition's settings: packages, every one kept, and no project
  mappings.
- `table_paths(cx, tables, drawing)` finds the tables: those `tables` names
  (checked as `inputs.tables` is), or the one directory that holds them, or the
  newest of several timestamped runs (`newest_run`), failing when the runs are
  one per module (`one_run_per_build`).
- `uses(graph, tables, drawing)` and `dependencies(graph, tables, drawing)` draw
  the tables into a `Graph` of entities and relationships by ID, the
  unattributed types, the unplaced projects and every source row's build module.
  `build` runs both. `project_source`, `module_of`, `source_set`, `package_of`,
  `simple_name`, `type_name` and `kept` are the rules they draw with;
  `source_id(source)` is a source file's entity ID, `Graph::module` adds a
  module and `Graph::relate` a relationship.

The built-in's entity IDs start with `module:`, `source:`, `package:`, `type:`,
`project:` and `artifact:`, and its relationship IDs with their kind
(`contains:`, `uses:`, `depends-on:`). An item a stage adds uses an ID prefix of
its own (`flag:`), so it never collides with the built-in's.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), whether the tables are `present`, the `tables` read, the CSV
files `ignored` and every other CSV file `beside` them, the `graph`, and more
`metadata`. `defaults(options)` is, in order:

| Stage                                  | What it does                                                                                          |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `openrewrite-data-tables/tables`       | Finds the tables and reads the ones the built-in knows; the other CSV files beside them are `beside`. |
| `openrewrite-data-tables/uses`         | Draws each source file's uses of packages (or types), inside its build module.                        |
| `openrewrite-data-tables/dependencies` | Draws each build project's dependencies, inside the module `inputs.projects` or its name places it.   |

Each stage has a factory that makes it: `tables(tables, root)`,
`uses_stage(detail, packages, root)` and `dependencies_stage(projects)`.
`defaults(options)` builds the pipeline from them, giving each stage its part of
`Options`, which `options(definition)` reads once from the definition's inputs;
no stage reads the inputs while it runs. Each stage checks what it's given as
its input is checked, and resolves the root against the revision
(`source_root`), before it reads anything.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Make the uses or dependencies stage with
options of your own; read the tables `beside` them, or annotate the source files
and packages, after `uses`.

## Extending

A team's own recipe exports a data table of its own: which feature flags each
source file checks. This stage reads it from the CSV files beside the tables and
draws each flag a drawn source file checks:

```rust
use projections_extractor_openrewrite::{STAGE_USES, Stage, comments, defaults, drawing, parse, project_source, source_id};
use projections_extractor_sdk::{key, relationship};
use serde_json::json;

/// The team's `FindFeatureFlags` recipe exports which flags each source file checks.
fn flags(root: Option<String>) -> Stage {
    Stage::new("feature-flags", move |database| {
        // Its source files are placed as the built-in's are, from the root the definition gives.
        let drawing = drawing(database.cx, root.as_deref())?;
        for path in &database.beside {
            let text = database.cx.read_source(path)?;
            if !comments(&text).0.iter().any(|comment| comment == "@name com.example.table.FeatureFlagChecks") {
                continue;
            }
            for row in parse(&text)?.rows {
                let Some(source) = project_source(&drawing, &row[0]) else { continue };
                let source = source_id(&source);
                if database.graph.entities.contains_key(&source) {
                    let id = key(&["flag", &row[1]]);
                    let flag = json!({"id": id, "kind": "feature-flag", "label": row[1]});
                    database.graph.entities.entry(id.clone()).or_insert(flag);
                    database.graph.relate(relationship("checks", &source, &id));
                }
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_openrewrite::run(|options| defaults(options).after(STAGE_USES, [flags(options.root.clone())]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes this convention (reading the columns by name) on top of the
default and checks that the flag a drawn source checks is drawn once, that a
source the built-in didn't draw adds nothing, and that the extraction is
otherwise the built-in's.

## Tests

```sh
cargo test -p projections-extractor-openrewrite
```

The built-in's output, pinned on its fixtures, is
[`openrewrite-data-tables`](../openrewrite-data-tables/README.md#tests)' test.
