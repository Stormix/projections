---
description: "The core of renderer-scenarios, public so a team composes its own conventions on top"
---

# Scenario catalog

`projections-extractor-scenario-catalog` is the core of the
[`renderer-scenarios`](../renderer-scenarios/README.md) built-in, public so a
team can encode its own conventions on top of it rather than fork it. The
built-in is this crate's default composition:

```rust
projections_extractor_scenario_catalog::extract(cx, projections_extractor_scenario_catalog::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_scenario_catalog::run(|options| defaults(options).after(STAGE_DOCUMENTS, [ours()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-scenario-catalog = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `options(definition)` (or `Options::read(inputs)`) reads `inputs.include`
  (default `**/scenarios.json`) and `inputs.exclude` once into `Options`;
  `Options::selects(path)` says whether a path is read.
- `read_document(cx, path)` reads a
  [`projections.scenarios`](../../../docs/contracts/scenarios.md) document, or
  leaves out a file of another format with a diagnostic.
- `Source { cx, path }` reads what a document names, relative to it:
  `document(value)` is a `Document` with its scenarios, `scenario(…)` one
  `Scenario`, `renderer(…)` a `Renderer` (a built-in's name, or a custom
  bundle's manifest name and directory), `extraction(…)` an inline or saved
  extraction normalized by the Engine, `compare(…)` a comparison by the default
  comparator or a comparator file through the runner's comparison service, and
  `resolve(…)` a path relative to the document that never leaves the project.
  Each fails naming what isn't valid.
- A `Scenario` has its `id`, `title`, `renderer`, `group`, `description`,
  `presentation` and `content`: an `Extraction`, or a `Comparison` with its
  `before`, `after`, `comparator`, `comparison` and the Engine's `review`. A
  `Document` has its `path` (project-relative), `repository_path`, `title`,
  default `renderer` and `scenarios`. Each has more `data` for its entity, which
  a stage of a team's own adds to; `entity_data()` is what its entity shows.
- `is_scenario_id`, `is_renderer_identifier`, `is_renderer_name` and
  `is_comparator_file` are the contract's rules for IDs, renderer names and
  comparator files, and the limits are constants (`MAX_DOCUMENT_BYTES`,
  `MAX_COMPARATOR_BYTES`, `MAX_SCENARIOS`).

## Stages

A `Stage` is a named step over the `Catalog` stages share: the extractor's
context (`cx`), the `files` to read, the `documents` read, and the `entities`,
`relationships` and more `metadata` they draw. `defaults(options)` is, in order:

| Stage                          | What it does                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `renderer-scenarios/files`     | Selects the revision's files the options name (`inputs.include` and `inputs.exclude`), in its order.     |
| `renderer-scenarios/documents` | Reads each document in turn, with its scenarios, their extractions, comparisons and reviews.             |
| `renderer-scenarios/entities`  | Draws each document's `scenarios` entity, then its `scenario` entities, each linked to it by `contains`. |

Each stage has a factory that makes it: `files(options)`, `documents()` and
`entities()`. `defaults(options)` builds the pipeline from them, giving the
files stage the `Options`, which `options(definition)` reads once from the
definition's inputs; no stage reads the inputs while it runs.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Leave documents out after `files`; leave
scenarios out, or add to what their entities show with `Scenario::data` and
`Document::data`, after `documents`; change or add to entities after `entities`.
A document or scenario left out is drawn nowhere: no entity, no `contains`
relationship and no place in its document's `data.scenarios`. Items an extension
adds use an ID prefix of its own, never the built-in's (`scenarios:`,
`scenario:`).

## Extending

A team's conventions are stages of its own after `documents`. These leave out
the team's draft scenarios, whose IDs start with `draft-`, and show on each
document and scenario the team that owns it, named in the `OWNERS` file beside
its document:

```rust
use projections_extractor_scenario_catalog::{STAGE_DOCUMENTS, Stage, defaults};

fn without_drafts() -> Stage {
    Stage::new("without-drafts", |catalog| {
        for document in &mut catalog.documents {
            document.scenarios.retain(|scenario| !scenario.id.starts_with("draft-"));
        }
        Ok(())
    })
}

fn owners() -> Stage {
    Stage::new("owners", |catalog| {
        for document in &mut catalog.documents {
            // Beside the document: in its directory, or the project's root for one there.
            let file = match document.path.rsplit_once('/') {
                Some((directory, _)) => format!("{directory}/OWNERS"),
                None => "OWNERS".to_owned(),
            };
            if !catalog.cx.exists(&file)? {
                continue;
            }
            let owner = catalog.cx.read_source(&file)?.trim().to_owned();
            document.data.insert("owner".into(), owner.clone().into());
            for scenario in &mut document.scenarios {
                scenario.data.insert("owner".into(), owner.clone().into());
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_scenario_catalog::run(|options| defaults(options).after(STAGE_DOCUMENTS, [without_drafts(), owners()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that every
document and scenario the built-in draws is there, unchanged but for its owner,
and that the draft is left out with nothing pointing at it.

## Tests

```sh
cargo test -p projections-extractor-scenario-catalog
```

The built-in's output, pinned on its fixtures, and its scenario tests are
[`renderer-scenarios`](../renderer-scenarios/README.md#tests)' tests.
