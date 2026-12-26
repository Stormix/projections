---
description: "The core of terraform-modules, public so a team composes its own conventions on top"
---

# Terraform configuration

`projections-extractor-terraform-configuration` is the core of the
[`terraform-modules`](../terraform-modules/README.md) built-in, public so a team
can encode its own conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_terraform_configuration::extract(cx, projections_extractor_terraform_configuration::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_terraform_configuration::run(|options| defaults(options).before(STAGE_CONFIGURATION, [dsn()]))
}
```

It parses HCL with `hcl-edit` and uses the
[Rust extractor SDK](../sdk/README.md). Add it from this repository at the
release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-terraform-configuration = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `read(files, read, secret)` reads `.tf` files into a `Configuration`: each
  directory's `Module`, with its `Declaration`s (resources, data sources, module
  calls, variables, outputs and locals, each of a `Kind`, with its values as
  written and the references it makes, its `Use`s), providers, `terraform`
  settings and `moved` blocks, and the override files it skipped.
- A value is written as its expression (`values`, `written`), but a string
  written out in full under a name that holds a secret, and the default of a
  sensitive or secret-named variable, read `SENSITIVE` (`(sensitive value)`).
  `secret` decides which names hold one: `sensitive_name` is the built-in's
  (`password`, `client_secret`, `auth_token`, …, but not `kms_key_id` or
  `secret_name`).
- `graph(configuration)` draws the modules and their declarations as
  `architecture/v0` entities and the references between them; `entity_id` and
  `module_id` are the IDs it draws them under. `configures_root(source)` says
  whether a file configures a root module a plan can run in.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the `.tf` `files`, the `secret` rule, the `configuration` read,
and the `entities`, `relationships` and `metadata`. `defaults(options)` is, in
order:

| Stage                             | What it does                                                                                                         |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `terraform-modules/files`         | Selects the `.tf` files `inputs.include` and `inputs.exclude` choose, never under `.terraform`.                      |
| `terraform-modules/configuration` | Reads them into modules and declarations, with the values of names that hold a secret (`Database::secret`) replaced. |
| `terraform-modules/graph`         | Draws each module and declaration, and the references between them.                                                  |

Each stage has a factory that makes it: `files(include, exclude)`,
`configuration()` and `graph_stage()`. `defaults(options)` builds the pipeline
from them, giving a stage its part of `Options`, the globs of the files to read
and leave out (`include`, `exclude`), which `options(definition)` reads once
from the definition's inputs; no stage reads the inputs while it runs.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have, or has two stages with one name,
fails, naming the stages it has. Set the secret rule before `configuration`;
change the declarations read after it, or annotate the entities after `graph`.

## Extending

A team's secrets go by names of its own: a database DSN holds its password,
though `reporting_dsn` doesn't sound like a secret, so the built-in copies it.
This stage adds the team's names to the built-in's rule before the configuration
is read:

```rust
use projections_extractor_terraform_configuration::{STAGE_CONFIGURATION, Stage, defaults, sensitive_name};
use std::rc::Rc;

fn dsn() -> Stage {
    Stage::new("dsn", |database| {
        database.secret = Rc::new(|name| sensitive_name(name) || name.ends_with("_dsn"));
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_terraform_configuration::run(|options| defaults(options).before(STAGE_CONFIGURATION, [dsn()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes this stage on top of the default and checks that only the
values under the team's names are replaced, in arguments, locals and variable
defaults, and that every entity is otherwise the built-in's.

## Tests

```sh
cargo test -p projections-extractor-terraform-configuration
```

The built-in's output, pinned on its fixtures, is
[`terraform-modules`](../terraform-modules/README.md#tests)' test.
