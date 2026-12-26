---
description: "The core of terraform-infrastructure, public so a team composes its own conventions on top"
---

# Terraform plan

`projections-extractor-terraform-plan` is the core of the
[`terraform-infrastructure`](../terraform-infrastructure/README.md) built-in,
public so a team can encode its own conventions on top of it rather than fork
it. The built-in is this crate's default composition:

```rust
projections_extractor_terraform_plan::extract(cx, projections_extractor_terraform_plan::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_terraform_plan::run(|options| defaults(options).after(STAGE_GRAPH, [owners()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-terraform-plan = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `native(root, terraform, run, cx)` runs the user's Terraform (with trust):
  `terraform show -json` of a saved plan, or `terraform plan` then
  `terraform show -json`.
- `infrastructure(document)` draws a `terraform show -json` document (a plan's,
  or a state's) as `architecture/v0`: each resource after apply with its planned
  action and its values (with the values Terraform marks sensitive or unknown
  replaced), the modules that contain them, and the references the configuration
  makes. `module_of` and `module_parent` read module addresses.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the plan or state `document`, and the `entities`,
`relationships` and `metadata`. `defaults(options)` is, in order:

| Stage                            | What it does                                                                                                |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `terraform-infrastructure/plan`  | Reads `inputs.planJsonPath`'s document, or runs Terraform with trust; a revision without the plan has none. |
| `terraform-infrastructure/graph` | Draws each resource after apply, its module and the references between them.                                |

Each stage has a factory that makes it: `plan_stage(plan)` and `graph_stage()`.
`defaults(options)` builds the pipeline from them, giving the plan stage its
part of `Options`, where the plan comes from (`plan`, a `Plan`: a JSON document,
or what Terraform shows of a saved plan or a working directory, a `Run`), which
`options(definition)` reads once from the definition's inputs; no stage reads
the inputs while it runs. The plan stage checks it as the inputs are.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Change the document after `plan`; annotate the
resources after `graph`.

## Extending

Teams attribute resources to their owners with tags, which a plan carries as
values. This stage shows each resource's `team` tag as its owner, so a review of
a plan shows whose resources it changes:

```rust
use projections_extractor_terraform_plan::{STAGE_GRAPH, Stage, defaults};

fn owners() -> Stage {
    Stage::new("owners", |database| {
        for entity in &mut database.entities {
            if let Some(team) = entity["data"]["values"]["tags"]["team"].as_str().map(str::to_owned) {
                entity["data"]["owner"] = team.into();
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_terraform_plan::run(|options| defaults(options).after(STAGE_GRAPH, [owners()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes this stage on top of the default and checks that only the
tagged resources gain an owner and that the extraction is otherwise the
built-in's.

## Tests

```sh
cargo test -p projections-extractor-terraform-plan
```

The built-in's output, pinned on its fixtures, is
[`terraform-infrastructure`](../terraform-infrastructure/README.md#tests)' test.
