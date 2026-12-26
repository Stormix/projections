---
description: "The core of github-actions-jobs, public so a team composes its own workflow conventions on top"
---

# GitHub Actions

`projections-extractor-github-actions` is the core of the
[`github-actions-jobs`](../github-actions-jobs/README.md) built-in, public so a
team can encode its own conventions on top of it rather than fork it. The
built-in is this crate's default composition:

```rust
projections_extractor_github_actions::extract(cx, projections_extractor_github_actions::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_github_actions::run(|options| defaults(options).after(STAGE_JOBS, [deploys()]))
}
```

It reads the workflow file and runs nothing, and uses the
[Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-github-actions = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
serde_json = "1"
```

## The core

- `Workflow` is what the stages build: the workflow file's `path`, the parsed
  `document`, its `events` (`{event, filters}`), its `jobs`, then the
  `entities`, `relationships` and `metadata` of the extraction.
- `Job` is one job: its `id` (its key, which its entity's ID is made from), its
  `declaration` as written, its `needs`, its `label` and its entity's `data`.
  `uses()` is the reusable workflow it calls and `with(name)` an input it passes
  it.
- `job::events` reads what `on` declares, and `job::details` what a job declares
  about how it runs: its runner, timeout, condition, environment, container,
  services, reusable workflow, steps and matrix.
- `matrix::strategy` expands a matrix following GitHub Actions rules, up to
  `matrix::RUN_LIMIT` runs, filling each run's name and runner.
- `expression` evaluates `${{ matrix.<key> }}` and leaves every other expression
  as written.

## Stages

`defaults(options)` runs these stages over a `Workflow`, in order:

| Stage                                             | What it does                                                                                                                                                                           |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `github-actions-jobs/workflow` (`STAGE_WORKFLOW`) | Reads `inputs.workflowPath`, parses the workflow (malformed YAML and duplicate keys fail) and reads its events. A revision without the workflow is absent, and later stages do nothing |
| `github-actions-jobs/jobs` (`STAGE_JOBS`)         | Reads each job into a `Job`. A job that isn't a mapping, `needs` naming an expression or an undeclared job, and a `needs` cycle fail                                                   |
| `github-actions-jobs/graph` (`STAGE_GRAPH`)       | Draws the `trigger` and `job` entities and the `triggers` and `precedes` relationships                                                                                                 |

Each stage has a factory that makes it: `workflow(path)`, `jobs()` and
`graph()`. `defaults(options)` builds the pipeline from them, giving a stage its
part of `Options`, the workflow's path (`workflow_path`), which
`options(definition)` reads once from the definition's inputs; no stage reads
the inputs while it runs. The workflow stage checks the path as
`inputs.workflowPath` is checked.

`Pipeline` puts a stage of a team's own `before` or `after` a named one,
`replace`s one or runs `without` one; a composition naming a stage it lacks, or
with two stages of one name, fails, listing the stages it has.
`extract(cx, pipeline)` runs the pipeline and writes the extraction,
`run(pipeline)` runs it as an extractor process.

## Extending

A team's conventions are stages after `jobs`, which read each job's
`declaration` and change its `label` or `data` before the graph is drawn. This
one reads the team's shared deploy workflow: a job calling it declares no
environment of its own, as the environment is an input it passes, so the stage
records it and says what the job does:

```rust
use projections_extractor_github_actions::{STAGE_JOBS, Stage, defaults};
use serde_json::{Value, json};

fn main() -> std::process::ExitCode {
    let deploys = Stage::new("deploys", |workflow| {
        for job in &mut workflow.jobs {
            let calls_deploy = job
                .uses()
                .is_some_and(|uses| uses.starts_with("shop/platform/.github/workflows/deploy.yml@"));
            let Some(environment) = job.with("environment").and_then(Value::as_str).map(str::to_owned) else {
                continue;
            };
            if calls_deploy {
                job.label = format!("Deploy to {environment}");
                job.data.insert("environment".to_owned(), json!(environment));
            }
        }
        Ok(())
    });
    projections_extractor_github_actions::run(|options| defaults(options).after(STAGE_JOBS, [deploys]))
}
```

Every job keeps its ID, so a comparison with the built-in's extraction lines up,
and the graph between them is the built-in's. `tests/extend.rs` is this
extension's conformance test: it runs it through `extract`, checks what it adds
and that the rest is unchanged, and that a composition naming a stage it lacks
fails.

## Tests

`cargo test -p projections-extractor-github-actions` runs the event, job, matrix
and expression rules' unit tests and the conformance test (`tests/extend.rs`).
The built-in's own tests, with its fixtures and golden outputs, are in
[`github-actions-jobs`](../github-actions-jobs/README.md).
