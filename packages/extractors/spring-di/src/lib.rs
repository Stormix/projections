//! Spring Boot beans and the dependencies the application's own bean factory
//! resolves, read from the application context its main method builds.
//!
//! The built-in is composable (see docs/design/built-ins-from-public-parts.md):
//! everything it extracts is the public `projections-extractor-spring-beans`
//! library, and its extraction is that library's default composition,
//! `extract(cx, defaults)`, as a custom extractor that composes its own
//! conventions on top runs it. This crate only describes it.

use anyhow::Result;
use projections_extractor_sdk::{Context, Descriptor, Trust};
use projections_extractor_spring_beans::{SCHEMA, defaults, extract};
use serde_json::{Value, json};

pub use projections_extractor_spring_beans::DEFAULT_TIMEOUT_MS;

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

/// The default pipeline of the `spring-beans` library's stages.
pub fn collect(cx: &Context) -> Result<Value> {
    extract(cx, defaults)
}
