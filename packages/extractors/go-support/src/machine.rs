//! Running a Go SDK module program with the machine's Go, for a built-in that runs none of the examined repository's
//! code and so needs no `--trust` (`go-orm-schema`): [`run_machine_program`].
//!
//! The `go` that runs is the first on `PATH` outside the examined repository, as `python-support` finds the machine's
//! Python, never one the repository puts on `PATH`. It runs in the Go SDK module's directory, never the repository's, in
//! an environment of its own: the extractor's base environment without its grants or any of the user's Go settings, a
//! workspace, toolchain switching, `GOFLAGS` and the user's `go env -w` file turned off, no proxy, checksum database or
//! cgo, and a private `GOPATH` and temporary directory. The module uses only the Go standard library, so it builds with
//! nothing fetched. The program reads the revision's files as the runner lists them, through the Go SDK, and its `PATH`
//! holds only the machine's `git`, found outside the repository as its `go` is.

use crate::{HELPER_ASSET, MINIMUM_GO, go_version};
use anyhow::{Context as _, Result, bail};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Scratch, fail, numbers, take_warnings};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The program that runs a built-in's Go program, found on `PATH`.
pub const GO: &str = "go";

/// The program that reads a commit from Git objects, which the built-in's program runs.
const GIT: &str = "git";

/// The file the program reads the revision's files from (`repository.files.file`), in the run's own directory.
const LISTING: &str = "files.json";

/// The variables the program's Go gets whatever the extractor's environment holds: Go reads no workspace, never
/// switches toolchains, takes no flags or settings from the user's configuration, fetches nothing and builds without C.
const ISOLATION: [(&str, &str); 8] = [
    ("GOWORK", "off"),
    ("GOTOOLCHAIN", "local"),
    ("GOFLAGS", ""),
    ("GOENV", "off"),
    ("GOPROXY", "off"),
    ("GOSUMDB", "off"),
    ("GONOSUMDB", ""),
    ("CGO_ENABLED", "0"),
];

/// The extraction the Go SDK module's program `package` (`./cmd/<id>`) writes for the revision `cx` examines, run with
/// the machine's Go, isolated (see the module's documentation), the request on stdin and the revision's files listed for
/// it: its warnings reported to `cx` and its failure report read as its failure.
pub fn run_machine_program(cx: &Context, package: &str) -> Result<Value> {
    let extractor = cx.extractor();
    let helper = cx.helper(HELPER_ASSET, Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("sdk-go"))?;
    if !helper.join("go.mod").is_file() || !helper.join(package).is_dir() {
        return Err(fail(
            "This installation of Projections lacks the Go SDK module the extractor runs: install Projections again",
            Some(Diagnostic::new(format!(
                "`{extractor}` requires the installed Go SDK module (`go.mod` and `{package}`)"
            ))),
        ));
    }
    let scratch = Scratch::temporary("go")?;
    let mut environment = isolated(cx, &scratch.0);
    let go = machine_go(cx, extractor, &helper, &environment)?;
    // The program runs only `git`, to read a commit from Git objects: its PATH is the directory of the machine's, found
    // as its Go is, so a `git` the repository holds never runs.
    let git = resolve(GIT, environment.get("PATH").map(String::as_str), &repositories(cx)).ok();
    let path = git
        .as_deref()
        .and_then(Path::parent)
        .map(|directory| directory.to_string_lossy().into_owned());
    environment.insert("PATH".into(), path.unwrap_or_default());
    let listing = scratch.0.join(LISTING);
    std::fs::write(&listing, serde_json::to_vec(cx.repository_files()?)?)?;
    let mut request = cx.request().clone();
    request["repository"]["files"]["file"] = json!(listing.to_string_lossy());
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let output = cx
        .tool(go.to_string_lossy())
        .args(["run", "-mod=mod", "-buildvcs=false", package])
        .dir(&helper)
        .stdin(serde_json::to_string(&request)?)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| program_failure(extractor, error))?;
    let mut value: Value =
        serde_json::from_str(&output.stdout).with_context(|| format!("The {extractor} program did not write an extraction"))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    // The Go SDK's writer wrote its exact numbers, which this extractor's own writer writes again.
    numbers::read_written(&mut value);
    Ok(value)
}

/// The environment the program's Go runs in: the extractor's base environment (with the build and module caches the
/// runner gives every extractor, `GOCACHE` and `GOMODCACHE`) without any other Go variable, then [`ISOLATION`], a
/// private `GOPATH` and `GOTMPDIR` in `scratch`, and, without the runner's, private caches there too.
fn isolated(cx: &Context, scratch: &Path) -> BTreeMap<String, String> {
    let mut environment = cx.environment(&[]);
    // Windows spells it `Path`, as it was received: one `PATH`, which both lookups here read.
    if let Some(name) = environment.keys().find(|name| name.eq_ignore_ascii_case("PATH")).cloned()
        && let Some(path) = environment.remove(&name)
    {
        environment.insert("PATH".into(), path);
    }
    environment.retain(|name, _| !name.starts_with("GO") || ["GOCACHE", "GOMODCACHE"].contains(&name.as_str()));
    let private = |name: &str| scratch.join(name).to_string_lossy().into_owned();
    environment.entry("GOCACHE".into()).or_insert_with(|| private("cache"));
    environment.entry("GOMODCACHE".into()).or_insert_with(|| private("mod"));
    environment.insert("GOPATH".into(), private("path"));
    environment.insert("GOTMPDIR".into(), scratch.to_string_lossy().into_owned());
    environment.extend(ISOLATION.map(|(name, value)| (name.to_owned(), value.to_owned())));
    environment
}

/// The machine's Go, at least [`MINIMUM_GO`]: the first `go` on `PATH` outside the examined repository, which says its
/// version in `environment`, run in the module's directory, `helper`.
fn machine_go(cx: &Context, extractor: &str, helper: &Path, environment: &BTreeMap<String, String>) -> Result<PathBuf> {
    let (major, minor) = MINIMUM_GO;
    let missing = |reason: String| {
        fail(
            format!("{extractor} needs Go {major}.{minor} or newer on PATH, which runs its program: install Go"),
            Some(Diagnostic::new(format!(
                "`{extractor}` runs its program with the machine's Go {major}.{minor} or newer, outside the repository: {reason}"
            ))),
        )
    };
    let go = resolve(GO, environment.get("PATH").map(String::as_str), &repositories(cx)).map_err(|error| missing(format!("{error:#}")))?;
    let output = cx
        .tool(go.to_string_lossy())
        .args(["env", "GOVERSION"])
        .dir(helper)
        .env_clear()
        .envs(environment.clone())
        .skip_trust_check()
        .run_reporting()
        .map_err(|_| missing(format!("{} didn't run", go.display())))?;
    match go_version(&output.stdout) {
        Some(found) if found >= MINIMUM_GO => Ok(go),
        Some((found_major, found_minor)) => Err(missing(format!("{} is Go {found_major}.{found_minor}", go.display()))),
        None => Err(missing(format!("{} didn't say its version", go.display()))),
    }
}

/// The examined repository, which no `go` or `git` inside runs ([`resolve`]): the directories holding it, canonical
/// (its root and the working checkout, where there are any on disk; with a commit read from Git objects, which has
/// neither, the repository's working trees its Git directory names; and the directory the extractor runs in, which is the
/// repository's in that mode), and in that mode its common Git directory, which every working tree of it leads to.
fn repositories(cx: &Context) -> Repository {
    let repository = &cx.request()["repository"];
    let mut directories: Vec<PathBuf> = ["root", "checkout"]
        .iter()
        .filter_map(|key| repository[*key].as_str())
        .map(PathBuf::from)
        .collect();
    let common = repository["git"]["directory"].as_str().map(PathBuf::from);
    if let Some(common) = &common {
        directories.extend(working_trees(common));
    }
    directories.extend(std::env::current_dir());
    Repository {
        directories: directories.iter().filter_map(|directory| directory.canonicalize().ok()).collect(),
        common: common.and_then(|common| common.canonicalize().ok()),
    }
}

/// What holds the examined repository: directories, canonical, and its common Git directory, canonical, when the
/// revision is read from Git objects.
struct Repository {
    directories: Vec<PathBuf>,
    common: Option<PathBuf>,
}

impl Repository {
    /// Whether `file` (as named, or resolved) is in one of its directories, or in a working tree of its Git
    /// directory: one of the file's directories holds a `.git` that leads there, whatever the working tree is called
    /// or wherever its Git directory is kept.
    fn holds(&self, file: &Path) -> bool {
        if self.directories.iter().any(|directory| file.starts_with(directory)) {
            return true;
        }
        let Some(common) = &self.common else {
            return false;
        };
        file.ancestors()
            .skip(1)
            .any(|directory| common_directory(directory).is_some_and(|found| found == *common))
    }
}

/// The common Git directory, canonical, that `directory`'s `.git` leads to, if it has one: the directory itself, or
/// the one a `gitdir:` file names, and then the one its `commondir` names, for a linked working tree.
fn common_directory(directory: &Path) -> Option<PathBuf> {
    let dot_git = directory.join(".git");
    let git_directory = if dot_git.is_dir() {
        dot_git
    } else {
        let text = std::fs::read_to_string(&dot_git).ok()?;
        directory.join(text.trim().strip_prefix("gitdir:")?.trim())
    };
    let common = match std::fs::read_to_string(git_directory.join("commondir")) {
        Ok(text) => git_directory.join(text.trim()),
        Err(_) => git_directory,
    };
    common.canonicalize().ok()
}

/// The working trees of the repository whose common Git directory is `common`: the main one, which holds it as its
/// `.git`, and each linked one, whose `.git` file its `worktrees/<name>/gitdir` names.
fn working_trees(common: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    if common.file_name().is_some_and(|name| name == ".git")
        && let Some(main) = common.parent()
    {
        found.push(main.to_path_buf());
    }
    let linked = std::fs::read_dir(common.join("worktrees")).into_iter().flatten().flatten();
    for entry in linked {
        if let Ok(gitdir) = std::fs::read_to_string(entry.path().join("gitdir"))
            && let Some(tree) = Path::new(gitdir.trim()).parent()
        {
            found.push(tree.to_path_buf());
        }
    }
    found
}

/// Why `extractor`'s program failed: the failure it reported, else that it failed, its error the first one, whose whole
/// text is in the run's log.
fn program_failure(extractor: &str, error: anyhow::Error) -> anyhow::Error {
    if error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    fail(
        format!("The {extractor} program failed: the run's log says why"),
        Some(Diagnostic::new(format!("{error:#}"))),
    )
}

/// The first file named `program` on `path` outside `repository`, as an absolute path. One
/// inside, or linking into one, is passed over, so a `go` the repository holds never runs. As `python-support` resolves
/// the machine's Python.
fn resolve(program: &str, path: Option<&str>, repository: &Repository) -> Result<PathBuf> {
    resolve_from(program, path, repository, &std::env::current_dir()?)
}

/// [`resolve`], with `path`'s relative directories found from `base`.
fn resolve_from(program: &str, path: Option<&str>, repository: &Repository, base: &Path) -> Result<PathBuf> {
    let found = on_path(program, path, base);
    match found.iter().find(|file| !inside(file, repository)) {
        Some(file) => Ok(file.clone()),
        None if found.is_empty() => bail!("{program} isn't on PATH"),
        None => bail!(
            "{program} is on PATH only inside the repository ({}), which controls what it runs",
            found[0].display()
        ),
    }
}

/// Whether `file`, as it is named, as its directory resolves through links or as it resolves itself, is in
/// `repository`.
fn inside(file: &Path, repository: &Repository) -> bool {
    let canonical = file.canonicalize().unwrap_or_else(|_| file.to_path_buf());
    let directory = file
        .parent()
        .and_then(|parent| parent.canonicalize().ok())
        .zip(file.file_name())
        .map(|(parent, name)| parent.join(name));
    [Some(file.to_path_buf()), directory, Some(canonical)]
        .iter()
        .flatten()
        .any(|file| repository.holds(file))
}

/// Every file named `program` (or, on Windows, `program.exe`) that may run in the directories of `path`, in order, a
/// relative directory found from `base`.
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

/// Whether `file` may run: on Unix, one of its execute bits is set; elsewhere, any file.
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
    fn a_commits_working_trees_are_the_main_and_each_linked_one() {
        let scratch = Scratch::temporary("go-trees").unwrap();
        let common = scratch.0.join("main/.git");
        let linked = scratch.0.join("feature");
        fs::create_dir_all(common.join("worktrees/feature")).unwrap();
        fs::create_dir_all(&linked).unwrap();
        fs::write(
            common.join("worktrees/feature/gitdir"),
            format!("{}\n", linked.join(".git").display()),
        )
        .unwrap();
        assert_eq!(working_trees(&common), [scratch.0.join("main"), linked]);
        // A bare repository has no main working tree.
        assert_eq!(working_trees(&scratch.0.join("bare.git")), Vec::<PathBuf>::new());
    }

    #[test]
    fn every_working_tree_of_a_separate_git_directory_is_the_repositorys() {
        let scratch = Scratch::temporary("go-separate").unwrap();
        let base = scratch.0.canonicalize().unwrap();
        // A Git directory kept apart from its main checkout, and a linked working tree of it.
        let store = base.join("store.git");
        fs::create_dir_all(store.join("worktrees/linked")).unwrap();
        fs::write(store.join("worktrees/linked/commondir"), "../..\n").unwrap();
        for (tree, gitdir) in [("checkout", store.clone()), ("linked", store.join("worktrees/linked"))] {
            fs::create_dir_all(base.join(tree)).unwrap();
            fs::write(base.join(tree).join(".git"), format!("gitdir: {}\n", gitdir.display())).unwrap();
        }
        for directory in ["checkout/bin", "checkout/app/bin", "linked/bin", "elsewhere"] {
            fs::create_dir_all(base.join(directory)).unwrap();
            script(&base.join(directory).join("go"));
        }
        let repository = Repository {
            directories: vec![],
            common: Some(store.canonicalize().unwrap()),
        };
        // The main checkout, a nested project in it and the linked working tree hold the repository's `go`.
        for directory in ["checkout/bin", "checkout/app/bin", "linked/bin"] {
            assert!(inside(&base.join(directory).join("go"), &repository), "{directory}");
        }
        assert!(!inside(&base.join("elsewhere/go"), &repository));
        let path = std::env::join_paths([base.join("checkout/bin"), base.join("linked/bin"), base.join("elsewhere")]).unwrap();
        assert_eq!(
            resolve_from("go", path.to_str(), &repository, &base).unwrap(),
            base.join("elsewhere/go")
        );
    }

    #[test]
    fn a_go_inside_the_repository_is_passed_over() {
        let scratch = Scratch::temporary("go-resolve").unwrap();
        let base = scratch.0.canonicalize().unwrap();
        let repository = base.join("repository");
        let tools = base.join("tools");
        fs::create_dir_all(repository.join("bin")).unwrap();
        fs::create_dir_all(&tools).unwrap();
        script(&repository.join("bin/go"));
        script(&tools.join("go"));
        let repositories = Repository {
            directories: vec![repository.clone()],
            common: None,
        };
        let path = std::env::join_paths([repository.join("bin"), tools.clone()]).unwrap();
        assert_eq!(resolve_from("go", path.to_str(), &repositories, &base).unwrap(), tools.join("go"));
        let only = std::env::join_paths([repository.join("bin")]).unwrap();
        let error = resolve_from("go", only.to_str(), &repositories, &base).unwrap_err();
        assert!(format!("{error}").contains("only inside the repository"), "{error}");
        // A relative entry is found from the caller's directory, never the repository's.
        assert!(resolve_from("go", Some("bin"), &repositories, &base).is_err());
        // A link outside the repository to a `go` inside it is passed over too.
        #[cfg(unix)]
        {
            let links = base.join("links");
            fs::create_dir_all(&links).unwrap();
            std::os::unix::fs::symlink(repository.join("bin/go"), links.join("go")).unwrap();
            let linked = std::env::join_paths([links]).unwrap();
            assert!(resolve_from("go", linked.to_str(), &repositories, &base).is_err());
        }
    }
}
