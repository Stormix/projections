//! Interim (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`): the bridge from a Rust built-in to its Python
//! extractor, deleted when the Python extractors publish to PyPI and move out of the CLI.
//!
//! A Python built-in is a program (`packages/extractors/sdk-python/cmd/<id>/main.py`) composing its library's defaults,
//! as a team's own extractor composes them. [`run`] runs it with the machine's Python 3 ([`DEFAULT_LAUNCHERS`], never an
//! interpreter the examined repository holds), isolated, with the Python SDK (`packages/cli/python`) and the built-in's
//! libraries first on its path, and the request on stdin. `sys.path[0]` is its own directory, never the repository.
//! Its extraction is read again here with `serde_json`, its exact numbers as the numbers they are
//! (`numbers::read_written`), so its numbers are what a Rust built-in writes.

mod interpreter;

pub use interpreter::{DEFAULT_LAUNCHERS, resolve};

use anyhow::{Context as _, Result};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Scratch, exported, fail, numbers, take_warnings};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Where an installed distribution keeps the Python SDK's `projections` module, relative to its helper directory.
pub const SDK_ASSET: &str = "helpers/python-sdk";

/// Where an installed distribution keeps the Python built-ins' libraries and programs, relative to its helper
/// directory: `packages/extractors/sdk-python`'s `cmd` and each library's package.
pub const EXTRACTORS_ASSET: &str = "helpers/python-extractors";

/// The oldest Python the SDK and the libraries run on.
pub const MINIMUM_PYTHON: (u64, u64) = (3, 9);

/// What asks an interpreter its version, isolated and without `site`, so it imports only its standard library.
const VERSION_PROBE: [&str; 4] = ["-I", "-S", "-c", "import sys; print('%d.%d' % sys.version_info[:2])"];

/// The file the program reads the revision's files from (`repository.files.file`), in the run's own directory.
const LISTING: &str = "files.json";

/// The file, in the run's own directory, that [`BOOTSTRAP`] is written to.
const BOOTSTRAP_FILE: &str = "bootstrap.py";

/// What starts a program in an isolated Python (`-I -B`), which reads no `PYTHON*` variable, so nothing the examined
/// repository holds or a granted `PYTHONPATH` names is imported before the standard library: its arguments are the
/// program and the directories it imports from, which go first on its path, its own directory first, and this file's
/// directory leaves it. Its standard streams are UTF-8, as `PYTHONIOENCODING` would make them.
const BOOTSTRAP: &str = r#"import os
import runpy
import sys

main, *path = sys.argv[1:]
for stream in (sys.stdin, sys.stdout, sys.stderr):
    stream.reconfigure(encoding="utf-8")
here = os.path.realpath(os.path.dirname(os.path.abspath(__file__)))
kept = [entry for entry in sys.path if entry and os.path.realpath(entry) != here]
sys.path[:] = [os.path.dirname(main), *path, *kept]
sys.argv = [main]
runpy.run_path(main, run_name="__main__")
"#;

/// The interpreter's options a program runs with: isolated (no `PYTHON*` variable, user site or script directory of
/// another's), without `site` (so no `.pth` file of an environment's runs), writing no bytecode.
const ISOLATED: [&str; 3] = ["-I", "-S", "-B"];

/// A Python built-in: what [`run`] runs, and what its extraction must be.
pub struct Program {
    /// The built-in's ID, which names its program, `cmd/<id>/main.py`.
    pub id: &'static str,
    /// The directories, in `packages/extractors/sdk-python`, of the libraries its program imports (`django`).
    pub libraries: &'static [&'static str],
    /// The schema of its extraction.
    pub schema: &'static str,
    /// Checks the extraction beyond its envelope.
    pub validate: fn(&Value) -> Result<()>,
}

/// The extraction `program` writes for the revision `cx` examines: its program run with the machine's Python, isolated
/// ([`BOOTSTRAP`]), the request on stdin, its warnings reported to `cx` and its failure report read as its failure. The
/// environment is the extractor's, with the variables the definition grants as they are, so what the library runs, such
/// as a helper, gets them unchanged.
pub fn run(cx: &Context, program: &Program) -> Result<Value> {
    let (main, path) = located(cx, program)?;
    // The program lists the revision's files as this context does, whoever made the request.
    let scratch = Scratch::temporary("python")?;
    // The project's directory, where a relative `inputs.python` is found from, unless the revision has none on disk (a
    // nested project before it was added, or one read from Git objects): then the run's own, so Python still starts.
    let directory = cx
        .directory()
        .filter(|directory| directory.is_dir())
        .map_or_else(|| scratch.0.clone(), Path::to_path_buf);
    let (python, arguments) = machine_python(cx, program.id, &directory)?;
    let listing = scratch.0.join(LISTING);
    std::fs::write(&listing, serde_json::to_vec(cx.repository_files()?)?)?;
    let mut request = cx.request().clone();
    request["repository"]["files"]["file"] = json!(listing.to_string_lossy());
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let bootstrap = scratch.0.join(BOOTSTRAP_FILE);
    std::fs::write(&bootstrap, BOOTSTRAP)?;
    let environment = cx.environment(&cx.granted()?);
    let output = cx
        .tool(python.to_string_lossy())
        .args(arguments)
        .args(ISOLATED)
        .arg(bootstrap.to_string_lossy())
        .arg(main.to_string_lossy())
        .args(path.iter().map(|directory| directory.to_string_lossy().into_owned()))
        .dir(&directory)
        .stdin(serde_json::to_string(&request)?)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| program_failure(program.id, error))?;
    let mut value: Value =
        serde_json::from_str(&output.stdout).with_context(|| format!("The {} program did not write an extraction", program.id))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    numbers::read_written(&mut value);
    let value = exported(value, program.schema)?;
    (program.validate)(&value)?;
    Ok(value)
}

/// `program`'s `main.py` and the directories it imports from, after its own: the SDK's, then each library's. An installed
/// distribution keeps them in its helper directory, and a source checkout in `packages/`.
fn located(cx: &Context, program: &Program) -> Result<(PathBuf, Vec<PathBuf>)> {
    // In a source checkout, the SDK's directory (holding the `projections` module) and the Python built-ins'.
    let sdk = cx.helper(
        SDK_ASSET,
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("cli")
            .join("python"),
    )?;
    let extractors = cx.helper(
        EXTRACTORS_ASSET,
        Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("sdk-python"),
    )?;
    let main = extractors.join("cmd").join(program.id).join("main.py");
    let mut path = vec![sdk.clone()];
    path.extend(program.libraries.iter().map(|library| extractors.join(library)));
    let missing = [sdk.join("projections").join("__init__.py"), main.clone()]
        .into_iter()
        .chain(path[1..].iter().cloned())
        .find(|needed| !needed.exists());
    let Some(missing) = missing else {
        return Ok((main, path));
    };
    Err(fail(
        "This Projections distribution lacks the Python built-ins' programs: install Projections again",
        Some(Diagnostic::new(format!(
            "`{}` runs its Python program with the Python SDK, which this distribution lacks ({} is missing)",
            program.id,
            missing.display()
        ))),
    ))
}

/// The machine's Python 3, at least [`MINIMUM_PYTHON`]: the first of [`DEFAULT_LAUNCHERS`] on `PATH`, outside the
/// examined repository, that says it is. Its file and the launcher's arguments (`-3` for `py`).
fn machine_python(cx: &Context, id: &str, directory: &Path) -> Result<(PathBuf, Vec<String>)> {
    let environment = cx.environment(&cx.granted()?);
    let path = environment.get("PATH").cloned();
    let repositories = repositories(cx);
    let mut reasons = Vec::new();
    for launcher in DEFAULT_LAUNCHERS {
        let name = launcher.join(" ");
        let file = match interpreter::resolve(launcher[0], path.as_deref(), &repositories) {
            Ok(file) => file,
            Err(error) => {
                reasons.push(format!("{error:#}"));
                continue;
            }
        };
        let probed = cx
            .tool(file.to_string_lossy())
            .args(launcher[1..].iter().copied())
            .args(VERSION_PROBE)
            .dir(directory)
            .env_clear()
            .envs(environment.clone())
            .skip_trust_check()
            .run_reporting();
        match probed.map(|output| version(&output.stdout)) {
            Ok(Some(found)) if found >= MINIMUM_PYTHON => {
                return Ok((file, launcher[1..].iter().map(|argument| (*argument).to_owned()).collect()));
            }
            Ok(Some((major, minor))) => reasons.push(format!("{name} is Python {major}.{minor}")),
            Ok(None) => reasons.push(format!("{name} didn't say its version")),
            Err(_) => reasons.push(format!("{name} didn't run")),
        }
    }
    let (major, minor) = MINIMUM_PYTHON;
    Err(fail(
        format!("{id} needs Python {major}.{minor} or newer on PATH, which runs its program: install Python 3"),
        Some(Diagnostic::new(format!(
            "`{id}` runs its program with the machine's Python {major}.{minor} or newer, but none of {} ran ({}); install Python 3 on PATH, outside the repository",
            DEFAULT_LAUNCHERS.map(|launcher| launcher.join(" ")).join(", "),
            reasons.join("; ")
        ))),
    ))
}

/// Major and minor version from what [`VERSION_PROBE`] prints (`3.12`).
fn version(output: &str) -> Option<(u64, u64)> {
    let (major, minor) = output.trim().split_once('.')?;
    Some((major.parse().ok()?, minor.parse().ok()?))
}

/// The machine's `program` (`dotnet`): the first on the extractor's `PATH` outside the examined repository, as the
/// Python built-ins' interpreter is found ([`interpreter::resolve`]), so a program the repository holds, which it
/// controls, never runs without trust. The .NET built-ins that only read files run their program on the `dotnet` this
/// finds. Interim, as the bridges that use it are.
pub fn machine_program(cx: &Context, program: &str) -> Result<PathBuf> {
    let environment = cx.environment(&cx.granted()?);
    interpreter::resolve(program, environment.get("PATH").map(String::as_str), &repositories(cx))
}

/// The `PATH` the machine's `program` ([`machine_program`]) runs with: the extractor's, without relative directories or
/// one in the examined repository ([`projections_extractor_sdk::programs::kept_directories`]), so what it runs by a bare
/// name is never found there either, as the runner's probes without trust run.
pub fn machine_path(cx: &Context) -> Result<(String, String)> {
    let environment = cx.environment(&cx.granted()?);
    let path = environment.get("PATH").map(String::as_str).unwrap_or_default();
    let repositories = repositories(cx);
    let excluded: Vec<&Path> = repositories.iter().map(PathBuf::as_path).collect();
    let kept = projections_extractor_sdk::programs::kept_directories(path.as_ref(), &excluded, cfg!(windows));
    // A directory `PATH` can't hold leaves no search path rather than one that may hold a directory it shouldn't.
    let kept = std::env::join_paths(kept)
        .map(|kept| kept.to_string_lossy().into_owned())
        .unwrap_or_default();
    Ok(("PATH".to_owned(), kept))
}

/// The directories holding the examined repository, canonical: its root and the working checkout, where there are any
/// on disk, and, for a commit read from Git objects, its Git directory and every checkout of it. No interpreter inside
/// them runs ([`interpreter::resolve`]). The PHP built-ins' bridge finds its PHP outside them too.
pub fn repositories(cx: &Context) -> Vec<PathBuf> {
    let repository = &cx.request()["repository"];
    let mut directories: Vec<PathBuf> = ["root", "checkout"]
        .iter()
        .filter_map(|key| repository[*key].as_str().map(PathBuf::from))
        .collect();
    // A commit read from Git objects has no root or checkout: its Git directory and its checkouts, one of which the
    // run may have started in, are the repository's.
    if let Some(git) = repository["git"]["directory"].as_str().map(Path::new) {
        directories.push(git.to_path_buf());
        directories.extend(checkouts(git));
    }
    directories.iter().filter_map(|directory| directory.canonicalize().ok()).collect()
}

/// The checkouts of the Git directory `git`: the one holding the `.git` it is in or under (a submodule's is in its
/// superproject's `.git/modules`), the one its `core.worktree` names (a submodule's own), and its linked worktrees
/// (each `worktrees/<name>/gitdir` names the `.git` file at the top of one).
fn checkouts(git: &Path) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = git
        .ancestors()
        .find(|directory| directory.file_name().is_some_and(|name| name == ".git"))
        .and_then(Path::parent)
        .map(Path::to_path_buf)
        .into_iter()
        .collect();
    if let Some(worktree) = std::fs::read(git.join("config")).ok().as_deref().and_then(core_worktree) {
        found.push(git.join(worktree));
    }
    if let Ok(entries) = std::fs::read_dir(git.join("worktrees")) {
        found.extend(entries.flatten().filter_map(|entry| {
            let named = std::fs::read(entry.path().join("gitdir")).ok()?;
            entry.path().join(os_path(named.trim_ascii_end())).parent().map(Path::to_path_buf)
        }));
    }
    found
}

/// The `worktree` of the `[core]` section of a Git config's bytes, as Git writes it for a submodule.
fn core_worktree(config: &[u8]) -> Option<PathBuf> {
    let mut core = false;
    for line in config.split(|byte| *byte == b'\n').map(<[u8]>::trim_ascii) {
        if let Some(header) = line.strip_prefix(b"[") {
            // The section's name runs to its `]`; a comment may follow.
            let name = header.split(|byte| *byte == b']').next().unwrap_or_default();
            core = name.trim_ascii().eq_ignore_ascii_case(b"core");
        } else if core
            && let Some((key, value)) = line.split(|byte| *byte == b'=').collect::<Vec<_>>().split_first()
            && key.trim_ascii().eq_ignore_ascii_case(b"worktree")
        {
            return Some(os_path(&config_value(&value.join(&b'='))));
        }
    }
    None
}

/// A Git config value as Git reads it: double quotes removed, `\\`, `\"`, `\n`, `\t` and `\b` unescaped, ended by
/// `#` or `;` outside quotes, and trimmed of the whitespace outside quotes at its ends.
fn config_value(raw: &[u8]) -> Vec<u8> {
    let (mut value, mut kept, mut quoted, mut escaped) = (Vec::new(), 0, false, false);
    for &byte in raw {
        if escaped {
            value.push(match byte {
                b'n' => b'\n',
                b't' => b'\t',
                b'b' => 0x08,
                other => other,
            });
            escaped = false;
            kept = value.len();
        } else if byte == b'\\' {
            escaped = true;
        } else if byte == b'"' {
            quoted = !quoted;
            kept = value.len();
        } else if !quoted && (byte == b'#' || byte == b';') {
            break;
        } else if !quoted && byte.is_ascii_whitespace() && value.is_empty() {
            continue;
        } else {
            value.push(byte);
            if quoted || !byte.is_ascii_whitespace() {
                kept = value.len();
            }
        }
    }
    value.truncate(kept);
    value
}

/// A path from the bytes Git wrote for it: as they are on Unix, where a path may be any bytes, else as UTF-8.
fn os_path(bytes: &[u8]) -> PathBuf {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(std::ffi::OsStr::from_bytes(bytes))
    }
    #[cfg(not(unix))]
    {
        PathBuf::from(String::from_utf8_lossy(bytes).into_owned())
    }
}

/// Why `id`'s program failed: the failure it reported, else that it failed, its error the first one, whose whole text
/// is in the run's log.
fn program_failure(id: &str, error: anyhow::Error) -> anyhow::Error {
    if error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    fail(
        format!("The {id} program failed: the run's log says why"),
        Some(Diagnostic::new(format!("{error:#}"))),
    )
}

#[cfg(test)]
mod tests;
