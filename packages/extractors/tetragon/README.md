---
description: "The core of tetragon-policies, public so a team composes its own conventions on top"
---

# Tetragon

`projections-extractor-tetragon` is the core of the
[`tetragon-policies`](../tetragon-policies/README.md) built-in, public so a team
can encode its own conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_tetragon::extract(cx, projections_extractor_tetragon::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_tetragon::run(|options| defaults(options).after(STAGE_POLICIES, [owners()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-tetragon = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `sources(root, files, selection, cx)` finds the manifests to read: an already
  rendered file, a chart or kustomization rendered with the user's own `helm` or
  `kustomize` (with trust), or the YAML files the globs select that mention
  `TracingPolicy`. Each is a `Source` with its `label`, `text` and whether a
  glob selected it. `matching` reads a definition's globs.
- `read(cx, model, sources, crds, namespace)` adds every policy in the sources
  to a `Model`, skipping (and recording) broken ones in files a glob selected;
  `add(model, document, namespace)` adds one `Document`. The `Model` holds the
  policy, probe, hook and subject entities, the relationships, the limitations,
  each policy's `Workloads` scope (after Tetragon's filtering truth table), the
  `Site` of each selector's actions, and each policy's resource as declared, in
  `resources`, by policy ID.
- `Crds::read` reads the repository's policy CRDs, and `Crds::violations` checks
  a policy against their structural schema.
- `agent`, `kernels` and `workloads` add the deployment facts: the Tetragon
  agent from its Helm values, the kernel profiles of the nodes, and the
  workloads (of the `WorkloadKind`s given; `workload_kinds()` is Kubernetes'
  own) that each policy covers. Each checks its paths, globs and namespace as
  their inputs are (`inputs.agentValuesPath`, `inputs.kernelProfilesPath`,
  `inputs.namespace` and `inputs.workloadPaths`) before it reads anything.
- `selector`, `matches`, `selector_terms` and `selector_json` read, test and
  describe Kubernetes label selectors as `Requirement`s; `syscall`,
  `function_category`, `function_stability` and `tracepoint_category` classify
  hooks; `Terms` builds the prose-with-code text the model shows.

The built-in's entity IDs start with `policy:`, `probe:`, `selector:`, `hook:`,
`subject:`, `agent:`, `kernel:` and `workload:`, and its relationship IDs with
their kind (`covers:`, `applies-to:`, …). An item a stage adds uses an ID prefix
of its own (`team:`), so it never collides with the built-in's.

## Stages

A `Stage` is a named step over the `Database` stages share: the extractor's
context (`cx`), the `namespace`, the `sources` and whether the policy set is
`present`, the `crds`, the `model`, the sources `read`, and more `metadata`.
`defaults(options)` is, in order:

| Stage                         | What it does                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `tetragon-policies/sources`   | Finds the manifests: `inputs.renderedManifestsPath`, `inputs.helm` or `inputs.kustomize`, or `inputs.paths`. |
| `tetragon-policies/crds`      | Reads the policy CRDs `inputs.crdPath` names.                                                                |
| `tetragon-policies/policies`  | Reads every policy into the model, checked against the CRDs.                                                 |
| `tetragon-policies/agent`     | Adds the agent from `inputs.agentValuesPath`, and the policies its settings stop.                            |
| `tetragon-policies/kernels`   | Adds the kernel profiles from `inputs.kernelProfilesPath`, and what in the policies they can't load.         |
| `tetragon-policies/workloads` | Adds the workloads of its kinds that `inputs.workloadPaths` selects, and which policies cover them.          |

Each stage has a factory that makes it: `sources_stage(sources)`, `crds(paths)`,
`policies(namespace)`, `agent_stage(path)`, `kernels_stage(path)` and
`workloads_stage(patterns, namespace, kinds)`. `defaults(options)` builds the
pipeline from them, giving each stage its part of `Options` (the policies and
workloads stages both take the namespace), which `options(definition)` reads
once from the definition's inputs, and the workloads stage Kubernetes' workload
kinds (`workload_kinds()`); no stage reads the inputs while it runs. Each stage,
`sources` and `matching` check what they're given as the inputs are, before
anything runs.

An absent policy set gains no deployment facts. Compose with `before`, `after`,
`replace` and `without`, by stage name. A composition that names a stage it
doesn't have, or has two stages with one name, fails, naming the stages it has.
Read the policies' resources, or annotate their entities, after `policies`; make
the workloads stage with your own workload kinds.

## Extending

Teams name a policy's owner in an annotation, and platforms run services as
resources of their own. A stage shows each policy's `security.example.com/owner`
annotation as its owner, and the workloads stage made with the platform's
`Microservice` kind, whose pod template is `spec.pod`, reads those resources as
workloads:

```rust
use projections_extractor_tetragon::{STAGE_POLICIES, STAGE_WORKLOADS, Stage, WorkloadKind, defaults, workload_kinds, workloads_stage};

/// A policy's `security.example.com/owner` annotation names the team that owns it.
fn owners() -> Stage {
    Stage::new("owners", |database| {
        let model = &mut database.model;
        for entity in model.entities.iter_mut().filter(|entity| entity["kind"] == "policy") {
            let id = entity["id"].as_str().unwrap_or_default();
            let annotations = &model.resources[id]["metadata"]["annotations"];
            if let Some(owner) = annotations["security.example.com/owner"].as_str() {
                entity["data"]["owner"] = owner.into();
            }
        }
        Ok(())
    })
}

/// The platform's `Microservice` resources run pods from `spec.pod`.
fn microservices() -> Vec<WorkloadKind> {
    let mut kinds = workload_kinds();
    kinds.push(WorkloadKind::new("Microservice", &["spec", "pod"]));
    kinds
}

fn main() -> std::process::ExitCode {
    projections_extractor_tetragon::run(|options| {
        let workloads = workloads_stage(options.workload_paths.clone(), options.namespace.clone(), microservices());
        defaults(options).after(STAGE_POLICIES, [owners()]).replace(STAGE_WORKLOADS, workloads)
    })
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and checks that the
annotated policy gains its owner, that the `Microservice` is a workload the
policies selecting its pods cover, and that the extraction is otherwise the
built-in's.

## Tests

```sh
cargo test -p projections-extractor-tetragon
```

The built-in's output, pinned on its fixtures, is
[`tetragon-policies`](../tetragon-policies/README.md#tests)' test.
