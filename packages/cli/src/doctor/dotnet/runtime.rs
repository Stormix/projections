//! The runtime of a .NET project's target framework, when its build runs the application it builds (to generate an
//! OpenAPI document): an SDK of a later .NET builds it, but doesn't include that runtime, so the build fails with "You
//! must install or update .NET to run this application".

use super::msbuild::Msbuild;
use super::{BUILTINS, Version, built, executable, host_list};
use projections_extractor_catalog::candidacy::python_interpreter as interpreter;
use serde_json::Value;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};

/// The package whose build step runs the application it builds, on its target framework's runtime, to write its
/// OpenAPI document, unless `OpenApiGenerateDocuments` is false.
const OPENAPI_AT_BUILD: &str = "Microsoft.Extensions.ApiDescription.Server";

/// What `aspire-app-model`, whose program only reads files, needs installed: the .NET [`PROGRAM_RUNTIME`] runtime, on
/// the `dotnet` its bridge runs, the first on PATH outside the checkout `root` and the project at `project`. `None` when
/// that one has it.
fn reading_need(root: &Path, project: &Path) -> Option<String> {
    reading_need_on(root, project, std::env::var("PATH").ok().as_deref())
}

/// [`reading_need`], with the search path `path`.
fn reading_need_on(root: &Path, project: &Path, path: Option<&str>) -> Option<String> {
    let repositories: Vec<PathBuf> = [root, project]
        .iter()
        .filter_map(|directory| directory.canonicalize().ok())
        .collect();
    match interpreter::resolve("dotnet", path, &repositories) {
        Ok(dotnet) => reading_runtime_missing(&dotnet, root),
        Err(error) => Some(format!(
            "{READING} runs on the .NET {PROGRAM_RUNTIME} runtime on PATH, outside the repository, but {error:#}: install the .NET {PROGRAM_RUNTIME} runtime (https://dotnet.microsoft.com/download/dotnet/{PROGRAM_RUNTIME}.0)"
        )),
    }
}

/// Whether the runtime check, rather than the check of the programs a built-in runs, finds `extractor`'s `dotnet`: as its
/// bridge finds it, outside the checkout ([`reading_need`]).
pub(crate) fn checks_its_own_dotnet(extractor: &str) -> bool {
    extractor == READING
}

/// Whether `definition` is `aspire-app-model`'s on a checkout whose `files` hold no C# file: then it is absent without
/// starting .NET, as its bridge returns it, so it needs neither `dotnet` nor its runtime.
pub(crate) fn reads_no_csharp(definition: &Value, files: &[String]) -> bool {
    definition["extractor"].as_str() == Some(READING) && !files.iter().any(|file| file.ends_with(".cs"))
}

/// What `dotnet` lacks to run `aspire-app-model`'s program, as [`reading_need`] says it, asked away from the checkout at
/// `root` as every probe without trust is ([`runtimes`]).
fn reading_runtime_missing(dotnet: &Path, root: &Path) -> Option<String> {
    let missing = program_runtime_missing(&runtimes(dotnet, root)?)?;
    Some(format!(
        "{READING} runs on the .NET {PROGRAM_RUNTIME} runtime, but {} has {missing}: install the .NET {PROGRAM_RUNTIME} runtime (https://dotnet.microsoft.com/download/dotnet/{PROGRAM_RUNTIME}.0)",
        dotnet.display()
    ))
}

/// Projects followed at most from a built project through its project references, transitively.
const MAX_PROJECTS: usize = 64;

/// The .NET built-ins whose extraction a prebuilt C# program draws, and the .NET major version it runs on, or any later
/// one. Interim, while the CLI bundles them (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
const PROGRAMS: [&str; 3] = ["dotnet-di", "dotnet-public-api", "efcore-schema"];
const PROGRAM_RUNTIME: u64 = 10;

/// The .NET built-in whose program only reads files: it runs, without trust, on the machine's `dotnet`.
const READING: &str = "aspire-app-model";

/// Whether the checkout at `project` may have what `inputs` name for a program to read: its project, when it names one.
/// An assembly read alone is often a prepare step's output (`execution.buildOutputs`), which a clean checkout doesn't
/// have yet, so it's taken to be there: the runtime check errs toward telling.
fn subject_present(project: &Path, inputs: &Value) -> bool {
    inputs["project"].as_str().is_none_or(|path| project.join(path).exists())
}

/// What `installed` has instead of a .NET runtime the C# programs run on (`PROGRAM_RUNTIME` or later), when it lacks one.
fn program_runtime_missing(installed: &[(String, String)]) -> Option<String> {
    const FRAMEWORK: &str = "Microsoft.NETCore.App";
    let has: Vec<&str> = installed
        .iter()
        .filter(|(name, _)| name == FRAMEWORK)
        .map(|(_, version)| version.as_str())
        .collect();
    if has
        .iter()
        .any(|version| Version::parse(version).is_some_and(|version| version.major >= PROGRAM_RUNTIME))
    {
        return None;
    }
    Some(if has.is_empty() {
        format!("no {FRAMEWORK} runtime")
    } else {
        format!("only {FRAMEWORK} {}", has.join(", "))
    })
}

/// What the .NET built-in `definition` of the project at `project`, in the checkout at `root`, needs installed to
/// build a project whose build runs the application it builds (generating an OpenAPI document), or one that
/// references such a project, which its build builds too (an Aspire AppHost referencing its web project): the target
/// framework's runtime, which an SDK of a later .NET doesn't provide. `None` when every runtime is there, when the
/// build runs nothing (or may not: a property it depends on is set to turn it off anywhere), when the definition only
/// restores or reads a snapshot or assembly, or when telling would mean running the checkout's own `dotnet` (or there
/// is none, which [`super::need`] reports).
pub(crate) fn runtime_need(root: &Path, project: &Path, definition: &Value) -> Option<String> {
    let id = definition["extractor"].as_str()?;
    if id == READING {
        return reading_need(root, project);
    }
    if !BUILTINS.contains(&id) || id == "nuget-dependencies" || !crate::extractors::requires_trust(definition) {
        return None;
    }
    let inputs = &definition["inputs"];
    let dotnet = executable(root, inputs)?.ok()?;
    let mut installed: Option<Option<Vec<(String, String)>>> = None;
    // A definition whose project the checkout lacks is empty without running the program, as the bridge returns it.
    if PROGRAMS.contains(&id) && subject_present(project, inputs) {
        let listed = installed.get_or_insert_with(|| runtimes(&dotnet, root)).as_deref();
        if let Some(missing) = listed.and_then(program_runtime_missing) {
            return Some(format!(
                "{id} runs on the .NET {PROGRAM_RUNTIME} runtime, but {} has {missing}: install the .NET {PROGRAM_RUNTIME} runtime alongside your app's SDK (https://dotnet.microsoft.com/download/dotnet/{PROGRAM_RUNTIME}.0)",
                dotnet.display()
            ));
        }
    }
    let checkout = root.canonicalize().ok()?;
    let base = project.canonicalize().ok()?;
    built(id, inputs)?.into_iter().find_map(|file| {
        let start = project.join(&file).canonicalize().ok()?;
        // The project built, then each project it references, nearest first: its build builds them too, for the target
        // frameworks of the referencing project's build they are nearest to.
        let mut queue = VecDeque::from([(start.clone(), None::<String>, None::<Vec<(u64, u64)>>)]);
        // Each project reached, with the frameworks it has been read for: another path that builds it for another
        // framework reads it again for that one.
        let mut seen: Vec<(PathBuf, Vec<(u64, u64)>)> = vec![(start, Vec::new())];
        while let Some((path, via, referencing)) = queue.pop_front() {
            let Some(msbuild) = Msbuild::read(root, &path) else { continue };
            let frameworks = msbuild.target_frameworks();
            let built: Vec<(String, u64, u64)> = match &referencing {
                // `inputs.framework` builds only that one of the built project's several.
                None => frameworks
                    .into_iter()
                    .filter(|(written, ..)| inputs["framework"].as_str().is_none_or(|selected| selected.eq_ignore_ascii_case(written)))
                    .collect(),
                Some(versions) => nearest(frameworks, versions),
            };
            let versions: Vec<(u64, u64)> = built.iter().map(|(_, major, minor)| (*major, *minor)).collect();
            let directory = path.parent()?.to_owned();
            for reference in msbuild.project_references() {
                let Ok(canonical) = directory.join(&reference).canonicalize() else { continue };
                if !canonical.starts_with(&checkout) {
                    continue;
                }
                let distinct = seen.len();
                let new: Vec<(u64, u64)> = match seen.iter_mut().find(|(project, _)| *project == canonical) {
                    Some((_, read)) => {
                        let new: Vec<(u64, u64)> = versions.iter().filter(|version| !read.contains(version)).copied().collect();
                        // Read for every framework once already (or for unknown ones): nothing more to read.
                        if new.is_empty() || read.is_empty() {
                            continue;
                        }
                        read.extend(&new);
                        new
                    }
                    None if distinct < MAX_PROJECTS => {
                        seen.push((canonical.clone(), versions.clone()));
                        versions.clone()
                    }
                    None => continue,
                };
                let shown = canonical.strip_prefix(&base).unwrap_or(&canonical).to_string_lossy().replace('\\', "/");
                queue.push_back((canonical, Some(shown), Some(new)));
            }
            let off = msbuild.assignments("OpenApiGenerateDocuments").iter().any(|value| value.eq_ignore_ascii_case("false"));
            if off || !msbuild.references(OPENAPI_AT_BUILD) {
                continue;
            }
            let installed = installed.get_or_insert_with(|| runtimes(&dotnet, root)).as_deref()?;
            if let Some(missing) = missing(&msbuild, installed, built) {
                let subject = match &via {
                    None => format!("{file} targets {}", missing.written),
                    Some(referenced) => format!(
                        "{file} references {referenced}, which its build builds; {referenced} targets {}",
                        missing.written
                    ),
                };
                let Missing { framework, major, minor, has, .. } = missing;
                // The ASP.NET Core runtime download includes Microsoft.AspNetCore.App; the .NET runtime's doesn't.
                let runtime = if framework == "Microsoft.AspNetCore.App" {
                    "ASP.NET Core runtime"
                } else {
                    "runtime"
                };
                let fails = "so .NET extraction fails with \"You must install or update .NET to run this application\"";
                return Some(format!(
                    "{subject}, and its build runs the application ({OPENAPI_AT_BUILD}, to generate its OpenAPI document) on the {framework} {major}.{minor} runtime, but {} has {has}, {fails}: install the .NET {major}.{minor} {runtime} or SDK (https://dotnet.microsoft.com/download/dotnet/{major}.{minor})",
                    dotnet.display()
                ));
            }
        }
        None
    })
}

/// The target frameworks of a referenced project that a build for each of the referencing project's `versions` builds:
/// the latest not later than it, as a project reference picks the nearest compatible framework. All of them when the
/// referencing project's aren't known, or none is compatible.
fn nearest(frameworks: Vec<(String, u64, u64)>, versions: &[(u64, u64)]) -> Vec<(String, u64, u64)> {
    let mut built: Vec<(String, u64, u64)> = Vec::new();
    for version in versions {
        let found = frameworks
            .iter()
            .filter(|(_, major, minor)| (*major, *minor) <= *version)
            .max_by_key(|(_, major, minor)| (*major, *minor));
        if let Some(found) = found
            && !built.contains(found)
        {
            built.push(found.clone());
        }
    }
    if built.is_empty() { frameworks } else { built }
}

/// A shared framework a project's target framework runs on that isn't installed.
struct Missing {
    /// The target framework, as written (`net10.0`).
    written: String,
    framework: &'static str,
    major: u64,
    minor: u64,
    /// What is installed of it instead.
    has: String,
}

/// The first shared framework one of the `built` target frameworks of the project runs on that isn't among
/// `installed`, as `dotnet --list-runtimes` lists them.
fn missing(msbuild: &Msbuild, installed: &[(String, String)], built: Vec<(String, u64, u64)>) -> Option<Missing> {
    let mut frameworks = vec!["Microsoft.NETCore.App"];
    if msbuild.web() {
        frameworks.push("Microsoft.AspNetCore.App");
    }
    let major_roll = msbuild
        .assignments("RollForward")
        .iter()
        .any(|policy| policy.eq_ignore_ascii_case("Major") || policy.eq_ignore_ascii_case("LatestMajor"));
    built.into_iter().find_map(|(written, major, minor)| {
        let accepts = |version: &Version| (version.major == major && version.minor >= minor) || (major_roll && version.major > major);
        let framework = *frameworks.iter().find(|framework| {
            !installed
                .iter()
                .any(|(name, version)| name == *framework && Version::parse(version).is_some_and(|version| accepts(&version)))
        })?;
        let has: Vec<&str> = installed
            .iter()
            .filter(|(name, _)| name == framework)
            .map(|(_, version)| version.as_str())
            .collect();
        let has = if has.is_empty() {
            format!("no {framework} runtime")
        } else {
            format!("only {framework} {}", has.join(", "))
        };
        Some(Missing {
            written,
            framework,
            major,
            minor,
            has,
        })
    })
}

/// The shared frameworks `dotnet --list-runtimes` reports, as (name, version), or `None` when it can't tell.
fn runtimes(dotnet: &Path, root: &Path) -> Option<Vec<(String, String)>> {
    let output = host_list(dotnet, "--list-runtimes", root)?;
    Some(
        output
            .lines()
            .filter_map(|line| {
                let mut words = line.split_whitespace();
                let (name, version) = (words.next()?, words.next()?);
                Version::parse(version).map(|_| (name.to_owned(), version.to_owned()))
            })
            .collect(),
    )
}

#[cfg(test)]
mod tests;
