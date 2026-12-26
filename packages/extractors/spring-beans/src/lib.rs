//! The core of the `spring-di` built-in, public so a team composes its own Spring conventions on top of it rather than
//! fork it: the beans of a Spring Boot application and the dependencies its own bean factory resolves, read from the
//! application context its main method builds, as the `dependency-injection/v0` model on `architecture/v0`.
//!
//! The [helper](https://github.com/githubnext/projections/tree/main/packages/extractors/spring-beans/helper), compiled
//! with the project's JDK against the application's runtime classpath (which its Gradle or Maven build reports), runs
//! the main method without a web server, records every dependency the bean factory resolves and stops before any
//! runner. It writes the bean model ([`Model`]): each [`Bean`] with its registration facts, the [`Annotation`]s on its
//! class and `@Bean` method, and its [`Dependency`]s.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Container`], each made by its factory, the
//! definition's inputs read once into [`Options`] ([`options()`]): [`STAGE_SELECT`] ([`select`]) keeps the
//! application's beans and the beans they inject, [`STAGE_REGISTRATIONS`] ([`registrations`]) draws each one's service,
//! registration and implementation, [`STAGE_DEPENDENCIES`] ([`dependencies`]) its dependencies and [`STAGE_METADATA`]
//! ([`metadata`]) the metadata. A team's convention is a
//! stage of its own that reads the same facts: a custom stereotype annotation, or a company's `@Bean` factory
//! annotation. [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_spring_beans::{STAGE_REGISTRATIONS, Stage, defaults, registration_id};
//! use serde_json::json;
//!
//! fn main() -> std::process::ExitCode {
//!     // `@UseCase(context = "billing")` is the team's stereotype: its beans belong to a bounded context.
//!     let contexts = Stage::new("contexts", |container| {
//!         let modules: Vec<(String, String)> = container
//!             .model
//!             .beans
//!             .iter()
//!             .filter_map(|bean| {
//!                 let context = bean.annotation("com.example.UseCase")?.text("context")?;
//!                 Some((registration_id(&bean.name), context.to_owned()))
//!             })
//!             .collect();
//!         for (id, module) in modules {
//!             if let Some(registration) = container.entities.get_mut(&id) {
//!                 registration["data"]["module"] = json!(module);
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_spring_beans::run(|options| defaults(options).after(STAGE_REGISTRATIONS, [contexts]))
//! }
//! ```

mod constants;
mod container;
mod extract;
mod failure;
mod helper;
mod model;
mod options;
mod pipeline;
mod toolchain;

pub use constants::{DEFAULT_TIMEOUT_MS, WITHOUT_SERVICES};
pub use container::{
    Container, IMPLEMENTATION_PREFIX, Origin, REGISTRATION_SUFFIX, SERVICE_PREFIX, binds, depends_on, implementation, implementation_id,
    implements, registration, registration_id, relationship, service, service_id,
};
pub use extract::{EXTRACTOR, SCHEMA, VOCABULARY, compose, extract, run};
pub use helper::analyze;
pub use model::{Annotation, Bean, Definition, Dependency, FactoryMethod, Implementation, Model, lifetime};
pub use options::{Application, Include, Options, effective_properties, options, overridden, requires_trust, without_services};
pub use pipeline::{
    Pipeline, STAGE_DEPENDENCIES, STAGE_METADATA, STAGE_REGISTRATIONS, STAGE_SELECT, Stage, defaults, dependencies, metadata,
    registrations, select,
};
pub use toolchain::{Build, argument_file, detect, jdk_tool, launcher};

#[cfg(test)]
mod tests;
