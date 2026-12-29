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

/// Whether `program` names a path with a directory in it, by this platform's separators (`.venv/bin/python`, or
/// `.venv\Scripts\python.exe` on Windows): one found from where it runs, not on `PATH`.
pub(in crate::runtime) fn has_directory(program: &str) -> bool {
    program.chars().any(std::path::is_separator)
}

/// The extensions a bare name is found with on Windows, in the order they're tried: `PATHEXT`'s usual order, pinned so
/// the inherited `PATHEXT` doesn't change which file runs. Batch files (`.bat`, `.cmd`), such as `elixir.bat` and
/// `npm.cmd`, run through Rust's own spawning, which escapes each argument for `cmd.exe`.
pub(in crate::runtime) const WINDOWS_EXTENSIONS: [&str; 4] = ["com", "exe", "bat", "cmd"];

/// Whether `program` is a bare name: one file name, with neither a directory, a drive (`C:tool`, drive-relative on
/// Windows) nor an extension (`elixir`, `npm`), which a search path finds, on Windows with one of
/// [`WINDOWS_EXTENSIONS`]. As Rust's own lookup reads it, any dot gives a name its extension, so `.cmd` has one.
pub(crate) fn is_bare(program: &str) -> bool {
    !program.is_empty() && !has_directory(program) && !program.contains([':', '.'])
}

/// The file `program` runs as from the search path `path`, if any: on `windows`, a bare name with each of
/// [`WINDOWS_EXTENSIONS`] in turn in each directory, and a name with an extension as it is; elsewhere, the name as it is.
/// On `windows`, a file Rust wouldn't start as found is passed over: one beside an `.exe` of its own name plus `.exe`
/// (`tool.cmd` beside `tool.cmd.exe`), which Rust tries first; elsewhere, so is a file without an execute bit, which the
/// system's lookup passes over too. With `excluded` (the examined repository and the
/// directory a process runs in), a relative directory of `path` is passed over, and so is a file that is, or whose
/// directory is, in one of `excluded`, as named or with its links resolved, or whose location can't be resolved; and
/// when one of `excluded` can't be resolved, nothing is found.
pub(in crate::runtime) fn search(program: &str, path: &std::ffi::OsStr, windows: bool, excluded: Option<&[&Path]>) -> Option<PathBuf> {
    let names: Vec<String> = if windows && is_bare(program) {
        WINDOWS_EXTENSIONS
            .iter()
            .map(|extension| format!("{program}.{extension}"))
            .collect()
    } else {
        vec![program.to_owned()]
    };
    let roots = match excluded {
        Some(excluded) => Some(roots(excluded)?),
        None => None,
    };
    std::env::split_paths(path)
        .filter(|directory| roots.is_none() || directory.is_absolute())
        .flat_map(|directory| names.iter().map(move |name| directory.join(name)))
        .find(|candidate| {
            candidate.is_file()
                && (windows || executable(candidate))
                && !(windows && shadowed(candidate))
                && roots
                    .as_ref()
                    .is_none_or(|roots| candidate.is_absolute() && outside(candidate, roots))
        })
}

/// Whether this process may start `file`, on Unix, as the system's lookup asks (`access(X_OK)`), so a file only another
/// user may run is passed over; elsewhere, always.
fn executable(file: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::ffi::OsStrExt;
        let Ok(name) = std::ffi::CString::new(file.as_os_str().as_bytes()) else {
            return false;
        };
        // SAFETY: `name` is a NUL-terminated path that outlives the call, which only reads it.
        file.is_file() && unsafe { libc::access(name.as_ptr(), libc::X_OK) } == 0
    }
    #[cfg(not(unix))]
    {
        let _ = file;
        true
    }
}

/// Whether `file`, found earlier, is still one the runner would start outside `excluded` without `--trust` ([`search`]):
/// an absolute path to a file Rust would start as it is, whose location is outside `excluded`.
pub(crate) fn admissible(file: &Path, excluded: &[&Path]) -> bool {
    file.is_absolute()
        && file.is_file()
        && executable(file)
        && !(cfg!(windows) && shadowed(file))
        && roots(excluded).is_some_and(|roots| outside(file, &roots))
}

/// Each of `excluded` as given and with its links resolved, so a path is matched however it's named; `None` when one
/// can't be resolved, so nothing is found rather than something in it.
fn roots(excluded: &[&Path]) -> Option<Vec<PathBuf>> {
    let mut roots = Vec::new();
    for root in excluded {
        roots.push(root.to_path_buf());
        roots.push(root.canonicalize().ok()?);
    }
    Some(roots)
}

/// Whether `file` and its directory, as named and with their links resolved, are all outside `roots`; a file or a
/// directory whose links can't be resolved isn't.
fn outside(file: &Path, roots: &[PathBuf]) -> bool {
    let (Some(directory), Ok(resolved)) = (file.parent(), file.canonicalize()) else {
        return false;
    };
    let Ok(resolved_directory) = directory.canonicalize() else {
        return false;
    };
    [file, directory, &resolved, &resolved_directory]
        .iter()
        .all(|path| !roots.iter().any(|root| within(path, root, cfg!(windows))))
}

/// Whether `path` is `root` or inside it, component by component: on `windows`, whose file names ignore case, without
/// regard to case, so `C:\REPO\bin` is inside `C:\repo`.
fn within(path: &Path, root: &Path, windows: bool) -> bool {
    if !windows {
        return path.starts_with(root);
    }
    let folded = |path: &Path| -> Vec<String> {
        path.components()
            .map(|component| component.as_os_str().to_string_lossy().to_lowercase())
            .collect()
    };
    let (path, root) = (folded(path), folded(root));
    path.len() >= root.len() && path[..root.len()] == root[..]
}

/// The directory a probe without trust runs in: the temporary directory, when it is outside every one of `excluded`
/// ([`away_from`]); `None`, to skip the probe, when it isn't, since a version manager reads its configuration there.
pub(crate) fn away(excluded: &[&Path]) -> Option<PathBuf> {
    away_from(std::env::temp_dir(), excluded)
}

/// [`away`] with `temporary` as the temporary directory.
pub(super) fn away_from(temporary: PathBuf, excluded: &[&Path]) -> Option<PathBuf> {
    beyond(&temporary, excluded).then_some(temporary)
}

/// Whether `directory`, as named and with its links resolved, is outside every one of `excluded`. Not when either
/// can't be resolved.
fn beyond(directory: &Path, excluded: &[&Path]) -> bool {
    let (Some(roots), Ok(resolved)) = (roots(excluded), directory.canonicalize()) else {
        return false;
    };
    [directory, resolved.as_path()]
        .iter()
        .all(|path| !roots.iter().any(|root| within(path, root, cfg!(windows))))
}

/// Whether Rust would start another file than `file`, an absolute path: for one that doesn't end in `.exe`, Rust first
/// tries the path with `.exe` appended, and takes it if anything is there (a directory or a dangling link too), when it
/// then fails to start.
fn shadowed(file: &Path) -> bool {
    let name = file.to_string_lossy();
    !name.to_ascii_lowercase().ends_with(".exe") && std::fs::symlink_metadata(format!("{name}.exe")).is_ok()
}

/// The search path an environment gives a process: its `PATH`, however Windows spells the name.
pub(in crate::runtime) fn path_of(environment: &std::collections::BTreeMap<String, String>) -> Option<std::ffi::OsString> {
    environment
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, path)| std::ffi::OsString::from(path))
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
    /// bare name is found with [`WINDOWS_EXTENSIONS`].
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
    let message = match (search(program, path, windows, None).is_some(), finding) {
        (true, Finding::Untrusted(_)) => format!(
            "{program} is on PATH only inside the examined repository, in the directory it runs in or in a relative directory, which the runner never starts a program from without --trust: install it elsewhere on PATH"
        ),
        (true, Finding::Trusted) => format!(
            "{program} is on PATH only in a relative directory, which the runner never starts a program from: name the directory by its absolute path"
        ),
        (false, _) if windows && is_bare(program) => format!("{program} isn't on PATH, as {program}.com, .exe, .bat or .cmd"),
        (false, _) => format!("{program} isn't on PATH"),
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
    let found = located_on(program, path_of(environment).as_deref(), finding, windows)?;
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
    let name = environment
        .keys()
        .find(|name| name.eq_ignore_ascii_case("PATH"))
        .cloned()
        .unwrap_or_else(|| "PATH".to_owned());
    let path = path_of(environment).unwrap_or_default();
    let kept: Vec<PathBuf> = match roots(excluded) {
        Some(roots) => std::env::split_paths(&path)
            .filter(|directory| {
                directory.is_absolute()
                    && directory.canonicalize().is_ok_and(|resolved| {
                        [directory.as_path(), resolved.as_path()]
                            .iter()
                            .all(|path| !roots.iter().any(|root| within(path, root, windows)))
                    })
            })
            .collect(),
        None => Vec::new(),
    };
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

/// Whether `program` is a batch file as Rust's spawning reads its name: ending in `.bat` or `.cmd`, in any case, a file
/// named only that (`.cmd`) too, with the trailing dots and spaces Windows drops from a file name (`tool.cmd.`) dropped
/// first.
fn is_batch(program: &str) -> bool {
    let trimmed = program.trim_end_matches(['.', ' ']).to_ascii_lowercase();
    trimmed.ends_with(".bat") || trimmed.ends_with(".cmd")
}

#[cfg(test)]
#[path = "program_tests.rs"]
mod tests;
