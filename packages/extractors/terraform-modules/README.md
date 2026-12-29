---
description: "What a repository's Terraform modules declare, without a plan (architecture/v0)"
---

# Terraform modules — `architecture/v0`

What a repository's Terraform modules declare, read straight from their `.tf`
files: each module's resources, data sources, module calls, variables, outputs
and locals, and the references between them. It runs nothing (no Terraform, no
providers, no credentials, no network), so it works on reusable module
repositories, which have no root configuration to plan.

**This is what the code declares, not what a plan would change.** A resource
whose code changed is _modified_; whether Terraform would update it in place,
replace it or do nothing is a plan's question, which
[`terraform-infrastructure`](../terraform-infrastructure/README.md) answers for
a configuration you can plan. `count`, `for_each` and conditions are not
evaluated: each block is one entity, however many instances it would make.

It is drawn by the same `infrastructure` presentation of the
[graph renderer](../../renderers/graph/README.md) as `terraform-infrastructure`,
so the two look alike; because the extraction says it is not a plan
(`metadata.planned: false`), changes are worded Added, Removed and Modified
rather than as plan actions. The data model is
[the infrastructure model](../../../docs/models/infrastructure-model.md).

## Inputs

| Input     | Meaning                                                                                                |
| --------- | ------------------------------------------------------------------------------------------------------ |
| `include` | Globs selecting the `.tf` files to read; default every `.tf` file. Each directory with one is a module |
| `exclude` | Globs to skip, for example `["examples/**"]`; `.terraform` directories (downloaded modules) always are |

No input needs `--trust`.

The built-in is composable: it is the default composition of the public
[`terraform-configuration`](../terraform-configuration/README.md) library's
stages, and this crate only describes it. A team's own conventions, such as the
names its secrets go by, are stages it adds in a small custom extractor; see
[Extending](#extending).

## What is extracted

- **Modules:** every directory with `.tf` files is a `module` entity drawn as a
  boundary around what it declares: the root (`module:.`, labelled
  `root module`), `modules/*`, `examples/*`, wrappers and any other. Its
  `values` hold `required_version` and each `required_providers` entry.
- **Declarations**, contained by their module:

  <!-- prettier-ignore -->
  | Kind | Terraform | ID |
  | --- | --- | --- |
  | `resource` | `resource "aws_vpc" "this"` | `aws_vpc.this` |
  | `data-source` | `data "aws_iam_policy_document" "x"` | `data.aws_iam_policy_document.x` |
  | `module` | `module "vpc"`, with `source`, `version` and, for a local source the extraction reads, `localModule` | `module.vpc` |
  | `variable` | `variable "name"` | `var.name` |
  | `output` | `output "vpc_id"` | `output.vpc_id` |
  | `local` | each entry of a `locals` block | `local.tags` |

  The root module's IDs are Terraform's own addresses, as a plan names them;
  another module's are prefixed with its directory
  (`modules/flow-log:aws_flow_log.this`). Resources and data sources carry
  `type` and `provider` (the `required_providers` source, or Terraform's default
  `hashicorp/<name>`). Every declaration carries `values`: its arguments and
  nested blocks' arguments as written, one canonical line each
  (`ingress[0].from_port`, `dynamic.route[0].content[0].nat_gateway_id`), so a
  change to the code shows which argument changed. Each nested block is numbered
  by its position among the blocks of its type and labels, from `[0]` even when
  it's the only one, so adding one after the others leaves their keys alone;
  inserting one before them, removing one from the middle or reordering them
  shifts the later ones' numbers, and a comparison shows those blocks as
  modified. Evidence gives the file and line.

- **Relationships:** `references` from a declaration to each declaration its
  expressions name (`var.*`, `local.*`, `module.<name>`, `data.*` and resource
  attributes), with the referring `attributes`, or `dependsOn: true` for
  `depends_on`. Names a `for` expression or `dynamic` block binds, and `count`,
  `each`, `self`, `path` and `terraform`, are not references. A module call
  whose source is a local directory the extraction reads is followed into it:
  the call references the called module's variables it sets and the outputs its
  module references read (every output, for a reference to the whole call, such
  as `value = module.vpc`). These inferred references never set `dependsOn`.
  `metadata.unresolvedReferences` counts references to variables, locals, module
  calls, data sources, called modules' variables and outputs that nothing
  declares.
- **Renames:** a `moved` block gives the declaration it moves to its former ID
  in `previousIds`, with its relationships, so a comparison shows a rename. A
  chain of moves (`a` to `b`, then `b` to `c`) gives every former ID, nearest
  first.
- **Secrets:** values are code, not state, but a string written out in full
  under a secret-sounding argument or local name (`password`, `client_secret`,
  `auth_token`, …) and the default of a `sensitive` (or secret-named) variable
  read `(sensitive value)`. Names your team uses for secrets that don't sound
  like one are a rule of your own (see [Extending](#extending)).

Override files (`override.tf`, `*_override.tf`) are listed in `metadata.skipped`
and not read; JSON configuration (`.tf.json`) is not read. A file that doesn't
parse fails the extraction with its name and position.

## Explore

`projections explore` proposes `terraform-modules` for a repository with `.tf`
files but no root configuration a plan can run in, and
`terraform-infrastructure` where there is one: a directory whose `.tf` files
configure a `backend`, HCP Terraform (`cloud`) or a `provider`, or that holds
`.tfvars` files. Examples and tests are not considered, so a module library
whose examples configure providers is still a module library.

## Extending

A string written out in full under a name your team uses for secrets, but that
doesn't sound like one (`reporting_dsn`, `webhook_signing`), is copied by the
built-in. Add your names to the rule with a stage of your own before
`configuration`. The extension is a custom extractor: a small Rust program that
runs the library's `run` with the default composition and your stage. It draws
every module, declaration and reference the built-in draws, with the values
under your names replaced:

```rust
use projections_extractor_terraform_configuration::{STAGE_CONFIGURATION, Stage, defaults, sensitive_name};
use std::rc::Rc;

fn main() -> std::process::ExitCode {
    let dsn = Stage::new("dsn", |database| {
        database.secret = Rc::new(|name| sensitive_name(name) || name.ends_with("_dsn"));
        Ok(())
    });
    projections_extractor_terraform_configuration::run(|options| defaults(options).before(STAGE_CONFIGURATION, [dsn]))
}
```

```json
{
  "id": "modules",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/modules/Cargo.toml"],
    "sources": ["tools/modules"]
  },
  "renderer": "infrastructure"
}
```

**Without Rust (experimental):** the same rule can be a
[Starlark script](../../../docs/guides/starlark-scripts.md#terraform-modules)
the CLI runs itself, with no toolchain or build. A script gives the names as
data, globs matched against each name as written, and never runs while the files
are read. The definition names the built-in and the script, and runs with
`--trust`:

```python
load("@projections/terraform", "terraform")

def pipeline(options, inputs):
    return terraform.defaults(options).replace(terraform.CONFIGURATION, terraform.configuration(secrets = ["*_dsn"]))
```

```json
{
  "id": "modules",
  "extractor": { "builtin": "terraform-modules", "script": ".github/projections/modules/extract.star" },
  "renderer": "infrastructure"
}
```

[`tests/script.rs`](tests/script.rs) checks that it gives exactly the extraction
the Rust stage does.

The [`terraform-configuration` README](../terraform-configuration/README.md)
describes the core (the configuration model, the secret rule, the graph), the
stages, and the example its extension conformance test runs.

## Tests

`tests/output.rs` pins the extraction (or failure) the built-in writes for each
fixture and input in `tests/fixtures/goldens`, byte for byte.

`cargo test -p projections-extractor-terraform-modules` reads a module library
(`tests/fixtures/network`: a root module, `modules/flow-log` and
`examples/complete`) before and after a change that adds one NAT gateway per
availability zone, renames the NAT gateway with a `moved` block and adds log
retention to the flow-log module. Its extractions are goldens
(`PROJECTIONS_UPDATE_GOLDEN=1` rewrites them) and the graph renderer's Terraform
modules scenario.
