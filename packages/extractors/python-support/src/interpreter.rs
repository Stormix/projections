//! Which Python runs a built-in's program: the machine's, never one the examined repository controls, such as a script
//! named `python3` it puts on `PATH`, or a virtual environment it holds. Each launcher is resolved to the file it runs,
//! through `PATH` and symlinks, before it runs, and one inside the repository is passed over ([`resolve`]).

use anyhow::{Result, bail};
use std::path::{Path, PathBuf};

/// The launchers tried in order, as Python 3 is called on each platform: `python3` on macOS and Linux, `python` or the
/// `py -3` launcher on Windows.
pub const DEFAULT_LAUNCHERS: [&[&str]; 3] = [&["python3"], &["python"], &["py", "-3"]];

/// The first file named `program` on `path` outside `repositories` (canonical directories). One inside, or linking into
/// one, is passed over, so a virtual environment the repository holds never runs.
pub fn resolve(program: &str, path: Option<&str>, repositories: &[PathBuf]) -> Result<PathBuf> {
    resolve_from(program, path, repositories, &std::env::current_dir()?)
}

/// [`resolve`], with `path`'s relative directories found from `base`: the file is checked and returned as an absolute
/// path, so it is the one that runs from any directory, such as the project's.
fn resolve_from(program: &str, path: Option<&str>, repositories: &[PathBuf], base: &Path) -> Result<PathBuf> {
    let found = on_path(program, path, base);
    match found.iter().find(|file| !inside(file, repositories)) {
        Some(file) => Ok(file.clone()),
        None if found.is_empty() => bail!("{program} isn't on PATH"),
        None => bail!(
            "{program} is on PATH only inside the repository ({}), which controls what it runs",
            found[0].display()
        ),
    }
}

/// Whether `file`, as it is named, as its directory resolves through links (a checkout reached through a link to it,
/// whose virtual environment links its interpreter out of it) or as it resolves itself, is inside one of `repositories`.
fn inside(file: &Path, repositories: &[PathBuf]) -> bool {
    let canonical = file.canonicalize().unwrap_or_else(|_| file.to_path_buf());
    let directory = file
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .zip(file.file_name())
        .map(|(parent, name)| parent.join(name));
    [Some(file.to_path_buf()), directory, Some(canonical)]
        .iter()
        .flatten()
        .any(|file| repositories.iter().any(|repository| file.starts_with(repository)))
}

/// Every file named `program` (or, on Windows, `program.exe`) in the directories of `path`, in order, a relative
/// directory found from `base`.
fn on_path(program: &str, path: Option<&str>, base: &Path) -> Vec<PathBuf> {
    let mut names = vec![program.to_owned()];
    let executable = format!("{program}{}", std::env::consts::EXE_SUFFIX);
    if executable != program {
        names.push(executable);
    }
    let Some(path) = path else {
        return Vec::new();
    };
    std::env::split_paths(path)
        .map(|directory| base.join(directory))
        .flat_map(|directory| names.iter().map(move |name| directory.join(name)))
        .filter(|candidate| candidate.is_file() && runnable(candidate))
        .collect()
}

/// Whether `file` may run: on Unix, one of its execute bits is set, so a non-executable file of the name earlier on
/// `PATH` doesn't hide one that runs; elsewhere, any file.
fn runnable(file: &Path) -> bool {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.metadata().is_ok_and(|metadata| metadata.permissions().mode() & 0o111 != 0)
    }
    #[cfg(not(unix))]
    {
        let _ = file;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    /// A script at `file` that may run.
    fn script(file: &Path) {
        fs::write(file, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(file, fs::Permissions::from_mode(0o755)).unwrap();
        }
    }

    #[test]
    fn an_interpreter_inside_the_repository_is_passed_over() {
        let scratch = tempfile::tempdir().unwrap();
        let repository = scratch.path().join("repository");
        let tools = scratch.path().join("tools");
        fs::create_dir_all(repository.join("bin")).unwrap();
        fs::create_dir_all(&tools).unwrap();
        script(&repository.join("bin/python3"));
        script(&tools.join("python3"));
        let repositories = [repository.canonicalize().unwrap()];
        let path = std::env::join_paths([repository.join("bin"), tools.clone()]).unwrap();
        assert_eq!(resolve("python3", path.to_str(), &repositories).unwrap(), tools.join("python3"));
        let only = std::env::join_paths([repository.join("bin")]).unwrap();
        assert!(resolve("python3", only.to_str(), &repositories).is_err());
        assert!(resolve("python9", path.to_str(), &repositories).is_err());
        // A link outside the repository to an interpreter inside it is passed over too.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(repository.join("bin/python3"), tools.join("python")).unwrap();
            let outside = std::env::join_paths([tools.clone()]).unwrap();
            assert!(resolve("python", outside.to_str(), &repositories).is_err());
            // So is a virtual environment's interpreter, a link out to the machine's, in a checkout reached through a
            // link to it.
            fs::create_dir_all(repository.join(".venv/bin")).unwrap();
            std::os::unix::fs::symlink(tools.join("python3"), repository.join(".venv/bin/python3")).unwrap();
            std::os::unix::fs::symlink(&repository, scratch.path().join("alias")).unwrap();
            let aliased = std::env::join_paths([scratch.path().join("alias/.venv/bin")]).unwrap();
            assert!(resolve("python3", aliased.to_str(), &repositories).is_err());
        }
    }

    #[test]
    fn a_relative_path_entry_is_checked_and_run_as_the_absolute_file_it_names() {
        let scratch = tempfile::tempdir().unwrap();
        let caller = scratch.path().canonicalize().unwrap();
        let repository = caller.join("repository");
        fs::create_dir_all(repository.join("bin")).unwrap();
        fs::create_dir_all(caller.join("tools")).unwrap();
        script(&repository.join("bin/python3"));
        script(&caller.join("tools/python3"));
        let repositories = [repository.clone()];
        // From the caller's directory, `repository/bin` is inside the repository, and `tools` is the machine's.
        let inside = resolve_from("python3", Some("repository/bin"), &repositories, &caller);
        assert!(inside.is_err());
        let found = resolve_from("python3", Some("tools"), &repositories, &caller).unwrap();
        assert_eq!(found, caller.join("tools/python3"));
        // The project's `bin` is relative to the caller, not the project: it names nothing there.
        assert!(resolve_from("python3", Some("bin"), &repositories, &caller).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_file_that_cannot_run_earlier_on_path_is_passed_over() {
        let scratch = tempfile::tempdir().unwrap();
        let (first, second) = (scratch.path().join("first"), scratch.path().join("second"));
        fs::create_dir_all(&first).unwrap();
        fs::create_dir_all(&second).unwrap();
        fs::write(first.join("python3"), "not a program\n").unwrap();
        script(&second.join("python3"));
        let path = std::env::join_paths([&first, &second]).unwrap();
        assert_eq!(resolve("python3", path.to_str(), &[]).unwrap(), second.join("python3"));
    }
}
