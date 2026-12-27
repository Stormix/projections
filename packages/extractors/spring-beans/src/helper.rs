//! The helper: first-party Java source, shipped with Projections and compiled at extraction time with the repository's
//! own JDK against the application's own runtime classpath, which the project's Gradle or Maven build reports. It runs
//! the application's main method and writes the bean model ([`Model`]) its bean factory composed. No Spring (or any
//! other library) is bundled.

use crate::constants::{QUIET_JAVAC, RELEASE, WITHOUT_SERVICES};
use crate::failure::{self, failing};
use crate::model::Model;
use crate::options::Application;
use crate::toolchain::{Build, argument_file, gradle, jdk_tool, maven, missing, unavailable};
use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, Diagnostic, Scratch, fail, parse_json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

/// The helper's sources, relative to the helper directory.
pub(crate) const SOURCES: [&str; 18] = [
    "projections/spring/Extractor.java",
    "projections/spring/Constants.java",
    "projections/spring/MissingService.java",
    "projections/spring/MissingSchema.java",
    "projections/spring/DataSourceUrls.java",
    "projections/spring/MainClass.java",
    "projections/spring/Composition.java",
    "projections/spring/BootReports.java",
    "projections/spring/ClasspathNames.java",
    "projections/spring/Registration.java",
    "projections/spring/DefinitionFacts.java",
    "projections/spring/Annotations.java",
    "projections/spring/Injections.java",
    "projections/spring/InjectionPoints.java",
    "projections/spring/DependencyPoints.java",
    "projections/spring/BeanTypes.java",
    "projections/spring/RecordingBeanFactory.java",
    "projections/spring/Json.java",
];

/// The summary of a JDK that can't be run.
const JDK_MISSING: &str =
    "The repository's JDK can't be run: set JAVA_HOME, or put java and javac (17 or newer) on PATH, as the project's own build does";

const JDK: &str = "spring-di requires the repository's JDK (17 or newer, with javac): set JAVA_HOME or put java and javac on PATH, as the project's own build does";

/// The bean model of `application` ([`Application::read`]): its build reports its runtime classpath, and the helper,
/// compiled against it, runs its main method under the user's JDK. Running it is running repository code, so `cx`
/// must be trusted; the application is checked ([`Application::check`]) before anything runs.
pub fn analyze(cx: &Context, application: &Application) -> Result<Model> {
    cx.require_trust()?;
    application.check()?;
    // The wrapper search reaches the repository's root, above the definition's project.
    let (root, project) = (cx.repository_root().unwrap_or_else(|| cx.root()), application.project.as_path());
    let forwarded = cx.environment(&["JAVA_HOME".into(), "GRADLE_USER_HOME".into()]);
    let env: BTreeMap<String, String> = forwarded
        .iter()
        .filter(|(name, _)| *name == "JAVA_HOME" || *name == "GRADLE_USER_HOME")
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    let jdk = |tool: &str| jdk_tool(env.get("JAVA_HOME").map(String::as_str), tool, std::env::consts::EXE_SUFFIX);
    let (java, javac) = (jdk("java"), jdk("javac"));

    let helper = cx.helper("helpers/spring", Path::new(env!("CARGO_MANIFEST_DIR")).join("helper"))?;
    for source in SOURCES {
        if !helper.join(source).is_file() {
            return Err(fail(
                "This Projections distribution is missing the Spring helper's sources: install a complete distribution",
                Some(Diagnostic::new(format!(
                    "This Projections distribution is missing the Spring helper source {}",
                    helper.join(source).display()
                ))),
            ));
        }
    }
    let scratch = Scratch::temporary("spring")?;
    let (classpath, classes) = match application.build {
        Build::Gradle => gradle(root, project, cx, &scratch.0, &env)?,
        Build::Maven => maven(root, project, cx, &scratch.0, &env)?,
    };
    if classpath.is_empty() {
        return Err(fail(
            "The build reported an empty runtime classpath: set inputs.project to the Spring Boot application's project",
            Some(Diagnostic::new("The build reported an empty runtime classpath")),
        ));
    }
    let joined = |paths: &[PathBuf]| -> Result<String> {
        Ok(std::env::join_paths(paths)
            .context("A classpath entry contains the path separator")?
            .to_string_lossy()
            .into_owned())
    };

    // The first-party helper is compiled against the application's own Spring.
    let output = scratch.0.join("helper");
    fs::create_dir(&output)?;
    let mut arguments = vec![
        "-d".to_owned(),
        output.to_string_lossy().into_owned(),
        "--release".into(),
        RELEASE.into(),
        "-proc:none".into(),
        "-encoding".into(),
        "UTF-8".into(),
        "-cp".into(),
        joined(&classpath)?,
    ];
    arguments.extend(QUIET_JAVAC.map(str::to_owned));
    arguments.extend(SOURCES.iter().map(|source| helper.join(source).to_string_lossy().into_owned()));
    let compile = scratch.0.join("javac.args");
    fs::write(&compile, argument_file(&arguments))?;
    cx.tool(&javac)
        .arg(format!("@{}", compile.display()))
        .dir(project)
        .envs(env.clone())
        .run()
        .map_err(|error| {
            let missing = missing(&error);
            let error = unavailable(error, &javac, JDK);
            if format!("{error:#}").contains("SpringApplicationHook") {
                failing(
                    "spring-di requires Spring Boot 3.0 or newer, which the application's runtime classpath doesn't have: upgrade the application to Spring Boot 3",
                    None,
                    error.context("spring-di requires Spring Boot 3.0 or newer on the application's runtime classpath"),
                )
            } else {
                failing(
                    if missing { JDK_MISSING } else { "The Spring helper doesn't compile against the application's runtime classpath: use a JDK 17 or newer, as the project's own build does" },
                    None,
                    error.context("Cannot compile the Spring helper against the application's runtime classpath"),
                )
            }
        })?;

    let mut runtime = vec![output];
    runtime.extend(classpath);
    let mut arguments = vec![
        "-Dfile.encoding=UTF-8".to_owned(),
        "-Djava.awt.headless=true".into(),
        "-cp".into(),
        joined(&runtime)?,
        "projections.spring.Extractor".into(),
    ];
    for directory in classes {
        arguments.extend(["--classes".into(), directory.to_string_lossy().into_owned()]);
    }
    if let Some(main_class) = &application.main_class {
        arguments.extend(["--main-class".into(), main_class.clone()]);
    }
    let lines =
        |pairs: &mut dyn Iterator<Item = (&str, &str)>| -> String { pairs.map(|(name, value)| format!("{name}={value}\n")).collect() };
    let file = scratch.0.join("properties.txt");
    fs::write(
        &file,
        lines(&mut application.properties.iter().map(|(name, value)| (name.as_str(), value.as_str()))),
    )?;
    arguments.extend(["--properties".into(), file.to_string_lossy().into_owned()]);
    // The defaults, so the helper's diagnoses say which ones the definition overrode.
    let defaults = scratch.0.join("without-services.txt");
    fs::write(&defaults, lines(&mut WITHOUT_SERVICES.iter().copied()))?;
    arguments.extend(["--without-services".into(), defaults.to_string_lossy().into_owned()]);
    let launch = scratch.0.join("java.args");
    fs::write(&launch, argument_file(&arguments))?;
    let state = cx
        .tool(&java)
        .arg(format!("@{}", launch.display()))
        .dir(project)
        .envs(env)
        .purpose("Starting the application's Spring context")
        .run()
        .map(|output| output.stdout)
        .map_err(|error| {
            let missing = missing(&error);
            let error = failure::diagnosed(unavailable(error, &java, JDK));
            let summary = if missing {
                JDK_MISSING
            } else {
                "The Spring helper failed before it could diagnose the application: the run's log says how"
            };
            failing(summary, None, error)
        })?;
    let model = parse_json(&state).context("The Spring helper did not produce valid JSON")?;
    serde_json::from_value(model).context("The Spring helper's bean model doesn't match this library's")
}
