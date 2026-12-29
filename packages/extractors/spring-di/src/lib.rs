//! Spring Boot beans and the dependencies the application's own bean factory
//! resolves, read from the application context its main method builds.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md):
//! everything it extracts is the public `projections-spring` Java library
//! (`packages/extractors/sdk-java/spring`), and its extraction is that library's
//! default composition, `SpringDi.run(SpringDi::defaults)`, as a custom extractor
//! that composes its own conventions on top runs it. This crate only describes it,
//! reads a pre-exported snapshot, checks the inputs (with the library's checks and
//! words, which the program makes again) and looks for the project before anything
//! runs, and runs its prebuilt program with the repository's JDK
//! (`../java-support`).

use anyhow::{Context as _, Result, anyhow};
use projections_extractor_java_support::Program;
use projections_extractor_sdk::{Context, Descriptor, Diagnostic, Failed, Trust, fail, input, object, read_json, strings, text};
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// How long an extraction may run when its definition sets no `execution.timeoutMs`: long enough for a Gradle or Maven
/// build and two JVM starts, which together outlast the 30 seconds other extractors get.
pub const DEFAULT_TIMEOUT_MS: u64 = 180_000;

/// The schema every extraction has.
pub const SCHEMA: &str = "architecture/v0";

/// The vocabulary every extraction declares, defined in `docs/models/dependency-injection-model.md`.
pub const VOCABULARY: &str = "dependency-injection/v0";

pub const ID: &str = "spring-di";

pub fn descriptor() -> Descriptor {
    Descriptor {
        id: ID,
        title: "Spring dependency injection",
        description: "Spring Boot beans and the dependencies the application's own bean factory resolves",
        schema: SCHEMA,
        renderer: "dependency-injection",
        trust: Trust::WhenExecutingTools,
        access: projections_extractor_sdk::Access::Checkout,
        determinism: projections_extractor_sdk::Determinism::Environmental,
        inputs: json!({
            "project": "Application project directory; default the repository root",
            "build": "gradle or maven; default detected from the project",
            "mainClass": "Main class; default the one @SpringBootApplication class with a main method",
            "profiles": "Spring profiles to activate",
            "properties": "Extra Spring properties, name to value",
            "include": "application (default: beans in the application's packages and the beans they inject) or all",
            "snapshot": "Pre-exported DI state",
        }),
        template_inputs: None,
        template_execution: Some(json!({"environment": ["HOME", "USERPROFILE", "JAVA_HOME", "GRADLE_USER_HOME"]})),
        detects: &["**/*Application.java", "**/*Application.kt"],
    }
}

/// Whether a definition with `inputs` requires `--trust`: a snapshot is read; anything else runs the application.
pub fn requires_trust(inputs: &Value) -> bool {
    inputs.get("snapshot").is_none()
}

/// What its tools reach over the network with `inputs`: building the project downloads from Maven or Gradle
/// repositories, and starting the application reaches whatever its configuration names; a snapshot reaches nothing.
pub fn network(inputs: &Value) -> Option<projections_extractor_sdk::Network> {
    use projections_extractor_sdk::{Network, NetworkKind, Offline};
    inputs.get("snapshot").is_none().then_some(Network {
        reaches: "Maven or Gradle repositories, and the services the application's configuration names (it starts the application)",
        kind: NetworkKind::Application,
        offline: Offline::Unavailable(Some(projections_extractor_sdk::OFFLINE_FROM_SNAPSHOT)),
        remote_only: false,
    })
}

/// The files whose changes may change what it shows, given `inputs`: its default relevance hints, globs relative to the
/// project ([`projections_extractor_sdk::relevance`]). Soft: they never limit what it reads.
pub fn relevance(inputs: &Value) -> Vec<String> {
    use projections_extractor_sdk::relevance::*;

    let snapshot = named(inputs, &["snapshot"]);
    if !snapshot.is_empty() {
        return snapshot;
    }
    let mut hints = under_input(
        inputs,
        "project",
        &["**/src/main/**", "**/pom.xml", "**/build.gradle", "**/build.gradle.kts"],
    );
    hints.extend(under(".", &["settings.gradle", "settings.gradle.kts"]));
    hints
}

/// The programs this extractor runs with `inputs`, which `projections doctor` and `explore` check are installed.
pub fn programs(inputs: &Value) -> Vec<projections_extractor_sdk::Program> {
    if inputs.get("snapshot").is_some() {
        return Vec::new();
    }
    // The build tool is the project's own wrapper, or Gradle or Maven, which the build reports itself.
    vec![projections_extractor_sdk::Program {
        home: Some("JAVA_HOME"),
        ..projections_extractor_sdk::Program::fixed(
            "javac",
            "install a JDK 17 or newer (https://adoptium.net) and put it on PATH, or set JAVA_HOME and grant it in execution.environment",
        )
    }]
}

/// The built-in's program (`packages/extractors/sdk-java/cmd/spring-di`), which runs the `projections-spring` library's
/// `SpringDi.defaults()`.
const PROGRAM: Program = Program {
    id: ID,
    jar: "projections-spring-di.jar",
    schema: SCHEMA,
};

/// The extraction of the application the definition `cx` runs selects, drawn by its program, or a pre-exported snapshot
/// as it is, each declaring [`VOCABULARY`]. A revision without the declared snapshot or project (before it was added)
/// has no beans, and needs neither the program nor a JDK.
pub fn collect(cx: &Context) -> Result<Value> {
    let mut extraction = match read(cx)? {
        Inputs::Snapshot(snapshot) => self::snapshot(cx, &snapshot, SCHEMA)?,
        Inputs::Absent => projections_extractor_sdk::extraction(SCHEMA, vec![], vec![], None),
        // Interim, until the Java extractors publish to Maven Central (.decisions/0102-built-ins-bundled-until-their-package-publishes.md).
        Inputs::Application => projections_extractor_java_support::program(cx, &PROGRAM)?,
    };
    extraction["vocabularies"] = json!([VOCABULARY]);
    Ok(extraction)
}

/// The summary of an `inputs.snapshot` that isn't a file.
const SNAPSHOT: &str = "inputs.snapshot isn't a file: set it to the bean snapshot's path, relative to the project";

/// The summary of a snapshot that can't be read as an exported extraction.
const UNREADABLE: &str = "The bean snapshot can't be read: fix the file inputs.snapshot names, or export it again";

/// The summary of an `inputs.project` that isn't the application's project directory.
const PROJECT: &str = "inputs.project isn't a directory in the repository: set it to the Spring Boot application's project directory";

/// The summary of an `inputs.build` that isn't a build.
const BUILD: &str = "inputs.build isn't a build spring-di runs: set it to gradle or maven";

/// The summary of an `inputs.include` that isn't a selection of beans.
const INCLUDE: &str = "inputs.include isn't a selection of beans: set it to application or all";

/// The summary of an `inputs.properties` that isn't a map of property names to single-line values.
const PROPERTIES: &str = "inputs.properties isn't a map of property names to single-line values: fix the entry the first error names";

/// The summary of an `inputs.profiles` that isn't a list of profiles.
const PROFILES: &str = "inputs.profiles isn't a list of profiles: set it to the names of the Spring profiles to activate";

/// The summary of an `inputs.mainClass` that isn't a class name.
const MAIN_CLASS: &str = "inputs.mainClass isn't a class name: set it to the application's main class, or leave it out to find it";

/// What the built-in does with a definition's inputs.
enum Inputs {
    /// Reads the pre-exported extraction at this path.
    Snapshot(String),
    /// Runs the application in this project, which the revision has.
    Application,
    /// Nothing: the revision doesn't have the project.
    Absent,
}

/// What the definition `cx` runs asks of the built-in, after the trust running the application requires: its inputs
/// checked in the library's order (`inputs.snapshot` alone when it's given, else `inputs.project`, `inputs.build`,
/// `inputs.include`, `inputs.properties`, `inputs.profiles`, then `inputs.mainClass`), failing as the library does on
/// an invalid one, then the project looked for.
fn read(cx: &Context) -> Result<Inputs> {
    let definition = cx.definition();
    let inputs = &definition["inputs"];
    // The main method, the build and every bean's construction are repository code.
    if requires_trust(inputs) {
        cx.require_trust()?;
    }
    if inputs.get("snapshot").is_some() {
        let snapshot = input(definition, "snapshot", None).map_err(|error| failing(SNAPSHOT, None, error))?;
        return Ok(Inputs::Snapshot(snapshot.to_owned()));
    }
    let project = input(definition, "project", Some(".")).map_err(|error| failing(PROJECT, None, error))?;
    if inputs.get("build").is_some() {
        input(definition, "build", None)
            .and_then(|name| match name {
                "gradle" | "maven" => Ok(()),
                other => Err(anyhow!("inputs.build must be gradle or maven, not {other}")),
            })
            .map_err(|error| failing(BUILD, None, error))?;
    }
    match input(definition, "include", Some("application")) {
        Ok("application" | "all") => {}
        Ok(_) => return Err(failing(INCLUDE, None, anyhow!("inputs.include must be application or all"))),
        Err(error) => return Err(failing(INCLUDE, None, error)),
    }
    let mut properties = BTreeMap::new();
    if let Some(value) = inputs.get("properties") {
        read_properties(value, &mut properties).map_err(|error| failing(PROPERTIES, None, error))?;
    }
    if let Some(value) = inputs.get("profiles") {
        strings(value, "inputs.profiles").map_err(|error| failing(PROFILES, None, error))?;
    }
    if inputs.get("mainClass").is_some() {
        input(definition, "mainClass", None).map_err(|error| failing(MAIN_CLASS, None, error))?;
    }
    Ok(if cx.subject_exists(project)? {
        Inputs::Application
    } else {
        Inputs::Absent
    })
}

/// The pre-exported extraction at `snapshot`, as it is; none when the revision doesn't have it (before it was added),
/// which is recorded as a missing input.
fn snapshot(cx: &Context, snapshot: &str, schema: &str) -> Result<Value> {
    text(&json!(snapshot), "inputs.snapshot").map_err(|error| failing(SNAPSHOT, None, error))?;
    if !cx.subject_exists(snapshot)? {
        return Ok(projections_extractor_sdk::extraction(schema, vec![], vec![], None));
    }
    // A writer wrote it, exact numbers and all, which this extractor's own writer writes again.
    read_json(cx.root(), snapshot)
        .and_then(|mut value| {
            projections_extractor_sdk::numbers::read_written(&mut value);
            projections_extractor_sdk::exported(value, schema)
        })
        .map_err(|error| failing(UNREADABLE, Some(snapshot), error))
}

/// Each of `inputs.properties` (`value`) into `properties`, by name.
fn read_properties(value: &Value, properties: &mut BTreeMap<String, String>) -> Result<()> {
    for (name, value) in object(value, "inputs.properties")? {
        let value = value
            .as_str()
            .with_context(|| format!("inputs.properties.{name} must be a string"))?;
        // The helper reads the properties with `Files.readAllLines`, which ends a line at `\n` or `\r`.
        if name.is_empty() || name.contains(['=', '\n', '\r']) || value.contains(['\n', '\r']) {
            return Err(anyhow!("inputs.properties must map property names to single-line values"));
        }
        properties.insert(name.clone(), value.to_owned());
    }
    Ok(())
}

/// `error` reported as failing for `summary`, its own text the first error's message, at `path` when it names one. An
/// error that already reports a failure is kept, so the more precise summary wins
/// (.decisions/0034-failure-summaries-are-the-sdks-words.md).
fn failing(summary: &str, path: Option<&str>, error: anyhow::Error) -> anyhow::Error {
    // A failure added as context is found by the error, not by its chain.
    if error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    let mut first = Diagnostic::new(format!("{error:#}"));
    if let Some(path) = path {
        first = first.at(path, None);
    }
    fail(summary, Some(first))
}
