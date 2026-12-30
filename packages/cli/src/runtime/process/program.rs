//! Where a process's program is found.

use std::path::{Path, PathBuf};

/// `program` as found from `cwd`, where it runs: a relative path with a directory in it (`.venv/bin/python`) is joined to
/// `cwd`, since Windows would otherwise look for it from this process's directory. Any other is unchanged.
pub(super) fn found_from(cwd: &Path, program: &str) -> PathBuf {
    let path = Path::new(program);
    if cwd.is_absolute() && path.is_relative() && has_directory(program) {
        cwd.join(path)
    } else {
        path.to_path_buf()
    }
}

// The search itself is the extractor SDK's, which an extractor finds its Git with too: one set of rules.
pub(crate) use projections_extractor_sdk::programs::{admissible, is_bare};
use projections_extractor_sdk::programs::{beyond, is_batch, kept_directories};
pub(in crate::runtime) use projections_extractor_sdk::programs::{has_directory, search};

/// The directory a probe without trust runs in: the temporary directory, when it is outside every one of `excluded`
/// ([`away_from`]); `None`, to skip the probe, when it isn't, since a version manager reads its configuration there.
pub(crate) fn away(excluded: &[&Path]) -> Option<PathBuf> {
    away_from(std::env::temp_dir(), excluded)
}

/// A fresh, empty directory a probe without trust runs in, made in [`away`], so neither its own lookup of a bare name
/// nor one through an empty `PATH` finds anything another process put where it runs; removed on drop. `None`, to skip
/// the probe, when there's no such place.
pub(crate) fn probe_directory(excluded: &[&Path]) -> Option<tempfile::TempDir> {
    tempfile::Builder::new()
        .prefix("projections-probe-")
        .tempdir_in(away(excluded)?)
        .ok()
}

/// [`away`] with `temporary` as the temporary directory.
pub(super) fn away_from(temporary: PathBuf, excluded: &[&Path]) -> Option<PathBuf> {
    beyond(&temporary, excluded).then_some(temporary)
}

/// The search path an environment gives a process: the `PATH` it sees ([`projections_extractor_sdk::programs::path_of`]).
pub(crate) fn path_of(environment: &std::collections::BTreeMap<String, String>) -> Option<std::ffi::OsString> {
    projections_extractor_sdk::programs::path_of(environment, cfg!(windows))
}

/// The name a process's `PATH` is set by beside `environment`: on `windows`, the spelling it sees ([`path_of`]), which a
/// later one would replace; elsewhere `PATH`.
fn path_name(environment: &std::collections::BTreeMap<String, String>, windows: bool) -> String {
    environment
        .keys()
        .rfind(|name| windows && name.eq_ignore_ascii_case("PATH"))
        .cloned()
        .unwrap_or_else(|| "PATH".to_owned())
}

/// Where a program a process runs may be found, by whether the run is trusted.
#[derive(Clone, Copy, Debug)]
pub(crate) enum Finding<'a> {
    /// Without `--trust` (`projections doctor` and explore, an extraction without it, the runner's own `git`), on every
    /// platform: never in a relative directory on `PATH` or in one of these (the examined repository, the revision's
    /// workspace, the directory it runs in), and by its absolute path, so the repository can't choose what runs.
    Untrusted(&'a [&'a Path]),
    /// Under `--trust`, where the repository already runs its own code: the plain `PATH` search, so an in-repository
    /// `.venv/bin` or `node_modules/.bin` on `PATH` is found, by its absolute path, but never in a relative directory on
    /// `PATH`, an empty one included, which the system's lookup reads as the directory the process runs in. On Windows a
    /// bare name is found with [`projections_extractor_sdk::programs::WINDOWS_EXTENSIONS`].
    Trusted,
}

impl<'a> Finding<'a> {
    /// The directories a program is never found in, beside relative ones.
    pub(crate) fn excluded(self) -> &'a [&'a Path] {
        match self {
            Finding::Untrusted(excluded) => excluded,
            Finding::Trusted => &[],
        }
    }
}

/// Whether `program` is found on a search path rather than started as written: a name with no directory, and on
/// `windows` no drive (`C:tool`).
fn on_path(program: &str, windows: bool) -> bool {
    !program.is_empty() && !has_directory(program) && !(windows && program.contains(':'))
}

/// The program a process starts for `program`, which runs with the search path `path`, as `finding` allows
/// ([`Finding`]): a name without a directory is found on `path` ([`search`]) as an absolute path, failing, saying why,
/// when no such file is there, so the system's own lookup never runs. A path is as given.
pub(crate) fn located(program: &str, path: Option<&std::ffi::OsStr>, finding: Finding<'_>) -> std::io::Result<String> {
    located_on(program, path, finding, cfg!(windows))
}

/// [`located`] as `windows` would, or not.
fn located_on(program: &str, path: Option<&std::ffi::OsStr>, finding: Finding<'_>, windows: bool) -> std::io::Result<String> {
    if !on_path(program, windows) {
        return Ok(program.to_owned());
    }
    let path = path.unwrap_or_default();
    if let Some(found) = search(program, path, windows, Some(finding.excluded())) {
        // A path that isn't Unicode can't be kept as is in the argv; changing it could name another file.
        return found.into_os_string().into_string().map_err(|found| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!(
                    "{program} is at {}, a path the runner can't start a program from",
                    std::path::Path::new(&found).display()
                ),
            )
        });
    }
    // Why, from absolute directories alone, so it never depends on where the CLI itself runs: a relative one would be
    // read from there, not from where the command runs.
    let excluded_only = matches!(finding, Finding::Untrusted(_)) && search(program, path, windows, Some(&[])).is_some();
    let relative = std::env::split_paths(path).any(|directory| !directory.is_absolute());
    let message = match (excluded_only, relative) {
        (true, false) => format!(
            "{program} is on PATH only inside the examined repository or the directory it runs in, which the runner never starts a program from without --trust: install it elsewhere on PATH"
        ),
        (true, true) => format!(
            "{program} is on PATH only inside the examined repository or the directory it runs in, which the runner never starts a program from without --trust, and its relative directories were skipped: install it elsewhere on PATH, or name the directory by its absolute path"
        ),
        (false, true) => format!(
            "{program} isn't on PATH outside its relative directories, which the runner never searches: name the directory by its absolute path"
        ),
        (false, false) if windows && is_bare(program) => format!("{program} isn't on PATH, as {program}.com, .exe, .bat or .cmd"),
        (false, false) => format!("{program} isn't on PATH"),
    };
    Err(std::io::Error::new(std::io::ErrorKind::NotFound, message))
}

/// [`search`] for a program a process runs without `--trust`, on every platform: outside `excluded` and relative
/// directories, by its absolute path ([`Finding::Untrusted`]).
pub(crate) fn spawned(program: &str, path: &std::ffi::OsStr, excluded: &[&Path]) -> Option<PathBuf> {
    search(program, path, cfg!(windows), Some(excluded))
}

/// [`search`] for a program a trusted process runs ([`Finding::Trusted`]): outside relative directories, an empty one
/// included, by its absolute path; on Windows a bare name with its extension.
pub(crate) fn trusted(program: &str, path: &std::ffi::OsStr) -> Option<PathBuf> {
    search(program, path, cfg!(windows), Some(&[]))
}

/// `argv` as it runs when it is the runner's `own` program (its `git`, a container engine): on `windows`, a bare name
/// as the `.exe` it is installed as, so a batch file of the name, whose own commands the runner can't check, never
/// runs in its place. Any other as it is.
pub(in crate::runtime) fn own_program(argv: &[String], own: bool, windows: bool) -> std::borrow::Cow<'_, [String]> {
    match argv.first() {
        Some(program) if own && windows && is_bare(program) => std::iter::once(format!("{program}.exe"))
            .chain(argv[1..].iter().cloned())
            .collect::<Vec<_>>()
            .into(),
        _ => argv.into(),
    }
}

/// `argv` with its program [`located`] on the `PATH` of `environment`, as `finding` allows.
pub(in crate::runtime) fn found_bare<'a>(
    argv: &'a [String],
    environment: &std::collections::BTreeMap<String, String>,
    finding: Finding<'_>,
) -> std::io::Result<std::borrow::Cow<'a, [String]>> {
    resolve_bare(argv, environment, finding, cfg!(windows))
}

/// [`found_bare`] as `windows` would, or not.
fn resolve_bare<'a>(
    argv: &'a [String],
    environment: &std::collections::BTreeMap<String, String>,
    finding: Finding<'_>,
    windows: bool,
) -> std::io::Result<std::borrow::Cow<'a, [String]>> {
    let Some(program) = argv.first() else {
        return Ok(std::borrow::Cow::Borrowed(argv));
    };
    let path = projections_extractor_sdk::programs::path_of(environment, windows);
    let found = located_on(program, path.as_deref(), finding, windows)?;
    if found == *program {
        return Ok(std::borrow::Cow::Borrowed(argv));
    }
    Ok(std::iter::once(found).chain(argv[1..].iter().cloned()).collect::<Vec<_>>().into())
}

/// What a batch file (`.bat`, `.cmd`) runs with on Windows, beside `environment`: `NoDefaultCurrentDirectoryInExePath`,
/// so `cmd.exe` never searches the directory it runs in for the bare commands the batch file runs (an npm shim's
/// `node`), and its `PATH` without relative directories or one in `excluded`, so it never finds them in the repository
/// either. Nothing for any other program, or elsewhere.
pub(crate) fn batch_environment(
    program: &str,
    environment: &std::collections::BTreeMap<String, String>,
    excluded: &[&Path],
) -> Vec<(String, String)> {
    batch_environment_on(program, environment, excluded, cfg!(windows))
}

/// [`batch_environment`] as `windows` would, or not.
fn batch_environment_on(
    program: &str,
    environment: &std::collections::BTreeMap<String, String>,
    excluded: &[&Path],
    windows: bool,
) -> Vec<(String, String)> {
    if !(windows && is_batch(program)) {
        return Vec::new();
    }
    let mut kept = probe_path_on(environment, excluded, windows);
    kept.insert(0, ("NoDefaultCurrentDirectoryInExePath".to_owned(), "1".to_owned()));
    kept
}

/// The `PATH` a program started without trust (a version probe, a batch file) runs with, beside `environment`: without
/// relative directories or one in `excluded`, so the commands it runs by a bare name are never found in the repository
/// or where it runs.
pub(crate) fn probe_path(environment: &std::collections::BTreeMap<String, String>, excluded: &[&Path]) -> Vec<(String, String)> {
    probe_path_on(environment, excluded, cfg!(windows))
}

/// [`probe_path`] as `windows` would, or not.
pub(super) fn probe_path_on(
    environment: &std::collections::BTreeMap<String, String>,
    excluded: &[&Path],
    windows: bool,
) -> Vec<(String, String)> {
    let name = path_name(environment, windows);
    let path = projections_extractor_sdk::programs::path_of(environment, windows).unwrap_or_default();
    let kept = kept_directories(&path, excluded, windows);
    // A directory `PATH` can't hold (one with a `"` on Windows) leaves the program no search path rather than one that
    // may hold a directory it shouldn't search.
    let kept = match std::env::join_paths(kept) {
        Ok(kept) => kept.to_string_lossy().into_owned(),
        Err(_) => String::new(),
    };
    vec![(name, kept)]
}

/// Whether `program` runs as a batch file here: on Windows, one [`is_batch`] names. `projections doctor` and explore,
/// which run no repository code, never start one: what its own commands find isn't checked
/// ([`batch_environment`] keeps only directories outside the repository, not files they link into it).
pub(crate) fn runs_as_batch(program: &str) -> bool {
    cfg!(windows) && is_batch(program)
}

#[cfg(test)]
#[path = "program_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "checkout_tests.rs"]
mod checkout_tests;
