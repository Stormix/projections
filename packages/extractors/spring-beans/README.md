---
description: "The core of spring-di, public so a team composes its own Spring conventions on top"
---

# Spring beans

`projections-extractor-spring-beans` is the core of the
[`spring-di`](../spring-di/README.md) built-in, public so a team can encode its
own Spring conventions on top of it rather than fork it. The built-in is this
crate's default composition:

```rust
projections_extractor_spring_beans::extract(cx, projections_extractor_spring_beans::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_spring_beans::run(|options| defaults(options).after(STAGE_REGISTRATIONS, [contexts()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-spring-beans = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
serde_json = "1"
```

## The core

- `options(definition)` reads the definition's inputs once into `Options`
  (`snapshot`, `project`, `build`, `include`, `mainClass`, `properties`,
  `profiles`), and `requires_trust(inputs)` says whether they run the
  application, so need `--trust`; `extract` checks that before it reads them.
  `Application::read(cx, options)` resolves the `Application` they select in the
  revision: its project directory, build, main class and every property it
  starts with.
- `analyze(cx, application)` builds the application with its own Gradle or Maven
  build, compiles the [helper](helper) against its runtime classpath with its
  own JDK, runs its main method without a web server and returns the bean model.
  It checks the application as its inputs are checked before it runs anything.
- `Model` is the bean model: Spring's versions, the main class, the
  application's packages, the beans whose database initialization didn't run,
  and every `Bean`, with
  - its name, aliases, contract (`contract`, the service's `type`),
    `registration_kind`, `implementation` and `factory_method` (with its
    `signature()`);
  - its `definition`: scope, `primary`, `fallback`, `lazy`, qualifiers,
    `initialized_after`, role and the conditions that registered it;
  - `defining_class`, the class whose package says whether it is the
    application's;
  - **convention facts**: the `annotations` on its implementation's class, and
    on its `@Bean` method, with the annotations those are annotated with
    (`distance` 1 and more), each attribute as Spring merges it (an
    `@AliasFor`'s value too). `bean.annotation(type)` and
    `bean.factory_annotation(type)` find one, `annotation.text(name)` reads an
    attribute;
  - its `dependencies`: each injection point and the beans Spring chose for it,
    `authoritative` when the bean factory resolved it, `derived` when it was
    resolved by Spring's rules without creating the bean.
- `compose(model, &pipeline)` draws a model with a pipeline, without a JDK: a
  pinned model, or one a test writes.

## Stages

Stages run in order over a shared `Container`: the model, the beans the
extraction keeps (`kept`), and the `entities`, `relationships`, `metadata` and
`limitations` drawn so far, by ID (drawing an item again with its ID replaces
it).

| Stage                     | Constant              | What it does                                                                                         |
| ------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------- |
| `spring-di/select`        | `STAGE_SELECT`        | Keeps the application's beans (or every bean, with `include: all`), plus the beans they inject.      |
| `spring-di/registrations` | `STAGE_REGISTRATIONS` | Draws each kept bean's service, registration and implementation, with `register(name)`.              |
| `spring-di/dependencies`  | `STAGE_DEPENDENCIES`  | Draws each kept bean's `dependsOn` relationship to each kept bean Spring chose for it.               |
| `spring-di/metadata`      | `STAGE_METADATA`      | Writes Spring's versions, the main class, `include`, the application's packages and the limitations. |

Each stage has a factory that makes it: `select(include)`, `registrations()`,
`dependencies()` and `metadata(include, properties)`. `defaults(options)` is the
built-in, built from them: it gives the select and metadata stages which beans
`Options` keeps, and the metadata stage the properties the application starts
with (`Options::effective_properties`); no stage reads the inputs while it runs.
The metadata stage checks the properties it's given as the inputs are checked.

`Pipeline` has `before`, `after`, `replace` and `without`; naming a stage the
composition lacks, or two stages with one name, fails when it runs, naming the
stages it has. The drawing utilities the default stages use are public too:
`service`, `registration`, `implementation`, `binds`, `implements` and
`depends_on` build a bean's items, and `container.origin(bean)` says whether it
is the application's.

The built-in's items are `service:<bean name>`,
`service:<bean name>:registration` and `implementation:<bean name>`
(`SERVICE_PREFIX`, `REGISTRATION_SUFFIX`, `IMPLEMENTATION_PREFIX`; `service_id`,
`registration_id`, `implementation_id`), and their relationships' IDs start with
those. Give the items a stage adds a prefix of their own (`remote:`), so they
never collide with the built-in's.

## Example

[`tests/extend.rs`](tests/extend.rs) is the extension conformance test, which
composes three conventions on top of the defaults:

- **A stereotype.** `@UseCase(context = "refunds")`, the team's annotation (a
  `@Service`), puts a bean's service and registration in its bounded context's
  `module`, after `registrations`.
- **A company `@Bean` factory pattern.** A `@Bean` method annotated
  `@RemoteClient(service = "fx-rates")` builds a client of another team's
  service; after `dependencies`, a stage draws that service as a `remote:`
  entity the client's implementation `calls`.
- **A platform library.** Beans of the company's platform library,
  `@PlatformComponent`, are kept as the application's are, before `select`,
  which keeps the beans they inject.

```rust
fn remote_clients() -> Stage {
    Stage::new("remote-clients", |container: &mut Container| {
        let clients: Vec<(String, String)> = (container.model.beans.iter())
            .filter(|bean| container.kept.contains(&bean.name))
            .filter_map(|bean| Some((bean.name.clone(), bean.factory_annotation(REMOTE_CLIENT)?.text("service")?.to_owned())))
            .collect();
        for (name, service) in clients {
            let remote = format!("remote:{service}");
            container.add_entity(json!({"id": remote, "kind": "remote-service", "label": service, "data": {"name": service}}));
            let client = implementation_id(&name);
            container.add_relationship(json!({"id": format!("{client}:calls:{remote}"), "kind": "calls", "from": client, "to": remote}));
        }
        Ok(())
    })
}

fn conventions(options: &Options) -> Pipeline {
    defaults(options)
        .before(STAGE_SELECT, [platform()])
        .after(STAGE_REGISTRATIONS, [contexts()])
        .after(STAGE_DEPENDENCIES, [remote_clients()])
}
```

It checks that every item the built-in draws is there, as the built-in draws it,
but for the context the stereotype adds. With `PROJECTIONS_NATIVE_SPRING=1`, it
also builds `spring-di`'s fixture application with the
[`house`](tests/fixtures/house) overlay (the annotations and the classes that
use them) and reads it with the conventions.

## The helper

The helper is first-party Java source, shipped with Projections (the CLI embeds
it as `helpers/spring`) and compiled at extraction time with the project's own
JDK, against the application's own Spring. It imports only the JDK and Spring.
How it starts the application without its services, records dependency
resolution and diagnoses a context that can't start is in
[`spring-di`'s README](../spring-di/README.md#how-it-works).

## Tests

```sh
cargo test -p projections-extractor-spring-beans
PROJECTIONS_NATIVE_SPRING=1 cargo test -p projections-extractor-spring-beans --test extend
```

The unit tests compile and run the helper's diagnoses (`tests/*Check.java`) with
the user's JDK, without Spring. `spring-di`'s `tests/output.rs` pins the
built-in's output, and the bean model of its fixture application, which the
default stages draw as it.
