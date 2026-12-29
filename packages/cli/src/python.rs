//! The `projections` Python module (`packages/cli/python/projections`), the Python extractor SDK, published as
//! `githubnext-projections`, which lets a Python extractor read its request and write its extraction without handling
//! the protocol's JSON. A copy is embedded in this executable and unpacked into the per-user cache on first use, as a
//! fallback: the runner prepends the directory to a custom extractor's `PYTHONPATH`, and its `sitecustomize.py`
//! (`packages/cli/python/runner`) serves the bundled copy only when nothing installed provides `projections`, so an
//! extractor needs nothing installed. The SDK the extractor's environment installed, the version it pins, always comes
//! first; the bundled one says on stderr that it ran ([`FALLBACK`]), and the runner records that among the extraction's
//! limitations ([`fallback_warning`]). It also finds the Python 3 that a command's bare `python3` or `python` runs on
//! this machine ([`launch`]), whatever the platform calls it.

use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap},
    ffi::{OsStr, OsString},
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{Mutex, OnceLock},
    thread,
    time::{Duration, Instant},
};

use anyhow::{Context, Result};

/// The variable that names the module's directory to Python.
pub const VARIABLE: &str = "PYTHONPATH";

/// Where the module's directory is mounted in a container.
pub const CONTAINER_DIRECTORY: &str = "/projections/python";

/// What the runner's `sitecustomize.py` writes to stderr, as a line of its own, as an extractor that imported the
/// bundled module exits.
pub const FALLBACK: &str = "warning: No githubnext-projections is installed for this extractor, so it ran with the copy \
                            bundled with the Projections CLI. Install the SDK in its project to pin the version it runs with.";

/// The warning an extractor's run records when its `stderr` (the end the runner keeps) says it imported the bundled
/// module, whether it wrote its extraction with `result()` or by itself.
pub fn fallback_warning(stderr: &str) -> Option<projections_extractor_sdk::Diagnostic> {
    stderr
        .lines()
        .any(|line| line.trim_end() == FALLBACK)
        .then(|| projections_extractor_sdk::Diagnostic::new(&FALLBACK["warning: ".len()..]))
}

const FILES: &[crate::cache::Entry] = &[
    ("sitecustomize.py", include_bytes!("../python/runner/sitecustomize.py")),
    (
        "bundled/projections/__init__.py",
        include_bytes!("../python/projections/__init__.py"),
    ),
    (
        "bundled/projections/_canonical.py",
        include_bytes!("../python/projections/_canonical.py"),
    ),
    (
        "bundled/projections/_contract.py",
        include_bytes!("../python/projections/_contract.py"),
    ),
    (
        "bundled/projections/_extraction.py",
        include_bytes!("../python/projections/_extraction.py"),
    ),
    (
        "bundled/projections/_failed_tools.py",
        include_bytes!("../python/projections/_failed_tools.py"),
    ),
    (
        "bundled/projections/_exact_numbers.py",
        include_bytes!("../python/projections/_exact_numbers.py"),
    ),
    ("bundled/projections/_files.py", include_bytes!("../python/projections/_files.py")),
    (
        "bundled/projections/_messages.py",
        include_bytes!("../python/projections/_messages.py"),
    ),
    (
        "bundled/projections/_own_words.py",
        include_bytes!("../python/projections/_own_words.py"),
    ),
    (
        "bundled/projections/_publish.py",
        include_bytes!("../python/projections/_publish.py"),
    ),
    ("bundled/projections/_report.py", include_bytes!("../python/projections/_report.py")),
    (
        "bundled/projections/_written_form.py",
        include_bytes!("../python/projections/_written_form.py"),
    ),
    (
        "bundled/projections/_scope_glob.py",
        include_bytes!("../python/projections/_scope_glob.py"),
    ),
    (
        "bundled/projections/_streams.py",
        include_bytes!("../python/projections/_streams.py"),
    ),
    (
        "bundled/projections/_subject.py",
        include_bytes!("../python/projections/_subject.py"),
    ),
    ("bundled/projections/_tokens.py", include_bytes!("../python/projections/_tokens.py")),
    ("bundled/projections/_tools.py", include_bytes!("../python/projections/_tools.py")),
    ("bundled/projections/schema.py", include_bytes!("../python/projections/schema.py")),
    (
        "bundled/projections/_token_weights.py",
        include_bytes!("../python/projections/_token_weights.py"),
    ),
    (
        "bundled/projections/_generations.py",
        include_bytes!("../python/projections/_generations.py"),
    ),
    (
        "bundled/projections/_pipeline.py",
        include_bytes!("../python/projections/_pipeline.py"),
    ),
    ("bundled/projections/testing.py", include_bytes!("../python/projections/testing.py")),
    ("bundled/projections/_paths.py", include_bytes!("../python/projections/_paths.py")),
    (
        "bundled/projections/_objects.py",
        include_bytes!("../python/projections/_objects.py"),
    ),
];

/// The directory holding the `projections` module, unpacked and verified under the cache base `base`.
pub fn directory_in(base: &Path) -> Result<PathBuf> {
    crate::cache::unpack(base, env!("CARGO_PKG_VERSION"), FILES)
}

/// The variable that keeps Python from writing bytecode next to the modules it imports.
const NO_BYTECODE: &str = "PYTHONDONTWRITEBYTECODE";

/// `environment`'s `PYTHONPATH` with `directory` first, before any `PYTHONPATH` it already has (one that
/// `execution.environment` passes through), joined with `separator`. Python is also kept from writing bytecode, unless
/// the environment says otherwise: importing the module would add a `__pycache__` to its verified cache directory,
/// which the next extraction then finds altered and replaces, moving the module away from under one running then.
pub fn prepend(environment: &mut BTreeMap<String, String>, directory: &str, separator: char) {
    environment.entry(NO_BYTECODE.into()).or_insert_with(|| "1".into());
    let value = match environment.get(VARIABLE).filter(|value| !value.is_empty()) {
        Some(existing) => format!("{directory}{separator}{existing}"),
        None => directory.to_owned(),
    };
    environment.insert(VARIABLE.into(), value);
}

/// The separator of this platform's search paths.
pub const SEPARATOR: char = if cfg!(windows) { ';' } else { ':' };

/// Whether `program` is a bare Python launcher name that the runner resolves
/// to this machine's Python 3 ([`launch`]).
pub fn launches_python(program: &str) -> bool {
    matches!(program, "python3" | "python")
}

/// `argv` as it runs on this machine: a bare `python3` or `python` (see
/// [`launches_python`]) becomes the first Python 3 on the search path of
/// `environment`, trying the name as written, then the other name, then the
/// `py -3` launcher. The same definition then runs on macOS and Linux, where
/// Python 3 is usually `python3`, and on Windows, where it is usually `python`
/// or `py`. As every program the runner starts, the interpreter is found as `finding` allows
/// ([`crate::runtime::Finding`]): without `--trust`, never in the examined repository, the directory it runs in or a
/// relative directory. Each is asked its version where the command runs (`cwd`) under `--trust`, so a version manager
/// selects the project's Python as it will for the command, and otherwise from the temporary directory, so it reads no
/// version file the repository holds. Any other argv is returned as it is.
pub(crate) fn launch<'a>(
    argv: &'a [String],
    environment: &BTreeMap<String, String>,
    finding: crate::runtime::Finding<'_>,
    cwd: &Path,
) -> Result<Cow<'a, [String]>> {
    let Some(program) = argv.first().filter(|program| launches_python(program)) else {
        return Ok(Cow::Borrowed(argv));
    };
    let path = environment.get("PATH").map(OsString::from).unwrap_or_default();
    let asking = match finding {
        crate::runtime::Finding::Trusted => Asking::In(cwd),
        crate::runtime::Finding::Untrusted(_) => Asking::Away,
    };
    let prefix = interpreter(program, &path, environment, finding, asking).with_context(|| {
        format!(
            "{program} needs Python 3, but none of python3, python or py -3 on PATH runs it; install Python 3 or name the interpreter by its path"
        )
    })?;
    Ok(Cow::Owned(prefix.into_iter().chain(argv[1..].iter().cloned()).collect()))
}

/// The Python 3 a bare `program` (see [`launches_python`]) runs as with this
/// process's own `PATH`, for reports such as `projections doctor`: the
/// interpreter or launcher's path, and its argument (`-3` for `py`). It is the
/// one an extraction without `--trust` in the checkout at `root` would run: never
/// one in the checkout or a relative directory ([`crate::runtime::spawned`]). A
/// batch-file launcher (a version manager's `python.bat` shim) is never run to
/// ask its version ([`crate::runtime::runs_as_batch`]), so the first one found
/// counts without it.
pub fn find(program: &str, root: &Path) -> Option<Vec<String>> {
    interpreter(
        program,
        &std::env::var_os("PATH")?,
        &own_environment(),
        crate::runtime::Finding::Untrusted(&[root]),
        Asking::Report,
    )
}

/// The Python 3 a bare `program` runs as in a trusted run in the checkout at `root` (a custom extractor's command, a
/// `prepare` step), as a report such as `projections doctor` says it without running repository code: each launcher in
/// turn, found as the trusted run finds it ([`crate::runtime::trusted`]). One outside the checkout is asked its version
/// as [`find`] asks it; one inside it (an activated `.venv`) counts as found, unverified, and never runs.
pub fn find_trusted(program: &str, root: &Path) -> Option<Vec<String>> {
    trusted_interpreter(program, &std::env::var_os("PATH")?, &own_environment(), root)
}

/// [`find_trusted`] on the search path `path`, a launcher outside the checkout asked with `environment`.
fn trusted_interpreter(program: &str, path: &OsStr, environment: &BTreeMap<String, String>, root: &Path) -> Option<Vec<String>> {
    let other = if program == "python3" { "python" } else { "python3" };
    [(program, None), (other, None), ("py", Some("-3"))]
        .into_iter()
        .find_map(|(name, argument)| {
            let executable = std::path::absolute(crate::runtime::trusted(name, path)?).ok()?;
            let prefix: Vec<String> = std::iter::once(executable.into_os_string().into_string().ok()?)
                .chain(argument.map(str::to_owned))
                .collect();
            let file = Path::new(&prefix[0]);
            let checked = crate::runtime::admissible(file, &[root]);
            let inside = !checked && crate::runtime::admissible(file, &[]);
            let unasked = checked && crate::runtime::runs_as_batch(&prefix[0]);
            // Asked once for the life of the process, however many projections run it ([`version_with`]).
            let python3 = || version_with(&prefix, environment, &[root]).is_some_and(|version| version.starts_with("Python 3."));
            (inside || unasked || (checked && python3())).then_some(prefix)
        })
}

/// This process's `PATH` and `SystemRoot`, which a launcher needs to start, for reports such as `projections doctor`.
fn own_environment() -> BTreeMap<String, String> {
    ["PATH", "SystemRoot"]
        .into_iter()
        .filter_map(|name| Some((name.to_owned(), std::env::var(name).ok()?)))
        .collect()
}

/// Where a candidate interpreter is asked its version ([`reported_version`]).
#[derive(Clone, Copy)]
enum Asking<'a> {
    /// From the temporary directory: the runner's probe without `--trust`, a batch-file launcher too, since the
    /// extraction then runs it anyway.
    Away,
    /// From the temporary directory, for a report (`projections doctor`), which never starts a batch-file launcher: one
    /// is taken as it is found.
    Report,
    /// Where the command runs, under `--trust`, so a version manager selects the project's Python as it will for it.
    In(&'a Path),
}

impl Asking<'_> {
    /// What tells one apart in the interpreter cache.
    fn key(self) -> (bool, Option<PathBuf>) {
        match self {
            Asking::Away => (false, None),
            Asking::Report => (true, None),
            Asking::In(directory) => (false, Some(directory.to_path_buf())),
        }
    }
}

/// The argv prefix that runs Python 3 for `program` on `path`, found as `finding` allows, by its absolute path. Found
/// again on each launch, which starts nothing, so a virtual environment a `prepare` step makes earlier on `PATH` is
/// used next, and an interpreter installed after a miss is found; only each candidate's answer is remembered
/// ([`answers_python3`]). Each candidate is asked its version as `asking` says.
fn interpreter(
    program: &str,
    path: &OsStr,
    environment: &BTreeMap<String, String>,
    finding: crate::runtime::Finding<'_>,
    asking: Asking<'_>,
) -> Option<Vec<String>> {
    let excluded = match finding {
        crate::runtime::Finding::Untrusted(excluded) => Some(excluded),
        crate::runtime::Finding::Trusted => None,
    };
    let other = if program == "python3" { "python" } else { "python3" };
    [(program, None), (other, None), ("py", Some("-3"))]
        .into_iter()
        .find_map(|(name, argument)| {
            let executable = match excluded {
                Some(excluded) => crate::runtime::spawned(name, path, excluded)?,
                None => std::path::absolute(crate::runtime::trusted(name, path)?).ok()?,
            };
            // A path that isn't Unicode can't be kept as is in the argv, so it's passed over rather than changed.
            let prefix: Vec<String> = std::iter::once(executable.into_os_string().into_string().ok()?)
                .chain(argument.map(str::to_owned))
                .collect();
            match asking {
                Asking::Report if crate::runtime::runs_as_batch(&prefix[0]) => Some(prefix),
                _ => answers_python3(&prefix, environment, finding.excluded(), asking).then_some(prefix),
            }
        })
}

/// Whether `prefix` runs Python 3 ([`is_python3`]), asked as `asking` says with `environment`, remembered for the life
/// of the process by all of those, the exclusions and the file it starts as it is now ([`file_identity`]), so a probe
/// with another environment (another `PYENV_VERSION`), asked another way, or of a file since replaced is asked again.
/// Only a Python 3 answer is remembered: one that isn't is asked again on the next launch.
/// At most [`constants::MAX_INTERPRETER_ANSWERS`] are kept.
fn answers_python3(prefix: &[String], environment: &BTreeMap<String, String>, excluded: &[&Path], asking: Asking<'_>) -> bool {
    type Key = (
        Vec<String>,
        FileIdentity,
        BTreeMap<String, String>,
        Vec<PathBuf>,
        (bool, Option<PathBuf>),
    );
    type Answered = Mutex<std::collections::HashSet<Key>>;
    static ANSWERED: OnceLock<Answered> = OnceLock::new();
    let directory = match asking {
        Asking::In(directory) => Some(directory),
        Asking::Away | Asking::Report => None,
    };
    let Some(identity) = file_identity(&prefix[0]) else {
        return false;
    };
    let key = (
        prefix.to_vec(),
        identity,
        environment.clone(),
        excluded.iter().map(|path| path.to_path_buf()).collect(),
        asking.key(),
    );
    if ANSWERED
        .get_or_init(Answered::default)
        .lock()
        .expect("interpreter lock")
        .contains(&key)
    {
        return true;
    }
    // Only a yes is kept: a shim that can't find its Python yet may find one a `prepare` step installs, unchanged itself.
    if !is_python3(prefix, environment, excluded, directory) {
        return false;
    }
    let mut answers = ANSWERED.get_or_init(Answered::default).lock().expect("interpreter lock");
    // Each extraction's own temporary directories make its environment, and so its key, its own: kept to a bound in a
    // long-lived host, at the cost of asking again.
    if answers.len() >= constants::MAX_INTERPRETER_ANSWERS {
        answers.clear();
    }
    answers.insert(key);
    true
}

/// A file as it is now: its size and modification time, which a file replaced at the same path changes.
type FileIdentity = (u64, Option<std::time::SystemTime>);

/// `file`'s [`FileIdentity`], following links; `None` when it can't be read.
fn file_identity(file: &str) -> Option<FileIdentity> {
    let metadata = std::fs::metadata(file).ok()?;
    Some((metadata.len(), metadata.modified().ok()))
}

/// Whether `prefix` runs Python 3, by its `--version` (Python 3 prints it on
/// stdout; Python 2 on stderr). A launcher that doesn't (Python 2, or the
/// Microsoft Store's `python3` alias with no Python installed) or that runs
/// past a few seconds doesn't count. A plain argument suits every launcher,
/// including the batch-file shims of version managers.
fn is_python3(prefix: &[String], environment: &BTreeMap<String, String>, excluded: &[&Path], directory: Option<&Path>) -> bool {
    reported_version(prefix, environment, excluded, directory).is_some_and(|version| version.starts_with("Python 3."))
}

/// The version an interpreter `prefix` (as [`find`] returns it, or an interpreter's path) reports with this process's
/// `PATH`, as it prints it (`Python 3.12.3`), remembered for the life of the process; `None` when it doesn't run, or is
/// a batch-file launcher, which a report never runs ([`crate::runtime::runs_as_batch`]), or isn't named by its absolute
/// path ([`reported_version`]).
pub fn version(prefix: &[String], excluded: &[&Path]) -> Option<String> {
    version_with(prefix, &own_environment(), excluded)
}

/// [`version`], asked with `environment`, and remembered by it too, and by the way it was asked ([`Asking::Report`]), so
/// no probe asked another way (a trusted one where its command runs) is ever taken for it.
fn version_with(prefix: &[String], environment: &BTreeMap<String, String>, excluded: &[&Path]) -> Option<String> {
    type Key = (
        Vec<String>,
        FileIdentity,
        Vec<PathBuf>,
        BTreeMap<String, String>,
        (bool, Option<PathBuf>),
    );
    type Reported = Mutex<HashMap<Key, Option<String>>>;
    static REPORTED: OnceLock<Reported> = OnceLock::new();
    // Only the file a lookup without trust would start, outside `excluded`: a path from another resolver may name one
    // Windows would start another file for (`python` beside `python.exe`).
    if crate::runtime::runs_as_batch(&prefix[0]) || !crate::runtime::admissible(Path::new(&prefix[0]), excluded) {
        return None;
    }
    let key = (
        prefix.to_vec(),
        file_identity(&prefix[0])?,
        excluded.iter().map(|path| path.to_path_buf()).collect(),
        environment.clone(),
        Asking::Report.key(),
    );
    if let Some(reported) = REPORTED.get_or_init(Reported::default).lock().expect("version lock").get(&key) {
        return reported.clone();
    }
    let reported = reported_version(prefix, environment, excluded, None);
    REPORTED
        .get_or_init(Reported::default)
        .lock()
        .expect("version lock")
        .insert(key, reported.clone());
    reported
}

/// What `prefix --version` prints on stdout, trimmed, when it exits successfully within a few seconds; `None` for a
/// `prefix` whose program isn't an absolute path, which every lookup here gives. It runs in `directory` (under `--trust`,
/// where the command runs), else in the temporary directory, never the checkout, so a version manager's shim never
/// reads the repository's version file (`.python-version`, `.tool-versions`); a batch-file launcher (a `python.bat`
/// shim) runs without the temporary directory or one in `excluded` on its own search
/// ([`crate::runtime::batch_environment`]).
fn reported_version(
    prefix: &[String],
    environment: &BTreeMap<String, String>,
    excluded: &[&Path],
    directory: Option<&Path>,
) -> Option<String> {
    if !Path::new(&prefix[0]).is_absolute() {
        return None;
    }
    // Without trust, only from a fresh directory in a temporary directory outside the repository, or not at all; only
    // that directory, not every one beside it, is kept off the probe's search path.
    let scratch = match directory {
        Some(_) => None,
        None => Some(
            tempfile::Builder::new()
                .prefix("projections-probe-")
                .tempdir_in(crate::runtime::away(excluded)?)
                .ok()?,
        ),
    };
    let mut excluded = excluded.to_vec();
    excluded.extend(scratch.as_ref().map(tempfile::TempDir::path));
    let Ok(mut child) = Command::new(&prefix[0])
        .current_dir(directory.or(scratch.as_ref().map(tempfile::TempDir::path))?)
        .args(&prefix[1..])
        .arg("--version")
        .env_clear()
        .envs(environment)
        // What it runs by a bare name is never found in the repository or a relative directory either.
        .envs(crate::runtime::probe_path(environment, &excluded))
        .envs(crate::runtime::batch_environment(&prefix[0], environment, &excluded))
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
    else {
        return None;
    };
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if start.elapsed() < Duration::from_secs(10) => thread::sleep(Duration::from_millis(5)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };
    let mut output = String::new();
    let read = child
        .stdout
        .take()
        .is_some_and(|mut stdout| stdout.read_to_string(&mut output).is_ok());
    (status.success() && read).then(|| output.trim().to_owned())
}

mod constants;

#[cfg(test)]
mod tests;
