//! The definition's inputs, read once ([`options`]) into the typed [`Options`]: which project to build, with which
//! build, which beans to keep and the properties the application starts with. The only module that reads `inputs`, so
//! nothing reads them while it runs; the checks here are the ones [`Application::read`] and the stages make too, so a
//! value given by hand is checked as its input is.

use crate::constants::WITHOUT_SERVICES;
use crate::failure::failing;
use crate::toolchain::{Build, detect};
use anyhow::{Context as _, Result, anyhow};
use projections_extractor_sdk::{Context, Diagnostic, fail, input, object, path, strings, text};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// Which beans the extraction keeps (`inputs.include`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Include {
    /// Beans defined in the application's packages, plus the beans they inject.
    #[default]
    Application,
    /// Every bean, including Spring's infrastructure.
    All,
}

impl Include {
    /// Its name in `inputs.include` and in the extraction's metadata.
    pub fn name(self) -> &'static str {
        match self {
            Include::Application => "application",
            Include::All => "all",
        }
    }
}

/// The definition's inputs, as written: the select and metadata stages take which beans to keep and the properties
/// ([`crate::select`], [`crate::metadata`]); [`Application::read`] the project, build, main class and properties the
/// helper runs with. With a snapshot, the others aren't read.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Options {
    /// `inputs.snapshot`: a pre-exported extraction, read in place of running the application.
    pub snapshot: Option<String>,
    /// `inputs.project`: the application's project directory, relative to the project examined.
    pub project: String,
    /// `inputs.build`; `None` detects it from the project.
    pub build: Option<Build>,
    /// `inputs.include`: which beans the extraction keeps.
    pub include: Include,
    /// `inputs.mainClass`, or none to find the one `@SpringBootApplication` class with a main method.
    pub main_class: Option<String>,
    /// `inputs.properties`: properties the application starts with, over [`WITHOUT_SERVICES`].
    pub properties: BTreeMap<String, String>,
    /// `inputs.profiles`: the profiles it starts with, as `spring.profiles.active`.
    pub profiles: Option<Vec<String>>,
}

impl Default for Options {
    /// The options of a definition without inputs: the project at the root, its build detected.
    fn default() -> Self {
        Options {
            snapshot: None,
            project: ".".to_owned(),
            build: None,
            include: Include::Application,
            main_class: None,
            properties: BTreeMap::new(),
            profiles: None,
        }
    }
}

impl Options {
    /// Every property the application starts with: [`WITHOUT_SERVICES`], then `properties` and `profiles` (as
    /// `spring.profiles.active`) over them.
    pub fn effective_properties(&self) -> BTreeMap<String, String> {
        effective_properties(&self.properties, self.profiles.as_deref())
    }
}

/// [`WITHOUT_SERVICES`], then `properties` and `profiles` (as `spring.profiles.active`) over them.
pub fn effective_properties(properties: &BTreeMap<String, String>, profiles: Option<&[String]>) -> BTreeMap<String, String> {
    let mut effective = without_services();
    effective.extend(properties.iter().map(|(name, value)| (name.clone(), value.clone())));
    if let Some(profiles) = profiles {
        effective.insert("spring.profiles.active".into(), profiles.join(","));
    }
    effective
}

/// [`WITHOUT_SERVICES`], by name.
pub fn without_services() -> BTreeMap<String, String> {
    WITHOUT_SERVICES
        .iter()
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
        .collect()
}

/// Each of [`WITHOUT_SERVICES`] that `properties` (the effective properties) override, as `name=value`, in their order.
pub fn overridden(properties: &BTreeMap<String, String>) -> Vec<String> {
    WITHOUT_SERVICES
        .iter()
        .filter_map(|(name, default)| {
            let effective = properties.get(*name)?;
            (effective != default).then(|| format!("{name}={effective}"))
        })
        .collect()
}

/// Whether a definition with `inputs` requires `--trust`: a snapshot is read; anything else runs the application.
pub fn requires_trust(inputs: &Value) -> bool {
    inputs.get("snapshot").is_none()
}

/// That the run `cx` examines is trusted when its definition runs the application: checked before the inputs are read,
/// as the application's run checks it before it reads them.
pub(crate) fn require_trust(cx: &Context) -> Result<()> {
    if requires_trust(&cx.definition()["inputs"]) {
        cx.require_trust()?;
    }
    Ok(())
}

/// The definition's inputs, failing as the built-in does on an invalid one: `inputs.snapshot` alone when it's given,
/// else `inputs.project`, `inputs.build`, `inputs.include`, `inputs.properties`, `inputs.profiles`, then
/// `inputs.mainClass`. Whether the project is in the revision, and the build it has, are [`Application::read`]'s.
pub fn options(definition: &Value) -> Result<Options> {
    let inputs = &definition["inputs"];
    if inputs.get("snapshot").is_some() {
        return Ok(Options {
            snapshot: Some(
                input(definition, "snapshot", None)
                    .map_err(|error| failing(SNAPSHOT, None, error))?
                    .to_owned(),
            ),
            ..Options::default()
        });
    }
    let project = input(definition, "project", Some("."))
        .map_err(|error| failing(PROJECT, None, error))?
        .to_owned();
    let build = match inputs.get("build") {
        None => None,
        Some(_) => Some(
            input(definition, "build", None)
                .and_then(build)
                .map_err(|error| failing(BUILD, None, error))?,
        ),
    };
    let include = match input(definition, "include", Some("application")) {
        Ok("application") => Include::Application,
        Ok("all") => Include::All,
        Ok(_) => return Err(failing(INCLUDE, None, anyhow!("inputs.include must be application or all"))),
        Err(error) => return Err(failing(INCLUDE, None, error)),
    };
    let mut properties = BTreeMap::new();
    if let Some(value) = inputs.get("properties") {
        read_properties(value, &mut properties).map_err(invalid_properties)?;
    }
    let profiles = inputs
        .get("profiles")
        .map(|value| strings(value, "inputs.profiles"))
        .transpose()
        .map_err(invalid_profiles)?;
    let main_class = match inputs.get("mainClass") {
        None => None,
        Some(_) => Some(input(definition, "mainClass", None).map_err(invalid_main_class)?.to_owned()),
    };
    Ok(Options {
        snapshot: None,
        project,
        build,
        include,
        main_class,
        properties,
        profiles,
    })
}

/// The build `name` names, as `inputs.build` does.
fn build(name: &str) -> Result<Build> {
    match name {
        "gradle" => Ok(Build::Gradle),
        "maven" => Ok(Build::Maven),
        other => Err(anyhow!("inputs.build must be gradle or maven, not {other}")),
    }
}

/// Each of `inputs.properties` (`value`) into `properties`.
fn read_properties(value: &Value, properties: &mut BTreeMap<String, String>) -> Result<()> {
    for (name, value) in object(value, "inputs.properties")? {
        let value = value
            .as_str()
            .with_context(|| format!("inputs.properties.{name} must be a string"))?;
        check_property(name, value)?;
        properties.insert(name.clone(), value.to_owned());
    }
    Ok(())
}

/// That the property `name` set to `value` is what `inputs.properties` must map: a property name to a single-line value.
/// Neither holds a line terminator the helper's `Files.readAllLines` splits on (`\n` or `\r`), which would let a value
/// add a property of its own.
fn check_property(name: &str, value: &str) -> Result<()> {
    if name.is_empty() || name.contains(['=', '\n', '\r']) || value.contains(['\n', '\r']) {
        return Err(anyhow!("inputs.properties must map property names to single-line values"));
    }
    Ok(())
}

/// That `properties` and `profiles` are what `inputs.properties` and `inputs.profiles` must be.
pub(crate) fn check_properties(properties: &BTreeMap<String, String>, profiles: Option<&[String]>) -> Result<()> {
    for (name, value) in properties {
        check_property(name, value).map_err(invalid_properties)?;
    }
    for profile in profiles.into_iter().flatten() {
        text(&json!(profile), "inputs.profiles").map_err(invalid_profiles)?;
    }
    Ok(())
}

/// What an extraction runs: the application's project directory, its build, the main class and every property the
/// application starts with, resolved from [`Options`] for the revision a run examines.
#[derive(Clone, Debug)]
pub struct Application {
    /// The application's project directory.
    pub project: PathBuf,
    /// The project's build: the options', or detected.
    pub build: Build,
    /// The main class, or none to find the one `@SpringBootApplication` class with a main method.
    pub main_class: Option<String>,
    /// Every property the application starts with ([`Options::effective_properties`]).
    pub properties: BTreeMap<String, String>,
}

impl Application {
    /// The application `options` select in the revision `cx` examines, checked as their inputs are, or none when the
    /// revision doesn't have its project (before it was added).
    pub fn read(cx: &Context, options: &Options) -> Result<Option<Application>> {
        text(&json!(options.project), "inputs.project").map_err(|error| failing(PROJECT, None, error))?;
        if let Some(main_class) = &options.main_class {
            text(&json!(main_class), "inputs.mainClass").map_err(invalid_main_class)?;
        }
        check_properties(&options.properties, options.profiles.as_deref())?;
        if !cx.subject_exists(&options.project)? {
            return Ok(None);
        }
        let project = path(cx.root(), &options.project, false, false).map_err(|error| failing(PROJECT, None, error))?;
        if !project.is_dir() {
            return Err(fail(PROJECT, Some(Diagnostic::new("Not a directory").at(&options.project, None))));
        }
        let build = match options.build {
            Some(build) => build,
            None => detect(&project).ok_or_else(|| {
                fail(
                    "No Gradle or Maven build was found in the project directory: set inputs.project to the Spring Boot application's project, or set inputs.build",
                    Some(Diagnostic::new(
                        "The project directory has no build.gradle, build.gradle.kts, settings.gradle, settings.gradle.kts or pom.xml",
                    )),
                )
            })?,
        };
        Ok(Some(Application {
            project,
            build,
            main_class: options.main_class.clone(),
            properties: options.effective_properties(),
        }))
    }

    /// That the application is what [`Application::read`] resolves: its project a directory, its main class and
    /// properties what `inputs.mainClass` and `inputs.properties` must be.
    pub fn check(&self) -> Result<()> {
        if !self.project.is_dir() {
            return Err(fail(
                PROJECT,
                Some(Diagnostic::new("inputs.project must be the application's project directory")),
            ));
        }
        if let Some(main_class) = &self.main_class {
            text(&json!(main_class), "inputs.mainClass").map_err(invalid_main_class)?;
        }
        check_properties(&self.properties, None)
    }
}

/// The summary of an `inputs.snapshot` that isn't a file.
pub(crate) const SNAPSHOT: &str = "inputs.snapshot isn't a file: set it to the bean snapshot's path, relative to the project";

/// The summary of an `inputs.project` that isn't the application's project directory.
const PROJECT: &str = "inputs.project isn't a directory in the repository: set it to the Spring Boot application's project directory";

/// The summary of an `inputs.build` that isn't a build.
const BUILD: &str = "inputs.build isn't a build spring-di runs: set it to gradle or maven";

/// The summary of an `inputs.include` that isn't a selection of beans.
const INCLUDE: &str = "inputs.include isn't a selection of beans: set it to application or all";

/// The failure of an `inputs.properties` that isn't a map of property names to single-line values, for `error`.
fn invalid_properties(error: anyhow::Error) -> anyhow::Error {
    failing(
        "inputs.properties isn't a map of property names to single-line values: fix the entry the first error names",
        None,
        error,
    )
}

/// The failure of an `inputs.profiles` that isn't a list of profiles, for `error`.
fn invalid_profiles(error: anyhow::Error) -> anyhow::Error {
    failing(
        "inputs.profiles isn't a list of profiles: set it to the names of the Spring profiles to activate",
        None,
        error,
    )
}

/// The failure of an `inputs.mainClass` that isn't a class name, for `error`.
fn invalid_main_class(error: anyhow::Error) -> anyhow::Error {
    failing(
        "inputs.mainClass isn't a class name: set it to the application's main class, or leave it out to find it",
        None,
        error,
    )
}
