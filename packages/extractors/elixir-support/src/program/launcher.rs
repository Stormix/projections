//! Which Elixir runs a built-in's program: the machine's, never one the examined repository controls, such as a script
//! named `elixir` it puts on `PATH`. The launcher is resolved to the file it runs, through `PATH` and symlinks, before it
//! runs, and one inside the repository is passed over ([`resolve`]).

use anyhow::{Result, bail};
use std::path::{Path, PathBuf};

/// The first file named `program` on `path` outside `repositories` (canonical directories). One inside, or linking into
/// one, is passed over.
pub fn resolve(program: &str, path: Option<&str>, repositories: &[PathBuf]) -> Result<PathBuf> {
    resolve_from(program, path, repositories, &std::env::current_dir()?)
}

/// [`resolve`], with `path`'s relative directories found from `base`: the file is checked and returned as an absolute
/// path, so it is the one that runs from any directory.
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

/// The search path the machine's Elixir runs with: the directories, in `path`'s order, of the first file named each of
/// `programs` outside `repositories` ([`resolve`]), so each program the launcher scripts and the program run by name is
/// one checked here and no other directory of `path` is searched. A program found only inside has no directory on it.
/// Fails when, from those directories, another file of a program's name would run first: one linking into a repository
/// beside another program's.
pub fn search_path(programs: &[&str], path: Option<&str>, repositories: &[PathBuf]) -> Result<String> {
    search_path_from(programs, path, repositories, &std::env::current_dir()?)
}

/// [`search_path`], with `path`'s relative directories found from `base`.
fn search_path_from(programs: &[&str], path: Option<&str>, repositories: &[PathBuf], base: &Path) -> Result<String> {
    let resolved: Vec<(&str, PathBuf)> = programs
        .iter()
        .filter_map(|program| resolve_from(program, path, repositories, base).ok().map(|file| (*program, file)))
        .collect();
    let mut directories: Vec<PathBuf> = Vec::new();
    for directory in std::env::split_paths(path.unwrap_or_default()).map(|directory| base.join(directory)) {
        let holds = resolved.iter().any(|(_, file)| file.parent() == Some(directory.as_path()));
        if holds && !directories.contains(&directory) {
            directories.push(directory);
        }
    }
    let joined = std::env::join_paths(&directories)?
        .into_string()
        .map_err(|_| anyhow::anyhow!("a directory on PATH isn't UTF-8"))?;
    // Every program, found or not: one the repository holds beside another's mustn't run in its place.
    for program in programs {
        let first = on_path(program, Some(&joined), base).into_iter().next();
        let checked = resolved.iter().find(|(name, _)| name == program).map(|(_, file)| file);
        match (first, checked) {
            (None, None) => {}
            (Some(first), Some(file)) if first == *file => {}
            (Some(first), Some(file)) => bail!(
                "{} would run in place of {}, which is outside the repository: remove it from PATH",
                first.display(),
                file.display()
            ),
            (Some(first), None) => bail!(
                "{} would run as {program}, which is on PATH only inside the repository: remove it from PATH",
                first.display()
            ),
            (None, Some(file)) => bail!("{} isn't found from the directories kept on PATH", file.display()),
        }
    }
    Ok(joined)
}

/// Whether `file`, as it is named, as its directory resolves through links or as it resolves itself, is inside one of
/// `repositories`.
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

/// The extensions a program's name takes on Windows, in the order Windows tries them (`PATHEXT`, which the program runs
/// with, pinned to them): `elixir.bat` and `erl.exe` are found as `elixir.bat` and `erl.exe` run them.
pub const WINDOWS_EXTENSIONS: [&str; 4] = [".COM", ".EXE", ".BAT", ".CMD"];

/// The names `program` is found by: on Windows, with each of [`WINDOWS_EXTENSIONS`], in order; elsewhere, its own.
fn names(program: &str, windows: bool) -> Vec<String> {
    if windows {
        WINDOWS_EXTENSIONS
            .iter()
            .map(|extension| format!("{program}{}", extension.to_lowercase()))
            .collect()
    } else {
        vec![program.to_owned()]
    }
}

/// Every file of `program`'s [`names`] in the directories of `path`, in order (each directory's in the names' order), a
/// relative directory found from `base`.
fn on_path(program: &str, path: Option<&str>, base: &Path) -> Vec<PathBuf> {
    let names = names(program, cfg!(windows));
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

    /// A script named for `program` in `directory` that may run.
    fn script(directory: &Path, program: &str) -> PathBuf {
        let file = directory.join(if cfg!(windows) {
            format!("{program}.bat")
        } else {
            program.to_owned()
        });
        fs::write(&file, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&file, fs::Permissions::from_mode(0o755)).unwrap();
        }
        file
    }

    #[test]
    fn an_elixir_inside_the_repository_is_passed_over() {
        let scratch = tempfile::tempdir().unwrap();
        let repository = scratch.path().join("repository");
        let tools = scratch.path().join("tools");
        fs::create_dir_all(repository.join("bin")).unwrap();
        fs::create_dir_all(&tools).unwrap();
        script(&repository.join("bin"), "elixir");
        let machine = script(&tools, "elixir");
        let repositories = [repository.canonicalize().unwrap()];
        let path = std::env::join_paths([repository.join("bin"), tools.clone()]).unwrap();
        assert_eq!(resolve("elixir", path.to_str(), &repositories).unwrap(), machine);
        let only = std::env::join_paths([repository.join("bin")]).unwrap();
        assert!(resolve("elixir", only.to_str(), &repositories).is_err());
        assert!(resolve("elixir9", path.to_str(), &repositories).is_err());
        // A link outside the repository to an Elixir inside it is passed over too.
        #[cfg(unix)]
        {
            let elsewhere = scratch.path().join("elsewhere");
            fs::create_dir_all(&elsewhere).unwrap();
            std::os::unix::fs::symlink(repository.join("bin/elixir"), elsewhere.join("elixir")).unwrap();
            let outside = std::env::join_paths([elsewhere]).unwrap();
            assert!(resolve("elixir", outside.to_str(), &repositories).is_err());
        }
    }

    #[test]
    fn the_search_path_holds_only_the_directories_of_the_programs_found_outside_the_repository() {
        let scratch = tempfile::tempdir().unwrap();
        let base = scratch.path().canonicalize().unwrap();
        let repository = base.join("repository");
        let (erlang, git, other) = (base.join("erlang"), base.join("git"), base.join("other"));
        for directory in [repository.join("bin"), erlang.clone(), git.clone(), other.clone()] {
            fs::create_dir_all(directory).unwrap();
        }
        // The repository's `erl` comes first on PATH, and a directory with neither program is on it too.
        script(&repository.join("bin"), "erl");
        script(&erlang, "erl");
        script(&git, "git");
        script(&other, "make");
        let repositories = [repository.clone()];
        let path = std::env::join_paths([repository.join("bin"), other, git.clone(), erlang.clone()]).unwrap();
        let searched = search_path_from(&["erl", "git", "absent"], path.to_str(), &repositories, &base).unwrap();
        assert_eq!(searched, std::env::join_paths([git, erlang]).unwrap().into_string().unwrap());
        // Without a PATH, nothing is searched.
        assert_eq!(search_path_from(&["erl"], None, &repositories, &base).unwrap(), "");
    }

    #[cfg(unix)]
    #[test]
    fn the_search_path_fails_when_a_link_into_the_repository_would_run_first() {
        let scratch = tempfile::tempdir().unwrap();
        let base = scratch.path().canonicalize().unwrap();
        let repository = base.join("repository");
        let (shared, erlang) = (base.join("shared"), base.join("erlang"));
        for directory in [repository.join("bin"), shared.clone(), erlang.clone()] {
            fs::create_dir_all(directory).unwrap();
        }
        // `shared` holds the machine's `git` and a link to the repository's `erl`, which `erl` would find first.
        script(&shared, "git");
        script(&repository.join("bin"), "erl");
        std::os::unix::fs::symlink(repository.join("bin/erl"), shared.join("erl")).unwrap();
        script(&erlang, "erl");
        let path = std::env::join_paths([shared, erlang]).unwrap();
        let error = search_path_from(&["erl", "git"], path.to_str(), &[repository], &base).unwrap_err();
        assert!(format!("{error:#}").contains("would run in place of"), "{error:#}");
    }

    #[cfg(unix)]
    #[test]
    fn the_search_path_fails_when_a_link_into_the_repository_is_the_only_one_of_its_name() {
        let scratch = tempfile::tempdir().unwrap();
        let base = scratch.path().canonicalize().unwrap();
        let repository = base.join("repository");
        let shared = base.join("shared");
        for directory in [repository.join("bin"), shared.clone()] {
            fs::create_dir_all(directory).unwrap();
        }
        // `shared` holds the machine's `git` and a link to the repository's `erl`, and no other `erl` is on PATH.
        script(&shared, "git");
        script(&repository.join("bin"), "erl");
        std::os::unix::fs::symlink(repository.join("bin/erl"), shared.join("erl")).unwrap();
        let path = std::env::join_paths([shared]).unwrap();
        let error = search_path_from(&["erl", "git"], path.to_str(), &[repository], &base).unwrap_err();
        assert!(format!("{error:#}").contains("on PATH only inside the repository"), "{error:#}");
    }

    #[test]
    fn on_windows_a_program_is_found_with_each_extension_in_the_order_windows_tries_them() {
        assert_eq!(names("erl", true), ["erl.com", "erl.exe", "erl.bat", "erl.cmd"]);
        assert_eq!(names("erl", false), ["erl"]);
    }

    #[test]
    fn a_relative_path_entry_is_checked_and_run_as_the_absolute_file_it_names() {
        let scratch = tempfile::tempdir().unwrap();
        let caller = scratch.path().canonicalize().unwrap();
        let repository = caller.join("repository");
        fs::create_dir_all(repository.join("bin")).unwrap();
        fs::create_dir_all(caller.join("tools")).unwrap();
        script(&repository.join("bin"), "elixir");
        let machine = script(&caller.join("tools"), "elixir");
        let repositories = [repository.clone()];
        assert!(resolve_from("elixir", Some("repository/bin"), &repositories, &caller).is_err());
        assert_eq!(resolve_from("elixir", Some("tools"), &repositories, &caller).unwrap(), machine);
    }
}
