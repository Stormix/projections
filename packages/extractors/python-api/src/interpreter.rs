//! Which interpreter parses the sources. It runs isolated and imports only its standard library, but the interpreter
//! itself must not be one the examined repository controls: a script named `python3`, or an interpreter whose
//! `pyvenv.cfg` points its standard library into the repository. So every interpreter is resolved to the file it
//! runs, through `PATH` and symlinks, before it runs, and one inside the repository is passed over or refused
//! ([`resolve`]). `projections doctor` and `explore` resolve the interpreter they ask for its version the same way.

pub use crate::constants::DEFAULT_LAUNCHERS;

use anyhow::{Result, bail};
use std::path::{Path, PathBuf};

/// The interpreter file `program` names: an absolute path as it is, or the first `program` in an absolute directory of
/// `path` outside the repository (a relative one names a directory from wherever the caller runs, which may be the
/// repository, so it is passed over). One inside `repositories` (canonical directories), or linking into one, is refused, and on `path` passed
/// over, so a virtual environment the repository holds never runs. A relative path with a separator
/// (`.venv/bin/python`) names a file inside the repository, so it is refused without looking.
pub fn resolve(program: &str, path: Option<&str>, repositories: &[PathBuf]) -> Result<PathBuf> {
    let named = Path::new(program);
    if named.is_absolute() {
        if inside(named, repositories) {
            bail!("{program} is inside the repository, which controls what it runs; name an interpreter outside it in inputs.python");
        }
        return Ok(named.to_path_buf());
    }
    if program.contains(['/', '\\']) {
        bail!(
            "{program} is a path inside the repository, which controls what it runs; name an interpreter on PATH (python3.12) or by its absolute path"
        );
    }
    let found = on_path(program, path);
    match found.iter().find(|file| !inside(file, repositories)) {
        Some(file) => Ok(file.clone()),
        None if found.is_empty() => bail!("{program} isn't on PATH"),
        None => bail!(
            "{program} is on PATH only inside the repository ({}), which controls what it runs; put another on PATH or name one in inputs.python",
            found[0].display()
        ),
    }
}

/// Whether `file`, as it is named or as it resolves through links, is inside one of `repositories`.
fn inside(file: &Path, repositories: &[PathBuf]) -> bool {
    let canonical = file.canonicalize().unwrap_or_else(|_| file.to_path_buf());
    [file, canonical.as_path()]
        .iter()
        .any(|file| repositories.iter().any(|repository| file.starts_with(repository)))
}

/// Every file named `program` (or, on Windows, `program.exe`) in the absolute directories of `path`, in order.
fn on_path(program: &str, path: Option<&str>) -> Vec<PathBuf> {
    let mut names = vec![program.to_owned()];
    let executable = format!("{program}{}", std::env::consts::EXE_SUFFIX);
    if executable != program {
        names.push(executable);
    }
    let Some(path) = path else {
        return Vec::new();
    };
    std::env::split_paths(path)
        .filter(|directory| directory.is_absolute())
        .flat_map(|directory| names.iter().map(move |name| directory.join(name)))
        .filter(|candidate| candidate.is_file())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn an_interpreter_inside_the_repository_is_refused_however_it_is_named() {
        let scratch = std::env::temp_dir().join(format!("python-public-api-interpreter-{}", std::process::id()));
        let repository = scratch.join("repository");
        let tools = scratch.join("tools");
        fs::create_dir_all(repository.join("bin")).unwrap();
        fs::create_dir_all(&tools).unwrap();
        fs::write(repository.join("bin/python3"), "#!/bin/sh\n").unwrap();
        fs::write(tools.join("python3"), "#!/bin/sh\n").unwrap();
        let repositories = [repository.canonicalize().unwrap()];
        let path = std::env::join_paths([repository.join("bin"), tools.clone()]).unwrap();
        let path = path.to_str();
        // On PATH, one in the repository is passed over; named by its absolute path or a relative one, it is refused.
        assert_eq!(resolve("python3", path, &repositories).unwrap(), tools.join("python3"));
        let only = std::env::join_paths([repository.join("bin")]).unwrap();
        assert!(resolve("python3", only.to_str(), &repositories).is_err());
        assert!(resolve(repository.join("bin/python3").to_str().unwrap(), None, &repositories).is_err());
        assert!(resolve("bin/python3", path, &repositories).is_err());
        // Outside it, it is found.
        let outside = std::env::join_paths([tools.clone()]).unwrap();
        assert_eq!(resolve("python3", outside.to_str(), &repositories).unwrap(), tools.join("python3"));
        assert!(resolve("python9", outside.to_str(), &repositories).is_err());
        // A relative directory on PATH, which names a directory from wherever the caller runs, is passed over, even
        // one that names the machine's from here.
        #[cfg(unix)]
        {
            let up = "../".repeat(std::env::current_dir().unwrap().components().count() - 1);
            let relative = format!(
                "{up}{}",
                tools.canonicalize().unwrap().display().to_string().trim_start_matches('/')
            );
            assert!(Path::new(&relative).join("python3").is_file());
            assert!(resolve("python3", Some(&relative), &repositories).is_err());
        }
        // A link outside the repository to an interpreter inside it is refused too.
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(repository.join("bin/python3"), tools.join("python")).unwrap();
            assert!(resolve("python", outside.to_str(), &repositories).is_err());
        }
        fs::remove_dir_all(&scratch).unwrap();
    }
}
