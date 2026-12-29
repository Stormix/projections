---
description: "The core of openapi-spec, public so a team composes its own API conventions on top"
---

# OpenAPI

`projections-extractor-openapi` is the core of the
[`openapi-spec`](../openapi-spec/README.md) built-in, public so a team can
encode its own API conventions on top of it rather than fork it. The built-in is
this crate's default composition:

```rust
projections_extractor_openapi::collect(cx, defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_openapi::run(|options| defaults(options).after(STAGE_SECURITY, [conventions()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-openapi = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `parse(path, source)` reads a document's JSON or YAML, every JSON number as
  written.
- `Document` is an OpenAPI 3.x or Swagger 2.0 document: its `specification` and
  `version`, the local `$ref`s it resolves (`resolve`, `schema_name`,
  `shared_name`), the `x-` extensions it keeps (`keep_extensions`) and what
  reading it left out (`notes`).
- `type_of`, `member`, `parameter_text`, `request_body_text`, `response_text`,
  `own_properties`, `schema_id` and `id_part` write what they read as the
  built-in does, so a declaration an extension adds reads alike.
- `options(definition)` reads the definition's inputs once into `Options`: the
  `document` and the `extensions` to keep. No stage reads the inputs while it
  runs.
- `extract_with(path, source, pipeline)` runs the pipeline over a document's
  text, and `collect(cx, compose)` over the document the definition names at the
  examined revision, as the built-in does: absent without it, and its notes
  reported as diagnostics. `extract` and `extract_source` are the built-in's.

## Stages

A `Stage` is a named step over the `Api` stages share: the `document`, its path
(`source`), the `declarations` read from it, in order, the `relationships`
between them and more `metadata`. Each stage has a factory that makes it, and
`defaults(options)` is those factories, in order, the extensions stage given
`options.extensions`, which it checks as `inputs.extensions` is checked:

| Stage                     | Factory                | What it reads                                                                                                 |
| ------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------- |
| `openapi-spec/extensions` | `extensions(patterns)` | Nothing: it keeps the `x-` extensions `patterns` names as attributes of the declarations read after it.       |
| `openapi-spec/operations` | `operations()`         | Each operation and webhook, and the parameters and inline properties it declares in place, which it contains. |
| `openapi-spec/shared`     | `shared()`             | Each shared parameter, request body and response.                                                             |
| `openapi-spec/schemas`    | `schemas()`            | Each named schema, the properties it declares, which it contains, and an enum's values.                       |
| `openapi-spec/security`   | `security()`           | Each security scheme.                                                                                         |

Compose with `before`, `after`, `replace` and `without`, by stage name, or build
a pipeline of your own from the factories: for example,
`defaults(options).replace(STAGE_EXTENSIONS, extensions(patterns))` keeps the
extensions `patterns` names, whatever the inputs say. A composition that names a
stage it doesn't have, or has two stages with one name, fails, naming the stages
it has.

A `Declaration` is an `api/v0` entity and the `object` of the document it was
read from, when it has one of its own (an operation, a parameter, a property's
schema, a shared component, a security scheme), so a stage reads a convention
there. An inline object that several media types of one body or response declare
alike is read once, from the first media type in name order, so its members'
`object` is that media type's. `attribute(name, value)` adds an attribute where
the built-in writes the extensions it keeps, after the others and before the
quiet `format` and `pattern` details; `Api::remove(id)` removes a declaration,
the members it contains and every relationship to them; `Api::declaration(id)`
finds one. Declarations an extension adds use an ID prefix of its own, never the
built-in's (`operation:`, `webhook:`, `schema:`, `parameter:`, `request-body:`,
`response:`, `security:`).

## Extending

A team's conventions are stages of its own. This one leaves out the operations
the document marks `x-internal: true`, with their members, and reads each
declaration's `x-audience` as an attribute:

```rust
use projections_extractor_openapi::{STAGE_SECURITY, Stage, defaults};

fn conventions() -> Stage {
    Stage::new("conventions", |api| {
        let internal: Vec<String> = api
            .declarations
            .iter()
            .filter(|declaration| declaration.object.is_some_and(|object| object["x-internal"] == true))
            .map(|declaration| declaration.id().to_owned())
            .collect();
        for id in internal {
            api.remove(&id);
        }
        for declaration in &mut api.declarations {
            if let Some(audience) = declaration.object.and_then(|object| object["x-audience"].as_str()) {
                declaration.attribute("audience", audience);
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_openapi::run(|options| defaults(options).after(STAGE_SECURITY, [conventions()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these conventions on top of the default and checks that every
other declaration the built-in reads is there, unchanged.

## Scripts

With the `scripts` feature (experimental), [`script`](src/script.rs) is the
module a [Starlark script](../../../docs/guides/starlark-scripts.md) loads,
`@projections/openapi`: the stage names, a factory for each stage and
`defaults(options)`, and the context a script's stage gets over the `Api`, whose
methods (`declarations`, `object`, `remove`, `attribute`, `add`, `relate`,
`warn`) are the operations above. `collect_script(cx, script)` runs the pipeline
a script composes; `openapi-spec` runs it when a definition names a script.

## Tests

```sh
cargo test -p projections-extractor-openapi
```

The built-in's output, pinned on its fixtures, is
[`openapi-spec`](../openapi-spec/README.md#tests)' test.
