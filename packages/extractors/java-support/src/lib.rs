//! Runs the Java built-ins' programs: each a built-in's library's default composition, its entry in
//! `packages/extractors/sdk-java/cmd/<built-in>`, prebuilt into one jar of first-party code with the Java extractor SDK
//! (`node packages/extractors/sdk-java/scripts/publish.mjs`), which the CLI embeds. A built-in's Rust crate describes
//! it and runs its program, the request on stdin and the extraction on stdout: one that runs the repository's code
//! (`spring-di`) with [`program`], with the repository's own JDK (`JAVA_HOME`, else `java` on PATH), once it has
//! required trust; one that only reads files (`jpa-schema`) with [`run_machine_program`], with the machine's Java, which
//! needs no trust. The program reports its own failures, in its library's words.

pub mod entities;
mod machine;

pub use machine::{JAVA, machine_java, machine_path, run_machine_program};

use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Failure, exported, fail, parse_json, take_warnings, tool_failure};
use serde_json::Value;
use std::path::{Path, PathBuf};

/// Where `publish.mjs` writes the Java built-ins' programs in a source checkout, from this crate.
const SOURCE_PROGRAMS: &str = "../sdk-java/cmd/publish";

/// Where an installed distribution keeps them, in its helper directory.
pub(crate) const INSTALLED_PROGRAMS: &str = "helpers/java-programs";

/// The variables a program, and the tools it runs, are given beside the definition's grants: the repository's JDK and
/// Gradle's home, as the project's own build reads them.
const FORWARDED: [&str; 2] = ["JAVA_HOME", "GRADLE_USER_HOME"];

/// The summary of a JDK that can't be run.
const JDK_MISSING: &str =
    "The repository's JDK can't be run: set JAVA_HOME, or put java and javac (17 or newer) on PATH, as the project's own build does";

/// What the JVM says when it can't load a class compiled for a newer Java than it runs.
pub(crate) const TOO_OLD: &str = "UnsupportedClassVersionError";

/// A Java built-in's program: the built-in it runs, its jar in the directory of the Java built-ins' programs, and the
/// schema of its extraction.
pub struct Program {
    /// The built-in's ID, which its failures name.
    pub id: &'static str,
    /// The program's jar (`projections-<built-in>.jar`).
    pub jar: &'static str,
    /// The schema every extraction it writes has.
    pub schema: &'static str,
}

/// The extraction `program` draws of the revision the definition `cx` runs examines, its warnings reported as `cx`'s;
/// the program reports its own failures, in its library's words. Its trust is the caller's to check first: a program
/// runs the repository's own code. Interim, until the Java extractors publish to Maven Central
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
pub fn program(cx: &Context, program: &Program) -> Result<Value> {
    let jar = jar(cx, program)?;
    let mut names = cx.granted()?;
    names.extend(FORWARDED.map(str::to_owned));
    let environment = cx.environment(&names);
    let java = jdk_tool(
        environment.get("JAVA_HOME").map(String::as_str),
        "java",
        std::env::consts::EXE_SUFFIX,
    );
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    let mut request = cx.request().clone();
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let request = serde_json::to_string(&request)?;
    // The helper's scratch directory is in the temporary directory extraction runs with, which the JVM doesn't read
    // from TMPDIR itself.
    let temporary = format!("-Djava.io.tmpdir={}", std::env::temp_dir().display());
    let output = cx
        .tool(&java)
        .arg(temporary)
        .arg("-jar")
        .arg(jar.to_string_lossy())
        .stdin(request)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| failure(program.id, &java, error))?;
    let mut value = parse_json(&output.stdout).with_context(|| format!("The {} program did not write an extraction", program.id))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    exported(value, program.schema)
}

/// A JDK tool: under `JAVA_HOME/bin`, with the platform's executable suffix, or else the bare name, which the tool's
/// PATH resolves.
pub fn jdk_tool(java_home: Option<&str>, tool: &str, suffix: &str) -> String {
    match java_home {
        Some(home) => Path::new(home)
            .join("bin")
            .join(format!("{tool}{suffix}"))
            .to_string_lossy()
            .into_owned(),
        None => tool.to_owned(),
    }
}

/// Why the program failed, when it didn't report the failure itself (the SDK reads the report it writes): a `java`
/// that can't be run, or is older than the program needs, as the requirement it is; else the failure as `java` gave
/// it, never what the program wrote, which is in the run's log.
fn failure(id: &str, java: &str, error: anyhow::Error) -> anyhow::Error {
    // The program's own report, read from its stdout, is the failure as the library says it.
    if error.downcast_ref::<Failed>().is_some() {
        return error;
    }
    if missing(&error) {
        let error = tool_failure(java, error).context(format!(
            "{id} requires the repository's JDK (17 or newer, with javac): set JAVA_HOME or put java and javac on PATH, as the project's own build does; `{java}` could not be run"
        ));
        return failing(JDK_MISSING, error);
    }
    let stderr = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<Failure>())
        .map(|failure| String::from_utf8_lossy(&failure.stderr).into_owned())
        .unwrap_or_default();
    if stderr.contains(TOO_OLD) {
        return fail(
            format!(
                "The repository's JDK is older than Java 17, which {id} runs on: set JAVA_HOME to a JDK 17 or newer, as the project's own build does"
            ),
            Some(Diagnostic::new(format!(
                "`{java}` is older than Java 17, which {id}'s program needs: set JAVA_HOME to a JDK 17 or newer, or put one first on PATH"
            ))),
        );
    }
    failing(
        &format!("The {id} program failed: the run's log says why"),
        tool_failure(java, error),
    )
}

/// Whether `error` is a failure to start a tool: it isn't there, or can't be run.
pub(crate) fn missing(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| matches!(e.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied))
    })
}

/// `program`'s jar: in `collectors/helpers/java-programs` in an installed distribution, or the published output in a
/// source checkout.
pub(crate) fn jar(cx: &Context, program: &Program) -> Result<PathBuf> {
    let installed = cx.helper_directory()?.is_some();
    let directory = cx.helper(INSTALLED_PROGRAMS, Path::new(env!("CARGO_MANIFEST_DIR")).join(SOURCE_PROGRAMS))?;
    let id = program.id;
    let program = directory.join(program.jar);
    if program.is_file() {
        return Ok(program);
    }
    Err(if installed {
        fail(
            format!("This Projections distribution was built without {id}'s prebuilt program: install a complete distribution"),
            Some(Diagnostic::new(format!(
                "This Projections distribution was built without {id}'s prebuilt program ({} is missing). Install a complete distribution, or rebuild Projections with a JDK 17 or newer available; extraction never builds it",
                program.display()
            ))),
        )
    } else {
        fail(
            format!(
                "{id}'s prebuilt program is missing from this source checkout: build it with node packages/extractors/sdk-java/scripts/publish.mjs"
            ),
            Some(Diagnostic::new(format!(
                "{id}'s prebuilt program is missing from this source checkout ({}). Build it explicitly with `node packages/extractors/sdk-java/scripts/publish.mjs` (requires a JDK 17 or newer); extraction never builds it",
                program.display()
            ))),
        )
    })
}

/// `error` reported as failing for `summary`, its own text the first error's message: an error that already reports a
/// failure is kept, so the more precise summary wins (.decisions/0034-failure-summaries-are-the-sdks-words.md).
fn failing(summary: &str, error: anyhow::Error) -> anyhow::Error {
    if error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    fail(summary, Some(Diagnostic::new(format!("{error:#}"))))
}
