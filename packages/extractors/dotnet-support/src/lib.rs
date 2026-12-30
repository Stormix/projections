//! Shared .NET helper for `dotnet-public-api`, `dotnet-di` and `efcore-schema`, and the bridge that runs the .NET
//! built-ins' C# programs (theirs, and `aspire-app-model`'s, which only reads files); the repository's own `dotnet` ([`Dotnet`]) and how to read what it said, which `nuget-dependencies` shares.
//!
//! `helper/` is the slim `Projections.Dotnet` program that reads the requested
//! state. It ships no third-party code: it borrows Roslyn from the SDK that built
//! the project and reads dependency injection and EF Core from the application's
//! own assemblies. It is published once when Projections is built and ships
//! prebuilt (framework-dependent, .NET 8 or newer); extraction runs it with the
//! repository's own `dotnet` and never restores or builds it. Each built-in's
//! program builds the project and runs the helper itself, with the orchestration
//! its C# library compiles in (`sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet`).

use anyhow::{Context as _, Result, anyhow};
use failure::{failing, invalid_input};
use projections_extractor_sdk::{
    Context, Diagnostic, Failure, Scratch, exported, extraction, fail, input, numbers, parse_json, path, read_json, relative_path,
    take_warnings,
};
use serde_json::Value;
use std::path::{Path, PathBuf};

pub mod aspire;
mod failure;
mod output;
#[cfg(feature = "testing")]
pub mod testing;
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

/// Turns off NuGet's vulnerability audit for extraction builds and restores.
pub const NO_AUDIT: &str = "-p:NuGetAudit=false";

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

/// `value`, which the .NET SDK's writer wrote (a program's output or a snapshot it exported), as `contract`'s
/// extraction, checked: its exact numbers read back, which this extractor's own writer writes again.
fn checked(contract: &Contract, mut value: Value) -> Result<Value> {
    numbers::read_written(&mut value);
    let value = exported(value, contract.schema)?;
    (contract.validate)(&value)?;
    Ok(value)
}

/// The empty extraction of a revision without the snapshot, project or assembly the inputs name (one before it was
/// added), which describes nothing.
fn absent(contract: &Contract) -> Result<Value> {
    checked(contract, extraction(contract.schema, vec![], vec![], None))
}

/// The pre-exported snapshot `inputs.snapshot` names, as it is, or the empty extraction of a revision without it. It
/// needs no `dotnet`.
fn snapshot(cx: &Context, contract: &Contract) -> Result<Value> {
    let snapshot = input(cx.definition(), "snapshot", None).map_err(|error| invalid_input("snapshot", error))?;
    if !cx.subject_exists(snapshot).map_err(|error| failing(SNAPSHOT, None, error))? {
        return absent(contract);
    }
    read_json(cx.root(), snapshot)
        .and_then(|value| checked(contract, value))
        .map_err(|error| failing(SNAPSHOT, Some(snapshot), error))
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

/// The checks before anything is built or run, as the C# orchestration makes them: trust, `inputs.dotnet` and
/// `inputs.configuration`, then whether the revision has what the inputs name (`false` when it doesn't: it describes
/// nothing), then the rest of the inputs.
fn preflight(cx: &Context, contract: &Contract) -> Result<bool> {
    let (root, d) = (cx.root(), cx.definition());
    cx.require_trust()?;
    // Validates inputs.dotnet before anything else runs.
    Dotnet::executable(cx)?;
    input(d, "configuration", Some("Release")).map_err(|error| invalid_input("configuration", error))?;
    if absent_subject(cx, contract)? {
        return Ok(false);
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
    Ok(true)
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
/// request on stdin. The program builds the project, runs the helper and draws the extraction from the facts the helper
/// gathers. A snapshot needs no `dotnet`, so it is read here.
///
/// Interim (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`): the bridge from a Rust built-in to its C#
/// extractor, deleted when the .NET extractors publish to NuGet and move out of the CLI.
pub fn program(cx: &Context, contract: &Contract, assembly: &str) -> Result<Value> {
    run_program(cx, contract, assembly).map_err(reported)
}

/// [`program`], its failures not yet reported as the requirements they say.
fn run_program(cx: &Context, contract: &Contract, assembly: &str) -> Result<Value> {
    if cx.definition()["inputs"].get("snapshot").is_some() {
        return snapshot(cx, contract);
    }
    // The inputs are checked as the helper's own extractors check them, before the program is looked up or started.
    // A revision without the project or assembly the inputs name describes nothing, on any machine: the program, and
    // the .NET it runs on, aren't needed for it.
    if !preflight(cx, contract)? {
        return exported(extraction(contract.schema, vec![], vec![], None), contract.schema);
    }
    let executable = Dotnet::executable(cx)?;
    let helper = helper(cx)?;
    let program = program_path(cx, contract.id, assembly)?;
    let output = run_assembly(cx, contract.id, &executable, &helper, &program, &[])?;
    let mut value = parse_json(&output).with_context(|| format!("The {} program did not write an extraction", contract.id))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    checked(contract, value)
}

/// What a .NET built-in that only reads the revision's files produces: its program (`assembly`, published from
/// `sdk-dotnet/cmd/<built-in>`) composing the library's `Defaults`, run on the machine's `dotnet`, the first on `PATH`
/// outside the examined repository, with the request on stdin and the revision's files listed as this context lists
/// them. The program reads files and starts nothing of the repository's, so it needs no `--trust`: the runtime runs
/// the built-in itself (`.decisions/0098-programs-need-trust-per-input.md`). It needs .NET [`PROGRAM_RUNTIME`] to run on,
/// and nothing of the helper.
///
/// Interim (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`): the bridge from a Rust built-in to its C#
/// extractor, deleted when the .NET extractors publish to NuGet and move out of the CLI.
pub fn reading_program(cx: &Context, contract: &Contract, assembly: &str) -> Result<Value> {
    let program = program_path(cx, contract.id, assembly)?;
    let dotnet = projections_extractor_python_support::machine_program(cx, "dotnet").map_err(|error| {
        fail(
            format!(
                "{} needs the .NET {PROGRAM_RUNTIME} runtime on PATH, which runs its program: install it where extraction runs",
                contract.id
            ),
            Some(Diagnostic::new(format!(
                "`{}` runs its program on the machine's .NET {PROGRAM_RUNTIME} runtime, but {error:#}; install the .NET {PROGRAM_RUNTIME} runtime on PATH, outside the repository, where extraction runs (for example with actions/setup-dotnet, dotnet-version {PROGRAM_RUNTIME}.0.x)",
                contract.id
            ))),
        )
    })?;
    let executable = dotnet.to_string_lossy().into_owned();
    // The program reads the revision as this context does, whoever made the request: in its mode, from the files it
    // lists. It runs in a directory of its own: the revision may have none on disk (a commit read from Git objects).
    let scratch = Scratch::temporary("dotnet")?;
    let listing = scratch.0.join(LISTING);
    std::fs::write(&listing, serde_json::to_vec(cx.repository_files()?)?)?;
    let mut request = cx.request().clone();
    request["repository"]["mode"] = Value::String(cx.mode().to_owned());
    request["repository"]["files"]["file"] = Value::String(listing.to_string_lossy().into_owned());
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let mut environment = cx.environment(&cx.granted()?);
    environment.extend([
        ("DOTNET_CLI_TELEMETRY_OPTOUT".to_owned(), "1".to_owned()),
        ("DOTNET_NOLOGO".to_owned(), "1".to_owned()),
    ]);
    environment.extend(FIRST_RUN.map(|(name, value)| (name.to_owned(), value.to_owned())));
    // What `dotnet` runs by a bare name is never found in the repository or a relative directory.
    environment.extend([projections_extractor_python_support::machine_path(cx)?]);
    let output = cx
        .tool(&executable)
        .args(["exec", "--roll-forward", PROGRAM_ROLL_FORWARD])
        .arg(program.to_string_lossy())
        .dir(&scratch.0)
        .stdin(serde_json::to_string(&request)?)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| reading_failure(cx, contract.id, &executable, error))?;
    let mut value = parse_json(&output.stdout).with_context(|| format!("The {} program did not write an extraction", contract.id))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    checked(contract, value)
}

/// The file, in the run's own directory, a reading program lists the revision's files from (`repository.files.file`).
const LISTING: &str = "files.json";

/// Why a reading program failed, when it didn't report the failure itself: as [`program_failure`] says it, but for the
/// machine's `dotnet`, which no input names.
fn reading_failure(cx: &Context, id: &str, executable: &str, error: anyhow::Error) -> anyhow::Error {
    let Some(failure) = error.downcast_ref::<Failure>() else {
        return error;
    };
    let stderr = String::from_utf8_lossy(&failure.stderr).into_owned();
    if !stderr.contains(PROGRAM_ERROR)
        && (stderr.contains("You must install or update .NET") || stderr.contains("The framework 'Microsoft.NETCore.App'"))
    {
        cx.diagnose(&stderr);
        return fail(
            format!(
                "{id} needs the .NET {PROGRAM_RUNTIME} runtime, which the dotnet on PATH doesn't have: install it where extraction runs"
            ),
            Some(Diagnostic::new(format!(
                "`{id}` runs its program on the .NET {PROGRAM_RUNTIME} runtime, which `{executable}` doesn't have: install the .NET {PROGRAM_RUNTIME} runtime where extraction runs (for example with actions/setup-dotnet, dotnet-version {PROGRAM_RUNTIME}.0.x)"
            ))),
        );
    }
    program_failure(cx, id, executable, error)
}

/// What the .NET assembly `assembly` (`id`'s program) writes to stdout, run with `args` on `executable` as a built-in's
/// program runs: with the request on stdin, the helper this Projections ships, and the granted environment.
fn run_assembly(cx: &Context, id: &str, executable: &str, helper: &Path, assembly: &Path, args: &[&str]) -> Result<String> {
    let mut environment = cx.environment(&cx.granted()?);
    environment.extend([
        (HELPER_VARIABLE.to_owned(), helper.to_string_lossy().into_owned()),
        ("DOTNET_CLI_TELEMETRY_OPTOUT".to_owned(), "1".to_owned()),
        ("DOTNET_NOLOGO".to_owned(), "1".to_owned()),
    ]);
    environment.extend(FIRST_RUN.map(|(name, value)| (name.to_owned(), value.to_owned())));
    if Path::new(executable).is_absolute() {
        let root = Path::new(executable).parent().unwrap_or(Path::new(""));
        environment.insert("DOTNET_ROOT".into(), root.to_string_lossy().into_owned());
    }
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    let mut request = cx.request().clone();
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let request = serde_json::to_string(&request)?;
    // The program's own host policy: the granted DOTNET_ROLL_FORWARD is for the helper and the application, which run
    // on the .NET the repository selects, while the program runs on .NET [`PROGRAM_RUNTIME`] or any later major.
    let output = cx
        .tool(executable)
        .args(["exec", "--roll-forward", PROGRAM_ROLL_FORWARD])
        .arg(assembly.to_string_lossy())
        .args(args.iter().copied())
        .stdin(request)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| program_failure(cx, id, executable, error))?;
    Ok(output.stdout)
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
