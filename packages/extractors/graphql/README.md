---
description: "The core of graphql-schema, public so a team composes its own schema conventions on top"
---

# GraphQL

`projections-extractor-graphql` is the core of the
[`graphql-schema`](../graphql-schema/README.md) built-in, public so a team can
encode its own schema conventions on top of it rather than fork it. The built-in
is this crate's default composition:

```rust
projections_extractor_graphql::collect(cx, defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_graphql::run(|options| defaults(options).after(STAGE_DIRECTIVES, [conventions()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-graphql = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
```

## The core

- `lex` and `parse(file, source)` read GraphQL's lexical grammar and its type
  system definitions (October 2021 specification) into a syntax tree:
  `Document`, `Definition`, `TypeDefinition`, `Field`, `InputValue`,
  `EnumValue`, `DirectiveDefinition`, `SchemaDefinition`, `Directive`, `TypeRef`
  and `ConstValue`, each definition with its `Location`. Operations and
  fragments are skipped and counted (`Definition::Executable`).
  `declares_schema` says whether a file defines any part of a schema.
- `Schema::new(documents)` is the one schema the documents define: each type
  with its extensions folded in, each directive definition, the schema
  definition, its `roots()` and what reading them left out (`notes`).
- `type_text`, `value_text`, `directive_text`, `arguments_text`,
  `input_value_text`, `argument_list_text`, `type_signature`,
  `directive_signature`, `field`, `input_field`, `enum_value`,
  `directive_attributes`, `deprecation`, `evidence`, `type_id`, `member_id` and
  `directive_id` write what they read as the built-in does, so a declaration an
  extension adds reads alike.
- `extract(sources, pipeline)` runs the pipeline over files' text, and
  `collect(cx, compose)` over the files the definition selects at the examined
  revision, as the built-in does: absent without them, and its notes reported as
  diagnostics.

## Stages

A `Stage` is a named step over the `Api` stages share: the `schema`, the
`declarations` read from it, in order, the `relationships` between them and more
`metadata`. `defaults(options)` is, in order:

| Stage                       | What it reads                                                                                 |
| --------------------------- | --------------------------------------------------------------------------------------------- |
| `graphql-schema/schema`     | The root operation types, as the `schema` declaration.                                        |
| `graphql-schema/types`      | Each named type, and the fields, input fields and enum values it declares, which it contains. |
| `graphql-schema/directives` | Each directive definition.                                                                    |

Each stage has a factory that makes it: `schema()`, `types()` and
`directives()`; none has settings. `collect` reads the sources `Options` selects
(`paths` and `exclude`), which `options(definition)` reads once from the
definition's inputs, and runs `compose(options)` over them.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have fails, naming the stages it has.

A `Declaration` is an `api/v0` entity with the `directives` applied to it and
its `description`, as the documents write them, so a stage reads a convention
there (`directive(name)` finds one). `attribute(name, value)` adds an attribute
after the others; `Api::remove(id)` removes a declaration, the members it
contains and every relationship to them; `Api::declaration(id)` finds one.
Declarations an extension adds use an ID prefix of their own, never the
built-in's (`type:`, `directive:`, `schema`).

## Extending

A team's conventions are stages of its own. This one leaves out the fields and
types the schema marks `@internal`, with their members, and reads the team that
owns a type from an `Owner:` line of its description as an attribute:

```rust
use projections_extractor_graphql::{STAGE_DIRECTIVES, Stage, defaults};

fn conventions() -> Stage {
    Stage::new("conventions", |api| {
        let internal: Vec<String> = api
            .declarations
            .iter()
            .filter(|declaration| declaration.directive("internal").is_some())
            .map(|declaration| declaration.id().to_owned())
            .collect();
        for id in internal {
            api.remove(&id);
        }
        for declaration in &mut api.declarations {
            let owner = declaration
                .description
                .as_deref()
                .and_then(|description| description.lines().find_map(|line| line.strip_prefix("Owner: ")))
                .map(str::to_owned);
            if let Some(owner) = owner {
                declaration.attribute("owner", &owner);
            }
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_graphql::run(|options| defaults(options).after(STAGE_DIRECTIVES, [conventions()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these conventions on top of the default and checks that every
other declaration the built-in reads is there, unchanged.

## Tests

```sh
cargo test -p projections-extractor-graphql
```

The built-in's output, pinned on its fixtures, is
[`graphql-schema`](../graphql-schema/README.md#tests)' test.
