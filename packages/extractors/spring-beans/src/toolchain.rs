//! The project's own toolchain: its Gradle or Maven build, which reports the application's runtime classpath, and its
//! JDK, which compiles and runs the helper.

use crate::constants::{QUIET_JAVAC, QUIET_JAVAC_PLACEHOLDER};
use crate::failure::failing;
use anyhow::{Context as _, Result};
use projections_extractor_sdk::Context;
use std::collections::BTreeMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Component, Path, PathBuf};

/// Reports the selected project's runtime classpath and class directories, moves
/// every project's build output into the extraction's scratch directory, and
/// quiets every Java compilation's warnings and notes: it drops the lint the
/// build enables (`-Xlint…` arguments and `options.deprecation`), which javac
/// reports whatever `-nowarn` says, and adds [`QUIET_JAVAC`], listed where
/// [`QUIET_JAVAC_PLACEHOLDER`] is.
const GRADLE_INIT: &str = r#"// Projections spring-di: reports the runtime classpath of the selected project.
def options = gradle.startParameter.projectProperties
def output = new File(options['projections.output'])
def buildRoot = new File(options['projections.buildRoot'])
def selected = new File(options['projections.project']).canonicalFile
gradle.allprojects { project ->
    // A build directory of its own per project: '_' doubled and ':' as '_-', so no two project paths share one.
    project.layout.buildDirectory.set(new File(buildRoot, project.path == ':' ? '_root' : project.path.substring(1).replace('_', '__').replace(':', '_-')))
    // Every Java compilation is quiet: as it starts, after the build's own configuration, without the lint it enables.
    project.tasks.withType(JavaCompile).configureEach { task ->
        task.doFirst {
            task.options.deprecation = false
            task.options.compilerArgs = task.options.compilerArgs.findAll { !it.toString().startsWith('-Xlint') } + PROJECTIONS_QUIET_JAVAC
        }
    }
    if (project.projectDir.canonicalFile == selected) {
        project.plugins.withId('java') {
            project.tasks.register('projectionsClasspath') { task ->
                def main = project.extensions.getByName('sourceSets').getByName('main')
                def runtime = main.runtimeClasspath
                def classes = main.output.classesDirs
                task.dependsOn(runtime)
                task.doLast {
                    output.text = runtime.files.collect { it.absolutePath }.join(File.pathSeparator) + '\n' +
                        classes.files.collect { it.absolutePath }.join(File.pathSeparator) + '\n'
                }
            }
        }
    }
}
"#;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Build {
    /// Gradle: `gradlew`, else `gradle`.
    Gradle,
    /// Maven: `mvnw`, else `mvn`.
    Maven,
}

/// The build of the project in `project`: Gradle when it has a Gradle build or settings file, else Maven when it has
/// a `pom.xml`.
pub fn detect(project: &Path) -> Option<Build> {
    let has = |name: &str| project.join(name).is_file();
    if ["build.gradle", "build.gradle.kts", "settings.gradle", "settings.gradle.kts"]
        .iter()
        .any(|name| has(name))
    {
        Some(Build::Gradle)
    } else if has("pom.xml") {
        Some(Build::Maven)
    } else {
        None
    }
}

/// The project's build wrapper (`gradlew`, `mvnw`) in the project or a parent
/// directory up to the repository's root, `root`, and never above it, or the
/// tool on PATH. Both paths are compared made absolute and normalized, so a
/// root spelled `/repo/.` or `/repo/sub/..` still bounds the search; a project
/// outside the root finds no wrapper. On Windows the wrapper is Gradle's
/// `gradlew.bat` or Maven's `mvnw.cmd`.
pub fn launcher(root: &Path, project: &Path, wrapper: &str, tool: &str) -> String {
    let wrapper = if cfg!(windows) {
        format!("{wrapper}.{}", if wrapper == "gradlew" { "bat" } else { "cmd" })
    } else {
        wrapper.to_owned()
    };
    let (root, project) = (normalized(root), normalized(project));
    let mut directory = Some(project.as_path());
    while let Some(current) = directory.filter(|current| current.starts_with(&root)) {
        let candidate = current.join(&wrapper);
        if candidate.is_file() {
            return candidate.to_string_lossy().into_owned();
        }
        directory = current.parent();
    }
    tool.to_owned()
}

/// `path` made absolute, its `.` and `..` resolved by name alone, as Java's
/// `toAbsolutePath().normalize()` does: `Path::starts_with` resolves neither.
fn normalized(path: &Path) -> PathBuf {
    let absolute = std::path::absolute(path).unwrap_or_else(|_| path.to_path_buf());
    let mut normal = PathBuf::new();
    for component in absolute.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                normal.pop();
            }
            other => normal.push(other),
        }
    }
    normal
}

/// A JDK tool: under `JAVA_HOME/bin`, with the platform's executable suffix, or
/// else the bare name, which the process resolves on `PATH`.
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

/// One quoted argument per line of a `javac` or `java` argument file.
pub fn argument_file(arguments: &[String]) -> String {
    arguments
        .iter()
        .map(|argument| format!("\"{}\"\n", argument.replace('\\', "\\\\").replace('"', "\\\"")))
        .collect()
}

/// Whether `error` is a failure to start a tool: it isn't there, or can't be run.
pub(crate) fn missing(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|e| matches!(e.kind(), ErrorKind::NotFound | ErrorKind::PermissionDenied))
    })
}

/// Replaces a failure to start a tool with the explicit toolchain requirement.
pub(crate) fn unavailable(error: anyhow::Error, executable: &str, requirement: &str) -> anyhow::Error {
    if missing(&error) {
        error.context(format!("{requirement}; `{executable}` could not be run"))
    } else {
        error
    }
}

/// The summary of a build that ran and failed.
const BUILD_FAILED: &str = "The project's build failed: make it build where extraction runs, with the JDK and anything else it needs";

/// [`GRADLE_INIT`] with [`QUIET_JAVAC`] as the Groovy list it adds to each compilation's arguments.
fn gradle_init() -> String {
    let quoted: Vec<String> = QUIET_JAVAC.iter().map(|option| format!("'{option}'")).collect();
    GRADLE_INIT.replace(QUIET_JAVAC_PLACEHOLDER, &format!("[{}]", quoted.join(", ")))
}

fn split(line: Option<&str>) -> Vec<PathBuf> {
    std::env::split_paths(line.unwrap_or_default().trim())
        .filter(|path| !path.as_os_str().is_empty())
        .collect()
}

/// Builds the selected Gradle project's main classes and reads its runtime classpath.
pub(crate) fn gradle(
    root: &Path,
    project: &Path,
    cx: &Context,
    scratch: &Path,
    env: &BTreeMap<String, String>,
) -> Result<(Vec<PathBuf>, Vec<PathBuf>)> {
    let executable = launcher(root, project, "gradlew", "gradle");
    let init = scratch.join("projections.init.gradle");
    fs::write(&init, gradle_init())?;
    let report = scratch.join("classpath.txt");
    let argv = vec![
        "--no-daemon".to_owned(),
        "--quiet".into(),
        "--console=plain".into(),
        "--no-configuration-cache".into(),
        "--init-script".into(),
        init.to_string_lossy().into_owned(),
        "--project-cache-dir".into(),
        scratch.join("gradle").to_string_lossy().into_owned(),
        format!("-Pprojections.output={}", report.display()),
        format!("-Pprojections.buildRoot={}", scratch.join("build").display()),
        format!("-Pprojections.project={}", project.display()),
        "projectionsClasspath".into(),
    ];
    cx.tool(&executable)
        .args(argv)
        .dir(project)
        .envs(env.clone())
        .run()
        .map_err(|error| {
            unavailable(
                error,
                &executable,
                "spring-di runs the project's Gradle build: commit the Gradle wrapper (gradlew) or put gradle on PATH",
            )
        })
        .map_err(|error| {
            let wrapped = missing(&error);
            // The task exists only in a project that applies the java plugin; any other failure is the build's own.
            if format!("{error:#}").contains("'projectionsClasspath' not found") {
                failing(
                    "inputs.project isn't a Java project: set it to the Spring Boot application's project, which applies the java plugin",
                    None,
                    error.context("The project's Gradle build failed. inputs.project must be the Spring Boot application's project, which applies the java plugin"),
                )
            } else if wrapped {
                failing(
                    "Gradle can't be run: commit the Gradle wrapper (gradlew), or put gradle on PATH where extraction runs",
                    None,
                    error.context("The project's Gradle build failed"),
                )
            } else {
                failing(BUILD_FAILED, None, error.context("The project's Gradle build failed"))
            }
        })?;
    let text = fs::read_to_string(&report).context("Gradle did not report the runtime classpath")?;
    let mut lines = text.lines();
    Ok((split(lines.next()), split(lines.next())))
}

/// Compiles the Maven project and reads its runtime classpath.
pub(crate) fn maven(
    root: &Path,
    project: &Path,
    cx: &Context,
    scratch: &Path,
    env: &BTreeMap<String, String>,
) -> Result<(Vec<PathBuf>, Vec<PathBuf>)> {
    let executable = launcher(root, project, "mvnw", "mvn");
    let report = scratch.join("classpath.txt");
    let argv = vec![
        "--batch-mode".to_owned(),
        "--quiet".into(),
        "-f".into(),
        project.join("pom.xml").to_string_lossy().into_owned(),
        "-Dmaven.test.skip=true".into(),
        format!("-Dmdep.outputFile={}", report.display()),
        "-DincludeScope=runtime".into(),
        "process-classes".into(),
        "dependency:build-classpath".into(),
    ];
    cx.tool(&executable)
        .args(argv)
        .dir(project)
        .envs(env.clone())
        .run()
        .map_err(|error| {
            unavailable(
                error,
                &executable,
                "spring-di runs the project's Maven build: commit the Maven wrapper (mvnw) or put mvn on PATH",
            )
        })
        .map_err(|error| {
            let summary = if missing(&error) {
                "Maven can't be run: commit the Maven wrapper (mvnw), or put mvn on PATH where extraction runs"
            } else {
                BUILD_FAILED
            };
            failing(summary, None, error.context("The project's Maven build failed"))
        })?;
    let text = fs::read_to_string(&report).context("Maven did not report the runtime classpath")?;
    // The project's own classes come first, as Spring Boot's launcher orders them.
    let classes = project.join("target").join("classes");
    let mut classpath = vec![classes.clone()];
    classpath.extend(split(Some(&text)));
    Ok((classpath, vec![classes]))
}
