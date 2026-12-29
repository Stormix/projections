//! Running a Java built-in's program with the machine's Java, for a built-in that runs none of the examined
//! repository's code and so needs no `--trust` (`jpa-schema`): [`run_machine_program`].
//!
//! The `java` that runs is the first on `PATH` outside the examined repository, as `go-support` finds the machine's Go
//! and `python-support` the machine's Python, never one the repository puts on `PATH`. It runs in a directory of its
//! own, never the repository's, with the extractor's base environment and none of its grants, so no `JAVA_TOOL_OPTIONS`,
//! `JDK_JAVA_OPTIONS` or `CLASSPATH` reaches it, and its `PATH` holds only the absolute directories outside the
//! repository, so the `git` the Java SDK reads a commit's objects with is never one the repository holds. The program
//! reads the revision's files as the runner lists them, through the Java SDK.

use crate::{Program, TOO_OLD, jar};
use anyhow::{Context as _, Result, bail};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Failure, Scratch, exported, fail, parse_json, take_warnings};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

/// The program that runs a built-in's jar, found on `PATH`.
pub const JAVA: &str = "java";

/// The file the program reads the revision's files from (`repository.files.file`), in the run's own directory.
const LISTING: &str = "files.json";

/// What the macOS `java` launcher says when no Java is installed.
const NO_RUNTIME: &str = "Unable to locate a Java Runtime";

/// The extraction `program` draws of the revision `cx` examines, run with the machine's Java (see the module's
/// documentation), the request on stdin and the revision's files listed for it: its warnings reported to `cx` and its
/// failure report read as its failure. Interim, until the Java extractors publish to Maven Central
/// (`.decisions/0102-built-ins-bundled-until-their-package-publishes.md`).
pub fn run_machine_program(cx: &Context, program: &Program) -> Result<Value> {
    let jar = jar(cx, program)?;
    let scratch = Scratch::temporary("java")?;
    let repository = repositories(cx);
    let (environment, path) = isolated(cx, &repository);
    let java = resolve(JAVA, path.as_deref(), &repository).map_err(|error| missing_java(program.id, &format!("{error:#}")))?;
    let listing = scratch.0.join(LISTING);
    std::fs::write(&listing, serde_json::to_vec(cx.repository_files()?)?)?;
    let mut request = cx.request().clone();
    request["repository"]["files"]["file"] = json!(listing.to_string_lossy());
    // The program writes its extraction to stdout, which this reads: the request's result file is this process's own.
    if let Some(fields) = request.as_object_mut() {
        fields.remove("result");
    }
    let output = cx
        .tool(java.to_string_lossy())
        .arg(format!("-Djava.io.tmpdir={}", scratch.0.display()))
        .arg("-jar")
        .arg(jar.to_string_lossy())
        .dir(&scratch.0)
        .stdin(serde_json::to_string(&request)?)
        .env_clear()
        .envs(environment)
        .skip_trust_check()
        .run_reporting()
        .map_err(|error| program_failure(program.id, &java, error))?;
    let mut value = parse_json(&output.stdout).with_context(|| format!("The {} program did not write an extraction", program.id))?;
    if let Some(object) = value.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
    }
    exported(value, program.schema)
}

/// The environment the program's Java runs in, the extractor's base environment without its grants, its `PATH` only
/// the absolute directories outside `repository`; and the `PATH` it was given, which `java` is found on.
fn isolated(cx: &Context, repository: &Repository) -> (BTreeMap<String, String>, Option<String>) {
    let mut environment = cx.environment(&[]);
    // Windows spells it `Path`, as it was received: one `PATH`, which the program's lookups read.
    let name = environment.keys().find(|name| name.eq_ignore_ascii_case("PATH")).cloned();
    let path = name.and_then(|name| environment.remove(&name));
    if let Some(kept) = path.as_deref().and_then(|path| outside(path, repository)) {
        environment.insert("PATH".into(), kept);
    }
    (environment, path)
}

/// `path` with only its absolute directories outside `repository`, and none whose `git` links into it.
fn outside(path: &str, repository: &Repository) -> Option<String> {
    let kept: Vec<PathBuf> = std::env::split_paths(path)
        .filter(|directory| directory.is_absolute() && !inside(directory, repository) && !runs_into(directory, repository))
        .collect();
    std::env::join_paths(kept).ok().map(|kept| kept.to_string_lossy().into_owned())
}

/// Whether `directory` holds a `git` that is the repository's: one linking into it, which the Java SDK would start to
/// read Git objects.
fn runs_into(directory: &Path, repository: &Repository) -> bool {
    on_path(GIT, directory.to_str()).iter().any(|git| inside(git, repository))
}

/// The program the Java SDK starts to read a commit from Git objects, found on the program's `PATH`.
const GIT: &str = "git";

/// The failure of a machine without a Java the program can run on, for `reason`.
fn missing_java(id: &str, reason: &str) -> anyhow::Error {
    fail(
        format!("{id} needs Java 17 or newer on PATH, which runs its program: install a JDK or JRE 17 or newer"),
        Some(Diagnostic::new(format!(
            "`{id}` runs its program with the machine's Java 17 or newer, outside the repository: {reason}"
        ))),
    )
}

/// Why `id`'s program, run by `java`, failed: the failure it reported; a `java` that can't be run, or is older than
/// Java 17, as the requirement it is; else that it failed, its error the first one, whose whole text is in the run's log.
fn program_failure(id: &str, java: &Path, error: anyhow::Error) -> anyhow::Error {
    if error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    let stderr = error
        .chain()
        .find_map(|cause| cause.downcast_ref::<Failure>())
        .map(|failure| String::from_utf8_lossy(&failure.stderr).into_owned())
        .unwrap_or_default();
    let java = java.display();
    if crate::missing(&error) || stderr.contains(NO_RUNTIME) {
        missing_java(id, &format!("{java} could not run"))
    } else if stderr.contains(TOO_OLD) {
        missing_java(id, &format!("{java} is older than Java 17"))
    } else {
        fail(
            format!("The {id} program failed: the run's log says why"),
            Some(Diagnostic::new(format!("{error:#}"))),
        )
    }
}

/// The examined repository, which no `java` or `git` inside runs: the directories holding it, canonical (its root and
/// the working checkout, where there are any on disk; the repository's working trees its Git directory names; and the
/// directory the extractor runs in, which is the repository's when a commit is read from Git objects), and its common
/// Git directory, which every working tree of it leads to: the request's, for a commit read from Git objects, else the
/// one the root's or checkout's `.git` leads to, so another working tree of an in-place checkout is the repository's
/// too. As `go-support` finds it.
fn repositories(cx: &Context) -> Repository {
    let repository = &cx.request()["repository"];
    let mut directories: Vec<PathBuf> = ["root", "checkout"]
        .iter()
        .filter_map(|key| repository[*key].as_str())
        .map(PathBuf::from)
        .collect();
    directories.extend(std::env::current_dir());
    Repository::of(directories, repository["git"]["directory"].as_str().map(PathBuf::from))
}

/// The `java` [`run_machine_program`] runs for a checkout at `directories` (its root and project), found on `path`: the
/// first outside the repository, so `projections doctor` and `explore` ask the same one its version, and never one the
/// repository holds.
pub fn machine_java(path: Option<&str>, directories: &[PathBuf]) -> Result<PathBuf> {
    resolve(JAVA, path, &Repository::of(directories.to_vec(), None))
}

/// The `PATH` [`run_machine_program`] gives its `java`, from `path`, for a checkout at `directories`: so whatever asks
/// that `java` its version runs it as the built-in does, with nothing the repository holds on its `PATH`.
pub fn machine_path(path: &str, directories: &[PathBuf]) -> Option<String> {
    outside(path, &Repository::of(directories.to_vec(), None))
}

/// What holds the examined repository: directories, canonical, and its common Git directory, canonical, when the
/// revision is read from Git objects.
struct Repository {
    directories: Vec<PathBuf>,
    common: Option<PathBuf>,
}

impl Repository {
    /// The repository holding `directories` (and every working tree of its Git directory) whose common Git directory is
    /// `common`, else the one their `.git` leads to.
    fn of(mut directories: Vec<PathBuf>, common: Option<PathBuf>) -> Self {
        let common = common.or_else(|| {
            directories
                .iter()
                .find_map(|directory| directory.ancestors().find_map(common_directory))
        });
        if let Some(common) = &common {
            directories.extend(working_trees(common));
        }
        Repository {
            directories: directories.iter().filter_map(|directory| directory.canonicalize().ok()).collect(),
            common: common.and_then(|common| common.canonicalize().ok()),
        }
    }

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

/// The first file named `program` on `path` outside `repository`, as an absolute path. One inside, or linking into
/// one, is passed over, so a `java` the repository holds never runs. Relative directories of `path` are passed over
/// too: the program runs in a directory of its own.
fn resolve(program: &str, path: Option<&str>, repository: &Repository) -> Result<PathBuf> {
    let found = on_path(program, path);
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

/// Every file named `program` (or, on Windows, `program.exe`) that may run in the absolute directories of `path`, in
/// order.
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

// The tests start scripts as `java`, which only Unix runs as they are.
#[cfg(all(test, unix))]
mod tests;
