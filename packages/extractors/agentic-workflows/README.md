---
description: "The core of github-agentic-workflows, public so a team composes its own conventions on top"
---

# Agentic workflows

`projections-extractor-agentic-workflows` is the core of the
[`github-agentic-workflows`](../github-agentic-workflows/README.md) built-in,
public so a team can encode its own conventions on top of it rather than fork
it. The built-in is this crate's default composition:

```rust
projections_extractor_agentic_workflows::extract(cx, projections_extractor_agentic_workflows::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_agentic_workflows::run(|options| defaults(options).after(STAGE_CAPABILITIES, [owners(), allowlist()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-agentic-workflows = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

Everything reads the revision as gh-aw v1.3.0 reads it; nothing runs, and
`reader(cx)` is how workflows, imports and lock files are read.

- `workflow_files(cx, paths, exclude)` are the workflow files `paths` (default
  `DEFAULT_PATHS`) and `exclude` select, `README.md` left out; a glob that
  selects no workflow (`is_workflow`) is a missing input, and with every one
  missing the workflows are absent.
- `split` splits a file into its front matter and body (a `Document`), and
  `classify` says whether it is a workflow (it has `on`), a shared component or
  one whose front matter can't be read (`Kind`); `selectable` says whether
  discovery reads a file (markdown other than `README.md`), and `is_workflow`
  whether it is then read as a workflow of its own. `migrate` moves the fields
  gh-aw renamed to their current names and lists them with the `gh aw fix`
  codemod; `known`, `unrecognized_fields` and `connector_outputs` tell the
  fields gh-aw's pinned schema
  ([`vendor/gh-aw/fields.json`](vendor/gh-aw/fields.json), written by
  [`scripts/schema.mjs`](scripts/schema.mjs)) declares from the ones it doesn't,
  `diagnostics` turns them into findings, and `release` and `gh_aw_source` name
  that release.
- A `Workflow` is one workflow as the stages read it: its `path`, `document` and
  `front` matter (renames applied, `deprecated` listing them), or why it is
  `invalid`; every file it imports (`read_imports`, each an `Import` with its
  `classes` from `Classes`, resolved as gh-aw does by `resolve_import`); its
  `lock`; what its agent can reach (`Capabilities`: tools, toolsets, repos,
  bash, MCP servers, network allowlist and the import each item came from); its
  `permissions` (`permissions`), `triggers` (`Trigger`) and `activation`
  (`Activation`); its `engine` (`Engine`), `safe_outputs` (`SafeOutputs`, each
  `Handler` with its limits), `secrets`, `skills` (`Skill`) and `limits`
  (`Budget`); its `unrecognized` fields; its `findings`; its `group`; and more
  `data` for its entity, which a stage of a team's own adds to.
- `check_lock` reads a workflow's `.lock.yml` (`lock_path`) and compares the
  hashes its header records with the ones `hashes` computes (`Hashes`, over the
  front matter, `imports_of` and the template expressions), as a `Lock` with its
  `LockStatus` (current, stale, missing or unverified), the compiler and its
  findings.
- `read_groups` puts workflows in the groups `inputs.groups` declares, by prefix
  or by globs, and `group_entity` draws one.

## Stages

A `Stage` is a named step over the `Workflows` stages share: the extractor's
context (`cx`), the workflow `files`, the `classes`, each workflow
(`workflows`), the `entities`, `relationships`, `limitations` and more
`metadata`. `defaults(options)` is, in order:

| Stage                                   | What it does                                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `github-agentic-workflows/files`        | Reads `inputs.classes`, and finds the workflow files `inputs.paths` (default `.github/workflows/*.md`) and `inputs.exclude` select.       |
| `github-agentic-workflows/workflows`    | Reads each workflow file: its front matter with gh-aw's renames applied, and every file it imports; a file without `on` isn't a workflow. |
| `github-agentic-workflows/locks`        | Checks each workflow's compiled `.lock.yml`: current, stale, missing or unverified.                                                       |
| `github-agentic-workflows/capabilities` | Derives what each workflow may do and how it runs, merged with what it imports, and what gh-aw would say about fields it doesn't know.    |
| `github-agentic-workflows/groups`       | Puts each workflow in the group `inputs.groups` gives it.                                                                                 |
| `github-agentic-workflows/graph`        | Draws each workflow and group, the workflows each one `dispatches` through its safe outputs, and what each group `contains`.              |

Each stage has a factory that makes it: `files(paths, exclude)`,
`workflows(classes)`, `locks()`, `capabilities_stage(classes)`,
`groups_stage(groups)` and `graph()`. `defaults(options)` builds the pipeline
from them, giving each stage its part of `Options` (the workflow globs and
exclusions, the `Classes`, the `Groups`), which `options(definition)` reads once
from the definition's inputs; no stage reads the inputs while it runs. The files
stage checks its globs as the inputs' are.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Change the workflows after `capabilities`:
leave some out, add to what their entities show (`Workflow::data`) or add
findings (`Workflow::findings`, with `finding`, or `finding_with` to state its
facts beside its message; the renderer reads and identifies a kind of a team's
own by its message); change or add to entities after `graph`. Items an extension
adds use an ID prefix of its own, never the built-in's (`workflow:`, `group:`,
`dispatches:`, `contains:`).

## Extending

A team's conventions are stages of its own after `capabilities`. These show the
team that owns each workflow, which it names in gh-aw's free-form
`metadata.owner`, and flag a workflow whose network reaches beyond the team's
allowlist, on its own or through what it imports:

```rust
use projections_extractor_agentic_workflows::{STAGE_CAPABILITIES, Stage, defaults, finding};

const ALLOWED: &[&str] = &["defaults", "github", "*.acme.dev"];

fn owners() -> Stage {
    Stage::new("owners", |workflows| {
        for workflow in &mut workflows.workflows {
            if let Some(owner) = workflow.front.get("metadata").and_then(|metadata| metadata.get("owner")) {
                workflow.data.insert("owner".into(), owner.clone());
            }
        }
        Ok(())
    })
}

fn allowlist() -> Stage {
    Stage::new("allowlist", |workflows| {
        for workflow in &mut workflows.workflows {
            let capabilities = &workflow.capabilities;
            let beyond: Vec<String> = capabilities
                .allowed
                .iter()
                .filter(|domain| !ALLOWED.contains(&domain.as_str()))
                .map(|domain| match capabilities.sources.get(&format!("network:{domain}")) {
                    Some(imports) => format!("`{domain}` (from {})", imports.iter().cloned().collect::<Vec<_>>().join(", ")),
                    None => format!("`{domain}`"),
                })
                .collect();
            if !beyond.is_empty() {
                let message = format!("Its network reaches beyond the team's allowlist: {}.", beyond.join(", "));
                workflow.findings.push(finding("network-beyond-allowlist", message));
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_agentic_workflows::run(|options| defaults(options).after(STAGE_CAPABILITIES, [owners(), allowlist()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that every
workflow and relationship the built-in draws is there, unchanged but for the
owner and the finding, that the finding names the domain an import added, and
that a composition naming a stage it doesn't have fails, naming its stages.

## Tests

```sh
cargo test -p projections-extractor-agentic-workflows
```

The built-in's output, pinned on its fixtures, and its gh-aw corpus test are
[`github-agentic-workflows`](../github-agentic-workflows/README.md#tests)'
tests.
