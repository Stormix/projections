//! Shared .NET helper and build orchestration for `dotnet-public-api`,
//! `dotnet-di` and `efcore-schema`.
//!
//! `helper/` is the slim `Projections.Dotnet` program that reads the requested
//! state. It ships no third-party code: it borrows Roslyn from the SDK that built
//! the project and reads dependency injection and EF Core from the application's
//! own assemblies. It is published once when Projections is built and ships
//! prebuilt (framework-dependent, .NET 8 or newer); extraction runs it with the
//! repository's own `dotnet` and never restores or builds it.

use anyhow::{Context as _, Result, anyhow, ensure};
use failure::{failing, invalid_input};
use projections_extractor_sdk::{
    Context, Diagnostic, Failure, Scratch, exported, extraction, fail, input, parse_json, path, read_json, relative_path, take_warnings,
};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

mod failure;
mod framework;
mod output;
mod toolchain;
pub use failure::reported_errors;
pub use output::{abridged, said_in_full, without_credentials};
pub use toolchain::{Dotnet, FIRST_RUN, invalid_dotnet, reported};

/// The summary of a snapshot that can't be read.
const SNAPSHOT: &str = "The snapshot can't be read: fix the file inputs.snapshot names, or export it again";

/// The summary of an `inputs.project` that isn't a project of the repository.
const PROJECT: &str = "inputs.project isn't a file in the repository: set it to the .NET project to build";

/// The summary of an `inputs.assembly` that isn't an assembly of the repository.
const ASSEMBLY: &str = "inputs.assembly isn't a path in the repository: set it to the application's assembly";

/// The prebuilt helper's entry assembly, run as `dotnet Projections.Dotnet.dll`.
const HELPER: &str = "Projections.Dotnet.dll";

/// Where `scripts/publish.mjs` writes the helper in a source checkout.
const SOURCE_PUBLISH: &str = "helper/publish";

/// MSBuild switches (17.8+, .NET SDK 8.0.100+) that make the project's real build
/// report its compiler invocation as JSON on stdout.
const DESIGN_TIME: [&str; 5] = [
    "-t:Build",
    "-p:ProvideCommandLineArgs=true",
    "-getItem:CscCommandLineArgs",
    "-getProperty:RoslynTargetsPath",
    "-getProperty:MSBuildProjectDirectory",
];

/// MSBuild switches that make an application build report its output assembly and
/// project directory, used by the host and design-time conventions.
const COMPOSITION: [&str; 3] = ["-t:Build", "-getProperty:TargetPath", "-getProperty:MSBuildProjectDirectory"];

/// Turns off NuGet's vulnerability audit for extraction builds and restores.
pub const NO_AUDIT: &str = "-p:NuGetAudit=false";

/// Lets a Windows-only project (a `net8.0-windows` target, `UseWPF` or
/// `UseWindowsForms`) build or restore on Linux and macOS, where the SDK otherwise
/// refuses it with [`WINDOWS_ONLY`]. Only such a project gets it: it also makes a
/// restore download the Windows targeting packs, which an offline cache or a
/// private feed may not have.
const WINDOWS_TARGETING: &str = "-p:EnableWindowsTargeting=true";

/// The .NET SDK error that says a project targets Windows, which this operating
/// system can't build or restore without [`WINDOWS_TARGETING`].
const WINDOWS_ONLY: &str = "NETSDK1100";

/// Whether the failed `dotnet` command in `error`'s chain refused a Windows-only
/// project ([`WINDOWS_ONLY`]).
fn windows_only(error: &anyhow::Error) -> bool {
    reported_errors(error)
        .iter()
        .any(|said| said.starts_with(&format!("{WINDOWS_ONLY}: ")))
}

/// The limitation that skips the Windows-only `project` whose build or restore
/// with [`WINDOWS_TARGETING`] failed too, naming its first error: still
/// [`WINDOWS_ONLY`] when the project overrides the property, or what else it
/// failed with, such as a Windows targeting pack its feeds don't have.
fn windows_skip(project: &str, error: &anyhow::Error) -> String {
    let first = reported_errors(error).into_iter().next();
    match first {
        // Its message says to set EnableWindowsTargeting, which was already done.
        Some(said) if said.starts_with(WINDOWS_ONLY) => format!(
            "Skipped {project} ({WINDOWS_ONLY}): it targets Windows, which this operating system can't build it for even with EnableWindowsTargeting."
        ),
        Some(said) => format!(
            "Skipped {project} ({said}): it targets Windows, and building it on this operating system with EnableWindowsTargeting failed."
        ),
        None => {
            format!("Skipped {project}: it targets Windows, and building it on this operating system with EnableWindowsTargeting failed.")
        }
    }
}

/// The largest MSBuild results file the helper reads.
const MAX_BUILD_RESULTS: u64 = 256 * 1024 * 1024;

/// Whether the selected SDK's MSBuild supports `-getResultOutputFile` (MSBuild 17.10,
/// .NET SDK 8.0.300). Older SDKs report results on stdout.
fn results_to_file(cx: &Context, cwd: &Path, dotnet: &Dotnet) -> Result<bool> {
    let output = dotnet.run(cx, cwd, vec!["msbuild".into(), "-version".into(), "-nologo".into()], None)?;
    let version = output.lines().last().unwrap_or_default().trim();
    let mut parts = version.split('.').map(|part| part.parse::<u32>());
    Ok(match (parts.next(), parts.next()) {
        (Some(Ok(major)), Some(Ok(minor))) => (major, minor) >= (17, 10),
        _ => false,
    })
}

/// What one .NET extractor produces from the shared helper.
pub struct Contract {
    pub id: &'static str,
    pub schema: &'static str,
    /// Composition extractors load a factory from an assembly instead of compiling a public API.
    pub composition: bool,
    pub validate: fn(&Value) -> Result<()>,
}

pub fn requires_trust(inputs: &Value) -> bool {
    inputs.get("snapshot").is_none()
}

/// What the helper read for an extractor whose stages draw its extraction ([`read`]).
pub enum Read {
    /// An extraction as it is: a pre-exported snapshot, or the empty one of a revision without what the inputs name.
    Extraction(Value),
    /// The facts the helper wrote, which the extractor's stages draw the extraction from.
    Facts(Value),
}

/// The variable naming what the helper reads (`Constants.ExtractorVariable` in `helper/`): the contract's built-in,
/// whatever the ID of the definition that runs it, since an extension that composes a built-in's library is a custom
/// extractor with an ID of its own.
const EXTRACTOR_VARIABLE: &str = "PROJECTIONS_DOTNET_EXTRACTOR";

pub fn collect(cx: &Context, contract: &Contract) -> Result<Value> {
    match run(cx, contract, false).map_err(reported)? {
        Read::Extraction(value) | Read::Facts(value) => Ok(value),
    }
}

/// [`collect`] for an extractor whose stages draw its extraction: the facts the helper writes, unchecked, or an
/// extraction that needs no drawing.
pub fn read(cx: &Context, contract: &Contract) -> Result<Read> {
    run(cx, contract, true).map_err(reported)
}

/// Whether the revision lacks what the inputs name for `contract`: its project, or, for a composition read from an
/// assembly alone, that assembly. Such a revision (one before it was added) describes nothing, and nothing is built or
/// run for it.
fn absent_subject(cx: &Context, contract: &Contract) -> Result<bool> {
    let d = cx.definition();
    if d["inputs"].get("project").is_some() {
        let project = input(d, "project", None).map_err(|error| invalid_input("project", error))?;
        return Ok(!cx.subject_exists(project).map_err(|error| failing(PROJECT, None, error))?);
    }
    if contract.composition && d["inputs"].get("assembly").is_some() {
        let assembly = input(d, "assembly", None).map_err(|error| invalid_input("assembly", error))?;
        return Ok(!cx.subject_exists(assembly).map_err(|error| failing(ASSEMBLY, None, error))?);
    }
    Ok(false)
}

/// What [`preflight`] checked: the build configuration and the project, when the inputs name one.
struct Checked<'a> {
    configuration: &'a str,
    project: Option<PathBuf>,
}

/// The checks before anything is built or run: trust, `inputs.dotnet` and `inputs.configuration`, then whether the
/// revision has what the inputs name (`None` when it doesn't: it describes nothing), then the rest of the inputs.
fn preflight<'a>(cx: &'a Context, contract: &Contract) -> Result<Option<Checked<'a>>> {
    let (root, d) = (cx.root(), cx.definition());
    cx.require_trust()?;
    // Validates inputs.dotnet before anything else runs.
    Dotnet::executable(cx)?;
    let configuration = input(d, "configuration", Some("Release")).map_err(|error| invalid_input("configuration", error))?;
    if absent_subject(cx, contract)? {
        return Ok(None);
    }
    let project = d["inputs"]
        .get("project")
        .map(|_| path(root, input(d, "project", None)?, false, false))
        .transpose()
        .map_err(|error| failing(PROJECT, None, error))?;
    if !contract.composition && project.is_none() {
        return Err(fail(
            format!("{} requires inputs.project: set it to the .NET project to build", contract.id),
            None,
        ));
    }
    if contract.composition {
        // With a project, the assembly defaults to the build's $(TargetPath).
        if project.is_none() || d["inputs"].get("assembly").is_some() {
            let assembly = input(d, "assembly", None).map_err(|error| invalid_input("assembly", error))?;
            let checked = if project.is_some() {
                relative_path(assembly).map(drop)
            } else {
                path(root, assembly, false, false).map(drop)
            };
            checked.map_err(|error| failing(ASSEMBLY, None, error))?;
        }
        // Without an explicit factory, the helper uses the application's own host
        // (and, for EF Core, design-time factories), as `dotnet ef` does.
        let factory = ["factoryType", "factoryMethod"].map(|name| d["inputs"].get(name).is_some());
        if factory[0] != factory[1] {
            return Err(fail(
                "inputs.factoryType and inputs.factoryMethod go together: set both, or neither to use the application's host",
                Some(Diagnostic::new(format!(
                    "{} requires inputs.factoryType and inputs.factoryMethod together, or neither to use the application's host",
                    contract.id
                ))),
            ));
        }
        if factory[0] {
            for name in ["factoryType", "factoryMethod"] {
                input(d, name, None).map_err(|error| invalid_input(name, error))?;
            }
        }
        for name in ["context", "environment"] {
            if d["inputs"].get(name).is_some() {
                input(d, name, None).map_err(|error| invalid_input(name, error))?;
            }
        }
    }
    Ok(Some(Checked { configuration, project }))
}

fn run(cx: &Context, contract: &Contract, facts: bool) -> Result<Read> {
    let (root, d) = (cx.root(), cx.definition());
    let parse = |value| -> Result<Read> {
        let value = exported(value, contract.schema)?;
        (contract.validate)(&value)?;
        Ok(Read::Extraction(value))
    };
    // A revision without the declared snapshot, project or assembly (before it was
    // added) describes nothing.
    let absent = || parse(extraction(contract.schema, vec![], vec![], None));
    if d["inputs"].get("snapshot").is_some() {
        let snapshot = input(d, "snapshot", None).map_err(|error| invalid_input("snapshot", error))?;
        if !cx.subject_exists(snapshot).map_err(|error| failing(SNAPSHOT, None, error))? {
            return absent();
        }
        return read_json(root, snapshot)
            .and_then(parse)
            .map_err(|error| failing(SNAPSHOT, Some(snapshot), error));
    }
    let Some(Checked { configuration, project }) = preflight(cx, contract)? else {
        return absent();
    };
    let helper = helper(cx)?;
    let scratch = Scratch::temporary("dotnet")?;
    let artifacts = scratch.0.join("application");
    fs::create_dir(&artifacts)?;
    let mut dotnet = Dotnet::new(cx, &scratch.0)?;
    let flags = [
        // An audit warning about a vulnerable package fails an older revision under
        // TreatWarningsAsErrors, and says nothing about its structure.
        NO_AUDIT,
        "-p:UseSharedCompilation=false",
        "-nodeReuse:false",
        "--disable-build-servers",
        "--nologo",
        "--verbosity",
        "quiet",
    ];
    if let Some(project) = project {
        // The project as the definition names it, for a failure that names no other.
        let project_name = input(d, "project", None)?.to_owned();
        dotnet.use_packages(cx, project.parent().unwrap_or(root), &scratch.0)?;
        let mut argv = vec![
            "build".into(),
            project.to_string_lossy().into_owned(),
            "--artifacts-path".into(),
            artifacts.to_string_lossy().into_owned(),
            "--configuration".into(),
            configuration.into(),
            "-p:CopyLocalLockFileAssemblies=true".into(),
        ];
        argv.extend(flags.iter().map(|s| s.to_string()));
        if d["inputs"].get("framework").is_some() {
            let framework = input(d, "framework", None).map_err(|error| invalid_input("framework", error))?;
            argv.extend(["--framework".into(), framework.into()]);
        } else if let Some(framework) = framework::single(cx, root, &dotnet, &project, &project_name, configuration, &artifacts)? {
            argv.extend(["--framework".into(), framework]);
        }
        // The successful build reports what the helper needs as JSON: for the public
        // API, its exact csc arguments and compiler location, which the helper replays
        // with that SDK's Roslyn instead of re-evaluating MSBuild.
        let reported: &[&str] = if contract.composition { &COMPOSITION } else { &DESIGN_TIME };
        argv.extend(reported.iter().map(|s| s.to_string()));
        let build = scratch.0.join("build.json");
        // The compiler arguments grow with the project; where MSBuild can write them
        // to a file, they are not bounded by the tool stdout limit.
        let to_file = !contract.composition && results_to_file(cx, root, &dotnet)?;
        if to_file {
            argv.push(format!("-getResultOutputFile:{}", build.display()));
        }
        let output = match dotnet.run_unabridged(cx, root, argv.clone(), None) {
            // A Windows-only project the SDK refuses on this operating system compiles with
            // EnableWindowsTargeting, so its public API is read; any other project builds
            // without it, since it makes a restore download the Windows targeting packs, which
            // the feeds may not have. An application's services and model need it to run, which
            // the Windows desktop runtime it needs can't here, so they keep the SDK's error.
            Err(error) if !contract.composition && windows_only(&error) => {
                argv.push(WINDOWS_TARGETING.into());
                // Its limitation is told from all the retry said.
                match dotnet.run_unabridged(cx, root, argv, None) {
                    Ok(output) => output,
                    Err(error) => {
                        let limitation = windows_skip(input(d, "project", None)?, &error);
                        return parse(extraction(
                            contract.schema,
                            vec![],
                            vec![],
                            Some(json!({"limitations": [limitation]})),
                        ));
                    }
                }
            }
            output => output.map_err(|error| failure::build(cx, &project_name, error))?,
        };
        if to_file {
            let size = fs::symlink_metadata(&build)
                .ok()
                .filter(|metadata| metadata.is_file())
                .map(|metadata| metadata.len())
                .context("MSBuild did not write the requested build results")?;
            ensure!(size <= MAX_BUILD_RESULTS, "MSBuild build results exceed {MAX_BUILD_RESULTS} bytes");
        } else {
            fs::write(&build, output)?;
        }
        dotnet
            .env
            .insert("PROJECTIONS_DOTNET_BUILD".into(), build.to_string_lossy().into_owned());
    }
    dotnet
        .env
        .insert("PROJECTIONS_DOTNET_ARTIFACTS".into(), artifacts.to_string_lossy().into_owned());
    dotnet.env.insert(EXTRACTOR_VARIABLE.into(), contract.id.into());
    let request = serde_json::to_string(&cx.request())?;
    // The prebuilt framework-dependent helper runs directly on the repository's
    // own .NET installation; it is never restored or built here.
    let output = dotnet
        .run(cx, root, vec![helper.to_string_lossy().into_owned()], Some(&request))
        .map_err(|error| {
            let error = output::helper_summary_first(cx, toolchain::reported(error));
            failing(
                "The .NET helper failed before it could say why: the run's log says how",
                None,
                error,
            )
        })?;
    let value = parse_json(&output)?;
    if facts { Ok(Read::Facts(value)) } else { parse(value) }
}

/// Where `scripts/publish.mjs` writes the .NET built-ins' programs in a source checkout, from this crate.
const SOURCE_PROGRAMS: &str = "../sdk-dotnet/cmd/publish";

/// The .NET major version the built-ins' programs run on (`sdk-dotnet`'s `net10.0`).
pub const PROGRAM_RUNTIME: u32 = 10;

/// The variable naming the prebuilt helper for a built-in's program (`DotnetHelper.HelperVariable` in
/// `GitHubNext.Projections.Extractors.Dotnet`): the one this Projections ships.
const HELPER_VARIABLE: &str = "PROJECTIONS_DOTNET_HELPER";

/// How the programs roll forward, whatever `DOTNET_ROLL_FORWARD` says: to the newest installed major, from
/// [`PROGRAM_RUNTIME`], as their `RollForward` property says too.
const PROGRAM_ROLL_FORWARD: &str = "Major";

/// What starts the line an extractor process writes its error on, when it reports no failure: the last line of stderr.
const PROGRAM_ERROR: &str = "error: ";

/// What a .NET built-in whose library draws its extraction in C# produces: its program (`assembly`, published from
/// `sdk-dotnet/cmd/<built-in>`) composing the library's `Defaults`, run with the repository's own `dotnet` and the
/// request on stdin. It does what [`collect`] does, the build and the helper included, and draws the extraction from the
/// facts the helper gathers. A snapshot needs no `dotnet`, so it is read here, as [`collect`] reads it.
///
/// Interim (`.decisions/0036-dotnet-extractors-bundled-until-nuget.md`): the bridge from a Rust built-in to its C#
/// extractor, deleted when the .NET extractors publish to NuGet and move out of the CLI.
pub fn program(cx: &Context, contract: &Contract, assembly: &str) -> Result<Value> {
    run_program(cx, contract, assembly).map_err(reported)
}

/// [`program`], its failures not yet reported as the requirements they say.
fn run_program(cx: &Context, contract: &Contract, assembly: &str) -> Result<Value> {
    if cx.definition()["inputs"].get("snapshot").is_some() {
        return collect(cx, contract);
    }
    // The inputs are checked as the helper's own extractors check them, before the program is looked up or started.
    // A revision without the project or assembly the inputs name describes nothing, on any machine: the program, and
    // the .NET it runs on, aren't needed for it.
    if preflight(cx, contract)?.is_none() {
        return exported(extraction(contract.schema, vec![], vec![], None), contract.schema);
    }
    let executable = Dotnet::executable(cx)?;
    let helper = helper(cx)?;
    let program = program_path(cx, contract.id, assembly)?;
    let mut environment = cx.environment(&cx.granted()?);
    environment.extend([
        (HELPER_VARIABLE.to_owned(), helper.to_string_lossy().into_owned()),
        ("DOTNET_CLI_TELEMETRY_OPTOUT".to_owned(), "1".to_owned()),
        ("DOTNET_NOLOGO".to_owned(), "1".to_owned()),
    ]);
    environment.extend(FIRST_RUN.map(|(name, value)| (name.to_owned(), value.to_owned())));
    if Path::new(&executable).is_absolute() {
        let root = Path::new(&executable).parent().unwrap_or(Path::new(""));
        environment.insert("DOTNET_ROOT".into(), root.to_string_lossy().into_owned());
    }
    let request = serde_json::to_string(cx.request())?;
    // The program's own host policy: the granted DOTNET_ROLL_FORWARD is for the helper and the application, which run
    // on the .NET the repository selects, while the program runs on .NET [`PROGRAM_RUNTIME`] or any later major.
    let output = cx
        .tool(&executable)
        .args(["exec", "--roll-forward", PROGRAM_ROLL_FORWARD])
        .arg(program.to_string_lossy())
        .stdin(request)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| program_failure(cx, contract.id, &executable, error))?;
    let mut value = parse_json(&output.stdout).with_context(|| format!("The {} program did not write an extraction", contract.id))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    let value = exported(value, contract.schema)?;
    (contract.validate)(&value)?;
    Ok(value)
}

/// Why a built-in's program failed, when it didn't report the failure itself (`cx.run` reads a failure report):
/// the error the program wrote last (`error: …`), as the runner reads an extractor's, with what it wrote before in the
/// run's log; else a `dotnet` that can't run .NET [`PROGRAM_RUNTIME`], as the requirement it is; else the failure as
/// `dotnet` gave it, never what the program wrote, which can quote a tool (`.decisions/0032`).
fn program_failure(cx: &Context, id: &str, executable: &str, error: anyhow::Error) -> anyhow::Error {
    let Some(failure) = error.downcast_ref::<Failure>() else {
        return toolchain::sdk_not_found(toolchain::unavailable(error, executable));
    };
    let stderr = String::from_utf8_lossy(&failure.stderr).into_owned();
    // A program that wrote its own error ran, on .NET 10: what it quotes of the helper's own start is no runtime of its.
    let program_failed = format!("The {id} program failed: the run's log says why");
    if let Some(at) = stderr.rfind(PROGRAM_ERROR).filter(|&at| at == 0 || stderr[..at].ends_with('\n')) {
        cx.diagnose(&stderr[..at]);
        return failing(&program_failed, None, anyhow!("{}", stderr[at + PROGRAM_ERROR.len()..].trim_end()));
    }
    if stderr.contains("You must install or update .NET") || stderr.contains("The framework 'Microsoft.NETCore.App'") {
        cx.diagnose(&stderr);
        return fail(
            format!(
                "{id} needs the .NET {PROGRAM_RUNTIME} runtime, which the dotnet it runs doesn't have: install it alongside the app's SDK where extraction runs, or set inputs.dotnet to a dotnet that has it"
            ),
            Some(Diagnostic::new(format!(
                "`{id}` needs the .NET {PROGRAM_RUNTIME} runtime, which `{executable}` doesn't have: install the .NET {PROGRAM_RUNTIME} runtime alongside your app's SDK where extraction runs (for example with actions/setup-dotnet, dotnet-version {PROGRAM_RUNTIME}.0.x), or set inputs.dotnet to a dotnet that has it"
            ))),
        );
    }
    failing(&program_failed, None, error)
}

/// The assembly of `id`'s prebuilt program, `assembly`, in the directory of the .NET built-ins' programs:
/// `collectors/helpers/dotnet-programs` in an installed distribution or the published output in a source checkout. A
/// directory without it (a partial or earlier publication) is missing it as one without any is.
fn program_path(cx: &Context, id: &str, assembly: &str) -> Result<PathBuf> {
    let installed = cx.helper_directory()?.is_some();
    let directory = cx.helper(
        "helpers/dotnet-programs",
        Path::new(env!("CARGO_MANIFEST_DIR")).join(SOURCE_PROGRAMS),
    )?;
    let program = directory.join(assembly);
    if !program.is_file() {
        let summary = if installed {
            "This Projections distribution was built without the prebuilt .NET built-ins' programs: install a complete distribution"
        } else {
            "The prebuilt .NET built-ins' programs are missing from this source checkout: publish them with node packages/extractors/dotnet-support/scripts/publish.mjs"
        };
        let message = if installed {
            format!(
                "This Projections distribution was built without the prebuilt .NET built-ins' programs ({} is missing), which `{id}` runs. Install a complete distribution, or rebuild Projections with the .NET {PROGRAM_RUNTIME} SDK available; extraction never builds or restores them",
                program.display()
            )
        } else {
            format!(
                "The prebuilt .NET built-ins' programs are missing from this source checkout ({}), which `{id}` runs. Publish them explicitly with `node packages/extractors/dotnet-support/scripts/publish.mjs` (requires the .NET {PROGRAM_RUNTIME} SDK and NuGet access once); extraction never builds or restores them",
                program.display()
            )
        };
        return Err(fail(summary, Some(Diagnostic::new(message))));
    }
    Ok(program)
}

/// The prebuilt helper entry assembly: `collectors/helpers/dotnet` in an
/// installed distribution, or the published output in a source checkout.
fn helper(cx: &Context) -> Result<PathBuf> {
    let installed = cx.helper_directory()?.is_some();
    let directory = cx.helper("helpers/dotnet", Path::new(env!("CARGO_MANIFEST_DIR")).join(SOURCE_PUBLISH))?;
    let helper = directory.join(HELPER);
    if helper.is_file() {
        return Ok(helper);
    }
    Err(if installed {
        fail(
            "This Projections distribution was built without the prebuilt .NET helper: install a complete distribution",
            Some(Diagnostic::new(format!(
                "This Projections distribution was built without the prebuilt .NET helper ({} is missing). Install a complete distribution, or rebuild Projections with the .NET 8 SDK available; extraction never builds or restores the helper",
                helper.display()
            ))),
        )
    } else {
        fail(
            "The prebuilt .NET helper is missing from this source checkout: publish it with node packages/extractors/dotnet-support/scripts/publish.mjs",
            Some(Diagnostic::new(format!(
                "The prebuilt .NET helper is missing from this source checkout ({}). Publish it explicitly with `node packages/extractors/dotnet-support/scripts/publish.mjs` (requires the .NET 8 SDK and NuGet access once); extraction never builds or restores the helper",
                helper.display()
            ))),
        )
    })
}

#[cfg(test)]
mod tests;
