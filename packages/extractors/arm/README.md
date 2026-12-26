---
description: "The core of azure-what-if, public so a team composes its own conventions on top"
---

# ARM

`projections-extractor-arm` is the core of the
[`azure-what-if`](../azure-what-if/README.md) built-in, public so a team can
encode its own conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_arm::extract(cx, projections_extractor_arm::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_arm::run(|options| defaults(options).after(STAGE_REFERENCES, [vaults()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-arm = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `parse_id(id)` reads an Azure Resource Manager resource ID into a
  `ResourceId`: its `key` (lower-cased, since ARM IDs are case-insensitive), its
  full `resource_type`, its `names` (`vnet-shop/app` for a subnet), its
  `resource_group` and its `parent` (the resource it is a child or an extension
  of). `ancestors(key)` and `is_ancestor(ancestor, key)` follow parents.
- `Secrets` says which properties hold secrets by their names, since ARM marks
  no value sensitive: `words` that say a name holds one (`SECRET_WORDS`) and the
  `identifiers` endings that say it only names one (`IDENTIFIER_SUFFIXES`).
  `Secrets::safe(value)` replaces their values with `(sensitive value)` and
  unevaluated template expressions with `(known after deployment)`, and drops
  `BOOKKEEPING`.
- `resource_ids(payload)` finds every resource ID in a payload, with its
  readable property path (`ipConfigurations.subnet`). `BACK_REFERENCES` are the
  read-only properties ARM fills in on the referenced resource, which are
  neither references nor values. Each is such a path (`settings.owner` for
  `properties.settings.owner.id`), and `remove_path` leaves one out of a
  payload's values.
- `Expressions { template }.evaluate(text)` evaluates the literal template
  expressions Bicep emits in names and `dependsOn`: string literals, `format`,
  `concat`, `parameters` with literal defaults, `variables` and `resourceId`.
- `native(root, native, cx)` runs the user's Azure CLI (with trust):
  `az deployment <scope> what-if`, and `az bicep build` for a Bicep template.
- `listed`, `contain`, `references`, `template_dependencies` and
  `reference_edges` are what the stages run, over the `Resources` (each with its
  `id`, `entity` and raw `payload`) and the `References` (each with its
  `attributes` and whether a `dependsOn` declares it).
  `lookup(resources, type, name)` finds the one listed resource with a type and
  name, as a template names it.

Entity IDs are resource IDs, lower-cased, so they start with `/subscriptions/`;
relationship IDs are the SDK's `relationship(kind, from, to)`'s. An item a stage
adds uses an ID prefix of its own (`team:`), so it never collides with the
built-in's.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the what-if `document` and compiled `template`, and the
`resources`, `entities`, `relationships`, `references` and metadata they draw.
`defaults(options)` is, in order:

| Stage                        | What it does                                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `azure-what-if/what-if`      | Reads `inputs.whatIfJsonPath`'s result and `inputs.templateJsonPath`'s template, or runs `az` with trust.            |
| `azure-what-if/resources`    | Lists the resources the changes leave, each with its change and its values read with its secrets, and those deleted. |
| `azure-what-if/containment`  | Draws each resource's entity inside its nearest listed ancestor, else its resource group, with the groups it needs.  |
| `azure-what-if/references`   | Joins resources by the resource IDs in their payloads, except back-references; counts those outside the deployment.  |
| `azure-what-if/dependencies` | With a template, marks the references its `dependsOn` declares and adds the dependencies it declares alone.          |

Each stage has a factory that makes it: `what_if(what_if)`,
`resources(secrets, back_references)`, `containment()`,
`references_stage(back_references)` and `dependencies()`. `defaults(options)`
builds the pipeline from them, giving the what-if stage its part of `Options`,
where the what-if result comes from (a `WhatIf`: a JSON document, or the Azure
CLI's what-if of a template, a `Native`), which `options(definition)` reads once
from the definition's inputs, and the resources and references stages the
built-in's rules, `Secrets::default()` and `back_references()`; no stage reads
the inputs while it runs. The what-if stage and `native` check it as the inputs
are, before anything runs.

The references are drawn after every stage, so a stage after `references` adds
its own to `database.references`. Compose with `before`, `after`, `replace` and
`without`, by stage name. A composition that names a stage it doesn't have, or
has two stages with one name, fails, naming the stages it has. Make the
resources and references stages with your own secret naming or back-references;
annotate a resource's entity after `resources` or `containment`; add references
after `references`.

## Extending

Teams record relationships Azure doesn't know about, and name their secrets in
ways of their own. A stage adds a reference from each resource to the Key Vault
its `keyVault` tag names, and the resources stage made with the team's secret
naming replaces the values of properties whose names have `pepper` in them:

```rust
use projections_extractor_arm::{STAGE_REFERENCES, STAGE_RESOURCES, Secrets, Stage, back_references, defaults, lookup, resources};

/// A property whose name has `pepper` in it holds a secret.
fn peppers() -> Secrets {
    let mut secrets = Secrets::default();
    secrets.words.push("pepper".into());
    secrets
}

/// A resource's `keyVault` tag names the vault it reads its secrets from.
fn vaults() -> Stage {
    Stage::new("vaults", |database| {
        for (key, resource) in &database.resources {
            let Some(name) = resource.payload["tags"]["keyVault"].as_str() else { continue };
            if let Some(vault) = lookup(&database.resources, "Microsoft.KeyVault/vaults", name) {
                let reference = database.references.entry((key.clone(), vault)).or_default();
                reference.attributes.insert("tags.keyVault".into());
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_arm::run(|options| {
        defaults(options).replace(STAGE_RESOURCES, resources(peppers(), back_references())).after(STAGE_REFERENCES, [vaults()])
    })
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that the tagged
virtual machine references its vault, that its pepper is replaced, and that the
extraction is otherwise the built-in's.

## Tests

```sh
cargo test -p projections-extractor-arm
```

The built-in's output, pinned on its fixtures, is
[`azure-what-if`](../azure-what-if/README.md#tests)' test.
