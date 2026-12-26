---
description: "A Spring Boot application's beans and dependencies (spring-di)"
---

# Spring dependency injection — `spring-di`

The beans of a Spring Boot application and the dependencies its **own bean
factory** resolves, read from the application context the application's main
method builds. It writes `architecture/v0` in the shared
[dependency-injection model](../../../docs/models/dependency-injection-model.md),
for the
[dependency-injection renderer](../../renderers/dependency-injection/README.md).

```json
{
  "id": "beans",
  "extractor": "spring-di",
  "renderer": "dependency-injection",
  "inputs": { "project": "services/orders" },
  "execution": { "timeoutMs": 300000, "network": true }
}
```

<!-- prettier-ignore -->
| Input | Meaning |
| --- | --- |
| `project` | The Spring Boot application's project directory (a Gradle project applying the `java` plugin, or a Maven module); default the repository root |
| `build` | `gradle` or `maven`; default detected from `build.gradle(.kts)`/`settings.gradle(.kts)` or `pom.xml` |
| `mainClass` | The main class; default the one `@SpringBootApplication` class with a `main` method in the project's own classes |
| `profiles` | Spring profiles to activate (`spring.profiles.active`), including their profile-specific configuration files |
| `properties` | Extra Spring properties, name to value; they take precedence over the application's own configuration and over the [properties spring-di sets](#without-services) |
| `include` | `application` (default): beans defined in the application's packages, plus the beans they inject. `all`: every bean, including Spring's infrastructure |
| `snapshot` | A pre-exported `architecture/v0` state to import instead (no trust or JDK needed) |

Builds download dependencies the first time, as the project's own builds do, so
grant `execution.network`. A build and a JVM start outlast the 30 seconds other
extractors get, so `spring-di` runs for up to three minutes (180000 ms) unless
the definition sets `execution.timeoutMs` (at most 3600000); give a first run,
which downloads dependencies, the most.

The built-in is composable: it is the default composition of the public
[`spring-beans`](../spring-beans/README.md) library's stages, and this crate
only describes it. A team's own conventions, such as a stereotype annotation or
a company's `@Bean` factory pattern, are stages it adds in a small custom
extractor; see [Extending](#extending).

## How it works

Everything runs with the project's own toolchain, and Projections ships no
Spring and no third-party Java code:

1. **The project's build** reports the runtime classpath. Gradle (the project's
   `gradlew`, else `gradle` on PATH) runs `classes` through a first-party init
   script that redirects every project's build directory into a scratch
   directory. Maven (`mvnw`, else `mvn`) runs `process-classes` and
   `dependency:build-classpath` with the runtime scope; Maven writes `target/`
   as its own build would. Test dependencies (Testcontainers, Spring Boot's
   Docker Compose support declared for tests) are never on the classpath.
   Dependencies resolve from the user's usual Gradle or Maven caches.
2. **The helper** ([`spring-beans/helper/`](../spring-beans/helper), about 1,600
   lines of first-party Java) is compiled from source with the project's own
   `javac` against that classpath, so it uses the application's own Spring. The
   CLI ships the source, never a compiled class.
3. **The application's main method runs** under a `SpringApplicationHook`, the
   mechanism Spring Boot's own AOT processing uses. The hook makes the
   application non-web (`spring.main.web-application-type=none`) and eager
   (`spring.main.lazy-initialization=false`), gives it a bean factory that
   records each dependency Spring resolves, and abandons the run once the
   context has refreshed. No web server starts and no `CommandLineRunner` or
   `ApplicationRunner` runs; the context is then closed.
4. **The bean factory is read**: every bean definition and registered singleton,
   scopes, `@Primary`/`@Fallback`, qualifiers, aliases, factory methods,
   `@DependsOn`, Spring Boot's condition evaluation report, and the recorded
   resolutions. Beans the context did not create (prototypes never requested,
   request- or session-scoped targets, explicitly `@Lazy` beans) are resolved
   from their constructor, factory method and `@Autowired` members with the bean
   factory's own candidate selection, without creating them; those edges are
   `derived`, the recorded ones `authoritative`. The helper writes what it read
   as the bean model: each bean's registration facts, the annotations on its
   class and `@Bean` method, and its dependencies.
5. **Stages draw the bean model**, in Rust: `spring-di/select` keeps the beans
   `include` asks for, `spring-di/registrations` draws each one's service,
   registration and implementation, `spring-di/dependencies` its dependencies on
   the kept beans, and `spring-di/metadata` the versions, the main class and the
   limitations.

### Without services

The application starts without the services it would start or connect to, so
extraction needs no Docker, database or broker. Only settings that keep every
bean are changed, and a definition's `inputs.properties` overrides any of the
properties (the extraction's `metadata.limitations` lists the ones it overrode):

<!-- prettier-ignore -->
| Turned off | How | The beans |
| --- | --- | --- |
| Spring Boot's Docker Compose support | `spring.docker.compose.enabled=false` | Unchanged, except the connection details Docker Compose would register for its running services |
| Hibernate's schema management (create, update, validate or drop) | `spring.jpa.properties.hibernate.hbm2ddl.auto=none` and `spring.jpa.properties.jakarta.persistence.schema-generation.database.action=none` | Unchanged |
| Flyway migrations, Liquibase changelogs and Spring Boot's SQL scripts (`schema.sql`, `data.sql`, and Spring Batch's, Session's, Quartz's and Integration's) | The recording bean factory creates each initializer with its dependencies but skips its initialization; `metadata.limitations` names the beans | Unchanged |
| Kafka topic creation | `spring.kafka.admin.auto-create=false` | Unchanged |
| Kafka, RabbitMQ and JMS message listeners, Kafka Streams, and the Quartz scheduler | `spring.kafka.listener.auto-startup`, `spring.kafka.streams.auto-startup`, `spring.rabbitmq.listener.{simple,direct,stream}.auto-startup`, `spring.jms.listener.auto-startup` and `spring.quartz.auto-startup` set to `false` | Unchanged; they are created but not started |

Auto-configuration is never excluded: excluding the datasource, JPA, Flyway or
Liquibase auto-configuration removes beans, and an application whose
repositories need JPA no longer starts. On
[spring-petclinic](https://github.com/spring-projects/spring-petclinic),
excluding the datasource and JPA auto-configuration fails with
`No qualifying bean of type 'OwnerRepository'`, while with the settings above
its 1,011 entities and 820 relationships (`include: all`) are exactly those it
has without them.

This doesn't make extraction read-only. Every bean is still created and
initialized, apart from the database initializers above, so an application that
can reach a database or broker (through its configuration, a profile or
`inputs.properties`) can still write to it while it starts. For example, Quartz
with a JDBC job store (`spring.quartz.job-store-type=jdbc`) stores its jobs and
triggers when its scheduler is created, even though the scheduler doesn't start.
Extract against no services, or ones you can discard.

When the application context can't start without a service anyway (a JPA
application whose database Hibernate must reach to choose a dialect, or a bean
that connects while it is created), extraction fails at once, saying which
connection failed and what to set: a profile that uses an embedded database, the
dialect (`spring.jpa.database-platform`), or properties that reach a running
service.

An in-memory database (H2 or Derby, through a profile or Spring Boot's own
embedded database) starts empty, because no migrations, SQL scripts or schema
generation run. When the context then reads a table that doesn't exist,
extraction fails leading with the `inputs.properties` that lets Hibernate create
the tables of the application's entities:
`spring.jpa.properties.jakarta.persistence.schema-generation.database.action`,
set to `create` (`spring-beans/helper/projections/spring/MissingSchema.java`).
It says so only when the entity manager factory is Spring Boot's auto-configured
one (which reads `spring.jpa.properties`), it had started before the failure, no
`HibernatePropertiesCustomizer` of the application's could change its settings,
its schema generation is still off, and every `DataSource` is Spring Boot's own
and connects to an in-memory database. The URL is the one each data source was
built with (`DataSourceUrls.java`), whether it came from
`spring.datasource.url`, a pool's own setting such as
`spring.datasource.hikari.jdbc-url`, or Spring Boot's embedded database (read
through Spring's wrapper when no pool is on the classpath). A pool that connects
through a data source of its own (HikariCP's `dataSourceClassName`) has no known
URL. Otherwise, or when any of this can't be read, the failure is Spring's own.

The helper writes its diagnosis of any failure last, on the line after
`Projections.Spring failure:` (`FAILURE_MARKER` in
`spring-beans/src/constants.rs`), after whatever the application logged, so it
survives a long stderr cut to its end. The extractor reports that line as its
own error (`spring-beans/src/failure.rs`), which leads what it writes and is
what a failure summary shows. The build's compiler warnings and notes can't
stand in for it: they come after the error, and every Java compilation, the
helper's and the Gradle build's, runs with `-nowarn` and `-XDsuppressNotes`
(`QUIET_JAVAC`) so that they say nothing when it succeeds, and the Gradle
build's compilations without the lint the build enables (`-Xlint` arguments and
`options.deprecation`), which javac would report anyway.

Running `main` and refreshing the context run application code (constructors,
`@PostConstruct`, `@Bean` methods, auto-configuration), so the extractor
requires `--trust`. The working directory is the project directory, and
application output never reaches stdout.

## What it writes

<!-- prettier-ignore -->
| Spring | Entities and relationships |
| --- | --- |
| A bean named `n` | `service:n` → `registration` → `implementation:n` |
| The bean's registered type | `data.type` on the service: a `@Bean` method's return type (the contract), or the component class |
| The instance's class | The implementation (`StripeGateway` behind `PaymentGateway`); generated proxy and lambda classes fall back to the declared type |
| Component scanning, `@Bean` methods, `FactoryBean`s, registered singletons | `registrationKind`: `component`, `factory-method` (with `data.factory`), `factory-bean`, `instance`, or `class` for other definitions |
| `singleton` / `prototype` / `request` / `session` / `application` / custom scopes | `data.scope`, and `data.lifetime` `singleton` / `transient` / `scoped` / `singleton` / `scoped` |
| A scoped proxy and its `scopedTarget.` bean | One registration with the target's scope and `data.proxied: true` |
| Aliases | `data.aliases` on the service; dependencies resolve to the bean's canonical name |
| `@Primary`, `@Fallback`, qualifiers, `@Lazy`, `@DependsOn`, role | `primary`, `fallback`, `qualifiers`, `lazy`, `initializedAfter`, `role` on the registration |
| Conditions that matched | `data.conditions`, from Spring Boot's condition evaluation report; a file in a directory on the application's classpath is named relative to it (`file [messages.properties]`), and a jar on it (a module's, or a dependency's in the Maven or Gradle cache) by its file name (`URL [jar:common.jar!/messages.properties]`) |
| Constructor, `@Bean` method, field and method injection | `dependsOn` from the implementation to each resolved bean's service, with `injection`, `parameter`, the `requestedType`, `qualifier`, `optional`, `collection` (one edge per element bean) and `lazy` (`ObjectProvider`, `Provider`, `@Lazy`). |

A bean's identity is its name, the bean factory's own key: two beans of one type
are two services, and a dependency points at the bean Spring actually chose
(`@Primary`, a qualifier or the parameter name), not at the type that was
requested. `data.origin` is `application` for beans whose class or `@Bean`
method is in the application's auto-configuration packages (the main class's
package by default).

A parameter's dependency is identified by the type it requests and its
occurrence among its executable's parameters requesting that type
(`…:dependsOn:constructor:com.example.Repository`, then `…#2`), a field's by its
name, and never by position (identity version 2): an inserted parameter adds one
dependency and changes no other. An overloaded injection method is named with
its parameter types, so two overloads' parameters never share an ID, and a
parameter name reflection made up (`arg0`, when the class was compiled without
`-parameters`) is not recorded.

## Requirements

- A JDK 17 or newer with `javac` (`JAVA_HOME`, else `java` and `javac` on PATH),
  as the project's own build uses. Like every extractor, `spring-di` sees only
  the variables the definition grants, so list `JAVA_HOME` (and
  `GRADLE_USER_HOME`, if you set it) in `execution.environment` to use them.
- The project's Gradle (the wrapper, else `gradle` on PATH) or Maven (the
  wrapper, else `mvn` on PATH).
- Spring Boot 3.0 or newer (`SpringApplicationHook`); Spring Boot 3.x and 4.x
  are tested.

## Limitations

- The application starts without its services (see
  [Without services](#without-services)); an application context that can't
  start without one fails, as does one that reads its database while it starts,
  since migrations and SQL scripts don't run. Initialization that reaches a
  configured service can still write to it.
- Web-only auto-configuration is absent (the context is not a web application
  context), so the composition shows the application's beans, not an embedded
  server's.
- Dependencies that are not beans (`BeanFactory`, `ApplicationContext`,
  `ResourceLoader`, `ApplicationEventPublisher`) and `@Value` injections are not
  dependencies; an `ObjectProvider` that resolves nothing has no edge.
- The application's main method must run `SpringApplication`; a main class that
  does other work first runs it. Set `mainClass` to choose another.
- A Maven `project` builds with `-f <project>/pom.xml`: sibling modules resolve
  from the local repository, as they do for `mvn -f`.

## Extending

The built-in draws what Spring knows. A team's own conventions are often where a
change's meaning is: a stereotype annotation that says which bounded context a
service belongs to (`@UseCase(context = "refunds")`), or a company's `@Bean`
factory pattern that builds a client of another team's service
(`@RemoteClient(service = "fx-rates")`). Spring registers those beans like any
other, so the built-in draws them, but it can't know what the annotations mean.

Encode the convention as a stage of your own. The helper records every
annotation on a bean's class and `@Bean` method (with the annotations those are
annotated with, and each attribute as Spring merges it) in the bean model, so a
stage reads them without starting the application again. The extension is a
custom extractor: a small Rust program that runs the library's `run` with the
default composition and your stage. It draws every item the built-in draws,
under the same IDs, plus what your stage adds:

```rust
use projections_extractor_spring_beans::{STAGE_REGISTRATIONS, Stage, defaults, registration_id};
use serde_json::json;

fn main() -> std::process::ExitCode {
    // `@UseCase(context = "refunds")`: the bean belongs to its bounded context's module.
    let contexts = Stage::new("contexts", |container| {
        let modules: Vec<(String, String)> = (container.model.beans.iter())
            .filter_map(|bean| {
                let context = bean.annotation("com.example.UseCase")?.text("context")?;
                Some((registration_id(&bean.name), context.to_owned()))
            })
            .collect();
        for (id, module) in modules {
            if let Some(registration) = container.entities.get_mut(&id) {
                registration["data"]["module"] = json!(module);
            }
        }
        Ok(())
    });
    projections_extractor_spring_beans::run(|options| defaults(options).after(STAGE_REGISTRATIONS, [contexts]))
}
```

```json
{
  "id": "beans",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/beans/Cargo.toml"],
    "sources": ["tools/beans"]
  },
  "renderer": "dependency-injection",
  "inputs": { "project": "services/orders" },
  "execution": { "timeoutMs": 300000, "network": true, "environment": ["JAVA_HOME"] }
}
```

The [`spring-beans` README](../spring-beans/README.md) describes the bean model,
the stages and the drawing utilities, and the complete example its extension
conformance test runs: the stereotype, the company's `@RemoteClient` factory
convention and a platform library's beans kept as the application's own.

## Validation

`tests/fixtures/app` is one sample application with a Gradle build on Spring
Boot 4 and a Maven build on Spring Boot 3; the `after` overlay adds a service,
makes a prototype bean a singleton and swaps the implementation a `@Bean` method
returns. Its embedded H2 database has a `schema.sql` that fails if it runs, so
the suite fails unless the script initializer is skipped. The `unreachable`
overlay adds a bean that connects to the database while it is created, uses a
deprecated API and enables deprecation lint, so javac would write warnings; the
suite points it at a database that isn't running and checks that the failure is
the helper's diagnosis, without them. The opt-in native suite builds and runs
both:

```sh
PROJECTIONS_NATIVE_SPRING=1 cargo test -p projections-cli --test native_tools native_spring
```

It passed on macOS arm64 with Temurin JDK 21.0.13, Gradle 9.8.2 and Maven
3.9.16, and on Linux x64 with Temurin JDK 27.0.1, Gradle 9.9.3 and Maven 3.9.11
(Spring Boot 4.1.2 and 3.5.16). `tests/fixtures/spring.json` is the Gradle
build's extraction, imported by the Rust tests.

`tests/output.rs` pins what the built-in writes in `tests/fixtures/goldens`,
byte for byte: the extraction or failure, and the diagnostics, for each input
and each way a tool can answer (a failed or missing build, JDK or helper). With
`PROJECTIONS_NATIVE_SPRING=1` it also builds and runs the fixture application
with Gradle and Maven, with and without the overlays, and pins each extraction
or failure, and the bean model the helper writes for the Gradle build
(`gradle.model.json`), which the default stages draw as `gradle.json` in every
run, without a JDK. `PROJECTIONS_UPDATE_GOLDEN=1` rewrites them:

```sh
cargo test -p projections-extractor-spring-di
PROJECTIONS_NATIVE_SPRING=1 cargo test -p projections-extractor-spring-di --test output
```

The fixture's builds resolve dependencies and plugins from Maven Central and the
Gradle Plugin Portal for now. Microsoft's package feed proxy has a planned Maven
endpoint, `https://packagefeedproxy.microsoft.io/maven/`; switch the fixture to
it once it is live.
