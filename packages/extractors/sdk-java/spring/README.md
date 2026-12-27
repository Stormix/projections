---
description: "spring-di's library in Java: the bean model, its options and the named stages a team composes its Spring conventions on"
---

# Spring

`com.githubnext.projections:projections-spring` is the library of the
`spring-di` built-in in Java, on the [Java extractor SDK](../README.md), public
so a team can encode its own Spring conventions on top of it rather than fork
it: the beans of a Spring Boot application and the dependencies its own bean
factory resolves, drawn as the `dependency-injection/v0` vocabulary on
`architecture/v0`. Its package is
`com.githubnext.projections.extractors.spring`, and it depends on the SDK and
the JDK alone, from Java 17. It's released with the SDK
([installing](../README.md#installing)), at the CLI's version:

```xml
<dependency>
  <groupId>com.githubnext.projections</groupId>
  <artifactId>projections-spring</artifactId>
  <version>VERSION</version>
</dependency>
```

The `spring-di` built-in is this library's default composition: its program,
[`cmd/spring-di`](../cmd/spring-di), is `SpringDi.run(SpringDi::defaults)`,
which the CLI embeds as a jar (`../scripts/publish.mjs`) and runs with the
repository's JDK ([`spring-di`](../../spring-di/README.md) describes the
built-in). It draws exactly what the built-in's Rust implementation drew before
it moved here, byte for byte: `GoldenTest` and `LiveTest` hold it to that
implementation's output.

## How it reads the application

The library builds the application with its own Gradle or Maven build and runs
its main method with the
[helper](src/main/resources/com/githubnext/projections/extractors/spring/helper/projections/spring),
first-party Java source this library ships as resources. The helper imports only
the JDK and Spring, so it's compiled at extraction time with the repository's
JDK against the application's own runtime classpath: no Spring, or any other
library, is bundled.

- The build is `inputs.build`, else detected (`BuildTool.detect`): Gradle when
  the project has a Gradle build or settings file, else Maven for a `pom.xml`.
  It runs the project's wrapper (`gradlew`, `mvnw`) from the project or a
  directory above it in the repository, else `gradle` or `mvn` on PATH, with
  `JAVA_HOME` and `GRADLE_USER_HOME` beside the definition's grants. Gradle runs
  an init script that reports the runtime classpath and keeps every build output
  in the extraction's scratch directory; Maven runs `process-classes` and
  `dependency:build-classpath`.
- The repository's JDK is `JAVA_HOME`'s, else `javac` and `java` on PATH. It
  compiles the helper (`--release 17`) in a scratch directory in the system's
  temporary directory, then runs it as `projections.spring.Extractor` with the
  application's classes, its main class and every property it starts with.
- A failure says why in `spring-di`'s words: no build, a build tool or JDK that
  can't be run, a build that failed or isn't a Java project, an empty classpath,
  a helper that doesn't compile (an application before Spring Boot 3), and the
  helper's own diagnosis of a context that can't start.

## The core

- `SpringDiOptions.read(request)` reads the definition's inputs once
  (`snapshot`, `project`, `build`, `include`, `mainClass`, `properties`,
  `profiles`), failing as the built-in does on an invalid one; it's the only
  class that reads them. `effectiveProperties()` is every property the
  application starts with: `SpringDiOptions.WITHOUT_SERVICES`, which start it
  without the services it would start or connect to, then `properties` and the
  profiles over them.
- `BeanModel` is the bean model the helper reads from the application's own bean
  factory: Spring's versions, the main class, the application's packages, the
  beans whose database initialization didn't run, and every `Bean`, with
  - its name, aliases, `contract()` (the service's `type`),
    `registrationKind()`, `implementation()` and `factoryMethod()` (with its
    `signature()`);
  - its `definition()`: scope, `primary`, `fallback`, `lazy`, qualifiers,
    `initializedAfter`, role and the conditions that registered it;
  - `definingClass()`, the class whose package says whether it is the
    application's;
  - **convention facts**: the `annotations()` on its implementation's class, and
    on its `@Bean` method, with the annotations those are annotated with
    (`distance()` 1 and more), each attribute as Spring merges it.
    `bean.annotation(type)` and `bean.factoryAnnotation(type)` find one,
    `annotation.text(name)` reads an attribute;
  - its `dependencies()`: each injection point and the beans Spring chose for
    it, `authoritative` when the bean factory resolved it, `derived` when it was
    resolved by Spring's rules without creating the bean.

  It's a record over the helper's JSON, as the SDK's protocol types are
  (`BeanModel.of(json)`): a list it answers is the model's own, so a stage may
  reorder or remove beans.

- `SpringDi.compose(model, pipeline)` draws a model with a composition, without
  running anything: a pinned model, or one a test writes.
- `Application.read(request, options)` resolves the `Application` the options
  select in the revision: its project directory, build, main class and every
  property it starts with; none when the revision doesn't have the project.
  `SpringDi.analyze(request, application)` builds and runs it, and returns its
  bean model. `BeanModelSource.LIVE` is both, the source of the built-in's
  model.
- `SpringDi.extract(request, compose)` is the whole extractor: it checks the
  run's trust when the definition runs the application, reads the options, and
  draws the model the application gives with `compose(options)`.
  `SpringDi.extract(request, compose, source)` reads the model with a
  `BeanModelSource` of your own instead. A pre-exported snapshot
  (`inputs.snapshot`) is the extraction as it is, without the stages; a revision
  without the snapshot, or without the project, has no beans.
  `SpringDi.run(compose)` runs `extract` as the extractor process, so the
  built-in is `SpringDi.run(SpringDi::defaults)`.

## Stages

Stages run in order over a shared `Container`: the model, the beans the
extraction keeps (`kept()`), and the `entities()`, `relationships()`,
`metadata()` and `limitations()` drawn so far, by ID (drawing an item again with
its ID replaces it).

| Stage                     | Constant              | What it does                                                                                         |
| ------------------------- | --------------------- | ---------------------------------------------------------------------------------------------------- |
| `spring-di/select`        | `STAGE_SELECT`        | Keeps the application's beans (or every bean, with `include: all`), plus the beans they inject.      |
| `spring-di/registrations` | `STAGE_REGISTRATIONS` | Draws each kept bean's service, registration and implementation, with `register(name)`.              |
| `spring-di/dependencies`  | `STAGE_DEPENDENCIES`  | Draws each kept bean's `dependsOn` relationship to each kept bean Spring chose for it.               |
| `spring-di/metadata`      | `STAGE_METADATA`      | Writes Spring's versions, the main class, `include`, the application's packages and the limitations. |

Each stage has a factory on `SpringDi` that makes it: `select(include)`,
`registrations()`, `dependencies()` and `metadata(include, properties)`.
`SpringDi.defaults(options)` is the built-in, built from them: it gives the
select and metadata stages which beans the options keep, and the metadata stage
the properties the application starts with; no stage reads the inputs while it
runs. The metadata stage checks the properties it's given as the inputs are
checked. `SpringDi.defaults()` is the built-in for a definition without inputs.

The SDK's `Pipeline` has `before`, `after`, `replace` and `without`; naming a
stage the composition lacks, or two stages with one name, fails as it's
composed, naming the stages it has, before any stage runs or the model is read.
`BeanItems` draws as the default stages do: `service`, `registration`,
`implementation`, `binds`, `implementing` and `dependsOn` build a bean's items,
and `container.origin(bean)` says whether it is the application's.

The built-in's items are `service:<bean name>`,
`service:<bean name>:registration` and `implementation:<bean name>`
(`BeanItems.SERVICE_PREFIX`, `REGISTRATION_SUFFIX`, `IMPLEMENTATION_PREFIX`;
`serviceId`, `registrationId`, `implementationId`), and their relationships' IDs
start with those. Give the items a stage adds a prefix of its own (`remote:`),
so they never collide with the built-in's.

## Extending

A team's conventions are stages of its own, composed on top of `defaults`.
[`ExtendTest`](src/test/java/com/githubnext/projections/extractors/spring/extend/ExtendTest.java)
is the extension conformance test, which composes three on top of the defaults,
through this library alone:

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

```java
static Stage<Container> remoteClients() {
    return new Stage<>("remote-clients", container -> {
        for (Bean bean : container.model().beans()) {
            Annotation client = bean.factoryAnnotation("com.example.orders.house.RemoteClient");
            String service = client == null ? null : client.text("service");
            if (service == null || !container.kept().contains(bean.name())) {
                continue;
            }
            String remote = "remote:" + service;
            container.addEntity(new Entity().id(remote).kind("remote-service").label(service)
                    .data(new JsonObject().with("name", service)));
            String from = BeanItems.implementationId(bean.name());
            container.addRelationship(BeanItems.relationship(from + ":calls:" + remote, "calls", from, remote));
        }
    });
}

static Pipeline<Container> conventions(SpringDiOptions options) {
    return SpringDi.defaults(options)
            .before(SpringDi.STAGE_SELECT, platform())
            .after(SpringDi.STAGE_REGISTRATIONS, contexts())
            .after(SpringDi.STAGE_DEPENDENCIES, remoteClients());
}

public static void main(String[] args) {
    SpringDi.run(Conventions::conventions);
}
```

The test holds the conventions to the extension conformance harness,
`projections-extractor-testing`'s `Preservation.compose`: every item the
built-in draws is there, as the built-in draws it, but for the `module` the
stereotype adds to a service's and a registration's data, which is the one
change to the built-in's items this library documents; and the composition is
deterministic.

## Tests

```sh
java packages/extractors/sdk-java/Build.java test     # the SDK's tests, this library's among them
java packages/extractors/sdk-java/Build.java test GoldenTest
```

`GoldenTest` runs each case of
[`fixtures/cases.json`](src/test/resources/fixtures/cases.json) (the inputs, and
the bean model a source reads) and compares what the library writes with the
Rust built-in's output for the case
([`fixtures/goldens`](src/test/resources/fixtures/goldens)), byte for byte, in
canonical JSON. A failure the SDKs summarize in their own words, a refused
run's, and a snapshot whose items aren't in order of ID, which the Java SDK
writes in that order and the Rust SDK as the snapshot lists them, are the
documented exceptions.

`LiveTest` does the same for the live path, each case of
[`fixtures/live.json`](src/test/resources/fixtures/live.json) a revision whose
build, `javac` and `java` are POSIX shell scripts that answer as the real tools
do, run as the extractor process with them on its PATH or in its `JAVA_HOME`
([`fixtures/goldens/live`](src/test/resources/fixtures/goldens/live)), so it
skips on Windows. `ToolchainTest` checks the arguments and properties the build
and the JDK are given, and `HelperTest` compiles and runs the helper's diagnoses
with this JDK, without Spring
([`fixtures/helper-checks`](src/test/resources/fixtures/helper-checks)). Until
the Rust built-in is removed, `HelperTest` and `ToolchainTest` also hold the
helper's sources, its checks and the Gradle init script to the Rust crate's,
byte for byte.
