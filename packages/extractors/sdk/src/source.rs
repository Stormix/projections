//! How an extractor reads the examined revision: a directory on disk, or Git's
//! object store with nothing on disk.
//!
//! The runner chooses (`repository.mode` in the request). A directory is either
//! a temporary materialization (every file under it belongs to the revision) or
//! a checkout (the user's working tree, read in place, or a workspace), whose
//! revision is what Git lists: tracked and untracked files that aren't ignored.
//! Git objects are read with one `git cat-file --batch` process, on demand.
//! A declared scope narrows the files and refuses reads outside it.

use crate::paths::{path, read_beneath, repository_files, repository_path};
use anyhow::{Context as _, Result, anyhow, bail, ensure};
use std::collections::BTreeMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::Mutex;

/// One file of the examined revision.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FileEntry {
    /// A symbolic link (its size is its target's length).
    pub symlink: bool,
    /// Its size in bytes.
    pub size: u64,
}

/// Where the examined revision's bytes come from.
pub(crate) enum Reader {
    /// Files under a root. `listed` is true for a checkout, whose revision is
    /// what Git lists there; false for a materialization, which holds only the
    /// revision.
    Directory { root: PathBuf, listed: bool },
    /// Git's object store: the tree and its blobs, nothing on disk.
    Objects(Box<GitObjects>),
}

pub(crate) struct GitObjects {
    directory: PathBuf,
    tree: String,
    /// Each file's mode and blob, listed without sizes: in a partial clone, Git would fetch every blob it lacks, one
    /// request at a time, to size it, however few of them the extractor reads.
    entries: BTreeMap<String, (String, String)>,
    batch: Mutex<Option<Batch>>,
    /// The sizes looked up so far ([`GitObjects::size`]), on a `git cat-file --batch-check` of their own.
    sizes: Mutex<(Option<Batch>, BTreeMap<String, u64>)>,
}

struct Batch {
    child: Child,
    input: ChildStdin,
    output: BufReader<ChildStdout>,
}

impl Drop for Batch {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Git, configured as the runner configures it: no system or global
/// configuration, hooks, filesystem monitor or replacement objects. It is the
/// machine's Git, found as a program run without trust is ([`git_program`]).
pub(crate) fn git(directory: Option<&Path>, cwd: Option<&Path>, args: &[&str]) -> Result<Command> {
    let mut command = Command::new(git_program(directory, cwd)?);
    if let Some(directory) = directory {
        command.arg("--git-dir").arg(directory);
    }
    command
        .args(["--no-pager", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"])
        .args(args)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", if cfg!(windows) { "NUL" } else { "/dev/null" })
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .stderr(Stdio::piped());
    if let Some(cwd) = cwd {
        command.current_dir(cwd);
    }
    Ok(command)
}

/// The Git an extractor reads the revision with, on this process's `PATH`: never one the examined repository holds, as
/// the runner finds the programs it starts without trust ([`crate::programs::search`]). Never in a relative or empty
/// `PATH` entry, the Git directory `directory`, the directory Git runs in (`cwd`), this process's, or the checkout
/// each of those is in ([`crate::programs::enclosing_checkout`]); by its absolute path; and on Windows only as `git.exe`,
/// never a batch file of the name.
fn git_program(directory: Option<&Path>, cwd: Option<&Path>) -> Result<PathBuf> {
    git_program_on(directory, cwd, &std::env::var_os("PATH").unwrap_or_default(), cfg!(windows))
}

/// [`git_program`] on the search path `path`, as `windows` would, or not.
fn git_program_on(directory: Option<&Path>, cwd: Option<&Path>, path: &std::ffi::OsStr, windows: bool) -> Result<PathBuf> {
    let here = std::env::current_dir().ok();
    let places: Vec<&Path> = [directory, cwd, here.as_deref()].into_iter().flatten().collect();
    let checkouts: Vec<PathBuf> = places.iter().map(|place| crate::programs::enclosing_checkout(place)).collect();
    let excluded: Vec<&Path> = places.iter().copied().chain(checkouts.iter().map(PathBuf::as_path)).collect();
    let name = if windows { "git.exe" } else { "git" };
    crate::programs::search(name, path, windows, Some(&excluded)).with_context(|| {
        "Could not start git, which reading the revision needs: there is no git on PATH outside the repository and the directory it runs in"
    })
}

/// What `command` wrote to stdout. When Git fails, its error is a [`crate::Failure`], so what Git wrote stays in the
/// run's log and out of the failure the extractor reports ([`crate::Failed::of`]); its stdout, the listing it was
/// asked for, is left out.
fn git_output(mut command: Command) -> Result<Vec<u8>> {
    let output = command
        .stdout(Stdio::piped())
        .output()
        .context("Could not start git, which reading the revision needs")?;
    if !output.status.success() {
        return Err(crate::Failure {
            message: crate::process::ending::ended("git", output.status),
            stdout: Vec::new(),
            stderr: output.stderr,
        }
        .into());
    }
    Ok(output.stdout)
}

impl GitObjects {
    pub(crate) fn open(directory: &Path, tree: &str) -> Result<Self> {
        ensure!(
            tree.len() >= 40 && tree.bytes().all(|byte| byte.is_ascii_hexdigit()),
            "repository.git.tree must be a Git object ID"
        );
        let listing = git_output(git(Some(directory), None, &["ls-tree", "-r", "-z", "--full-tree", tree])?)?;
        let mut entries = BTreeMap::new();
        for line in std::str::from_utf8(&listing)
            .context("Git tree paths are not UTF-8")?
            .split('\0')
            .filter(|line| !line.is_empty())
        {
            let (record, name) = line.split_once('\t').context("Invalid Git tree entry")?;
            let parts: Vec<_> = record.split_whitespace().collect();
            ensure!(parts.len() == 3, "Invalid Git tree entry");
            // Submodule gitlinks and other special entries are not files. Nor, on
            // Windows, is a name it can't write: the runner skips those everywhere.
            if parts[1] != "blob"
                || !["100644", "100755", "120000"].contains(&parts[0])
                || (cfg!(windows) && crate::windows_reason(name).is_some())
            {
                continue;
            }
            entries.insert(name.to_owned(), (parts[0].to_owned(), parts[2].to_owned()));
        }
        Ok(Self {
            directory: directory.to_path_buf(),
            tree: tree.to_owned(),
            entries,
            batch: Mutex::new(None),
            sizes: Mutex::new((None, BTreeMap::new())),
        })
    }

    /// A `git cat-file` reading object IDs from its standard input, one per line.
    fn start(&self, mode: &str) -> Result<Batch> {
        let mut child = git(Some(&self.directory), None, &["cat-file", mode])?
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .context("Could not start git, which reading the revision needs")?;
        let input = child.stdin.take().context("git stdin")?;
        let output = BufReader::new(child.stdout.take().context("git stdout")?);
        Ok(Batch { child, input, output })
    }

    /// The size of blob `object`, looked up when first asked for: only files the extractor reads within its scope
    /// are, and those a partial clone lacks the runner has fetched.
    fn size(&self, object: &str) -> Result<u64> {
        let mut guard = self.sizes.lock().map_err(|_| anyhow!("Git reader lock"))?;
        let (batch, sizes) = &mut *guard;
        if let Some(size) = sizes.get(object) {
            return Ok(*size);
        }
        if batch.is_none() {
            *batch = Some(self.start("--batch-check")?);
        }
        let batch = batch.as_mut().expect("batch");
        writeln!(batch.input, "{object}")?;
        batch.input.flush()?;
        let mut header = String::new();
        batch.output.read_line(&mut header)?;
        let parts: Vec<_> = header.split_whitespace().collect();
        ensure!(
            parts.len() == 3 && parts[0] == object && parts[1] == "blob",
            "Git object {object} is missing from the tree {}",
            self.tree
        );
        let size = parts[2].parse()?;
        sizes.insert(object.to_owned(), size);
        Ok(size)
    }

    fn files(&self) -> Vec<String> {
        self.entries.keys().cloned().collect()
    }

    fn blob(&self, object: &str, maximum: usize) -> Result<Vec<u8>> {
        let mut guard = self.batch.lock().map_err(|_| anyhow!("Git reader lock"))?;
        if guard.is_none() {
            *guard = Some(self.start("--batch")?);
        }
        let batch = guard.as_mut().expect("batch");
        writeln!(batch.input, "{object}")?;
        batch.input.flush()?;
        let mut header = String::new();
        batch.output.read_line(&mut header)?;
        let parts: Vec<_> = header.split_whitespace().collect();
        ensure!(
            parts.len() == 3 && parts[0] == object && parts[1] == "blob",
            "Git object {object} is missing from the tree {}",
            self.tree
        );
        let size: usize = parts[2].parse()?;
        if size > maximum {
            // Consume it, so the next read stays in step.
            std::io::copy(&mut (&mut batch.output).take(size as u64 + 1), &mut std::io::sink())?;
            bail!("exceeds {maximum} bytes");
        }
        let mut bytes = vec![0; size + 1];
        batch.output.read_exact(&mut bytes)?;
        ensure!(bytes.pop() == Some(b'\n'), "Truncated Git object {object}");
        Ok(bytes)
    }
}

/// Files a checkout's Git lists: tracked and untracked, not ignored, present
/// as regular files or symlinks.
fn checkout_files(root: &Path) -> Result<Vec<String>> {
    let listing = git_output(git(
        None,
        Some(root),
        &["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    )?)?;
    let mut files: Vec<String> = std::str::from_utf8(&listing)
        .context("Repository paths are not UTF-8")?
        .split('\0')
        .filter(|name| !name.is_empty() && !name.ends_with('/'))
        // Reads check every path segment for symlinks; listing needs only the entry.
        .filter(|name| std::fs::symlink_metadata(root.join(name)).is_ok_and(|stat| stat.is_file() || stat.file_type().is_symlink()))
        .map(str::to_owned)
        .collect();
    files.sort();
    files.dedup();
    Ok(files)
}

impl Reader {
    pub(crate) fn root(&self) -> Option<&Path> {
        match self {
            Self::Directory { root, .. } => Some(root),
            Self::Objects(_) => None,
        }
    }

    /// The revision's files, sorted by bytes, before the scope applies.
    pub(crate) fn list(&self) -> Result<Vec<String>> {
        match self {
            Self::Directory { root, listed: false } => repository_files(root),
            Self::Directory { root, listed: true } => checkout_files(root),
            Self::Objects(objects) => Ok(objects.files()),
        }
    }

    pub(crate) fn entry(&self, relative: &str) -> Result<FileEntry> {
        match self {
            Self::Directory { root, .. } => {
                let stat = std::fs::symlink_metadata(path(root, relative, true, false)?)?;
                ensure!(stat.is_file() || stat.file_type().is_symlink(), "Not a file: {relative}");
                Ok(FileEntry {
                    symlink: stat.file_type().is_symlink(),
                    size: stat.len(),
                })
            }
            Self::Objects(objects) => {
                let (mode, object) = objects
                    .entries
                    .get(relative)
                    .with_context(|| format!("Cannot access extractor input {relative}"))?;
                Ok(FileEntry {
                    symlink: mode == "120000",
                    size: objects
                        .size(object)
                        .with_context(|| format!("Cannot access extractor input {relative}"))?,
                })
            }
        }
    }

    pub(crate) fn read(&self, relative: &str, maximum: usize) -> Result<Vec<u8>> {
        match self {
            Self::Directory { root, .. } => {
                path(root, relative, false, false)?;
                read_beneath(root, relative, maximum)
            }
            Self::Objects(objects) => {
                let (mode, object) = objects
                    .entries
                    .get(relative)
                    .with_context(|| format!("Cannot open extractor input {relative}"))?;
                if mode == "120000" {
                    bail!("Not a regular file: {relative}");
                }
                objects
                    .blob(object, maximum)
                    .with_context(|| format!("Cannot read extractor input {relative}"))
            }
        }
    }
}

/// Normalizes a scope path: repository-relative, `/`-separated, no trailing slash.
pub(crate) fn scope_path(value: &str) -> Result<String> {
    let normalized = repository_path(value)?;
    ensure!(!normalized.is_empty(), "A scope path must name a file or directory");
    Ok(normalized)
}

/// Whether `relative` is `scope` or inside it.
pub fn within(scope: &[String], relative: &str) -> bool {
    scope
        .iter()
        .any(|path| relative == path || relative.starts_with(&format!("{path}/")))
}

/// The revision's own files the runner listed in `listing`: a JSON array of
/// repository-relative paths. Sorted by bytes, as [`Reader::list`] sorts them.
pub(crate) fn listed_files(listing: &Path) -> Result<Vec<String>> {
    let bytes = crate::paths::read_file(listing, 1024 * 1024 * 1024)
        .with_context(|| format!("Cannot read the revision's file list {}", listing.display()))?;
    let mut files: Vec<String> = serde_json::from_slice(&bytes).map_err(|_| {
        anyhow!(crate::say::say(
            crate::contract::messages::FILE_LIST_NOT_PATHS,
            &[("file", &listing.display().to_string())]
        ))
    })?;
    for file in &files {
        ensure!(
            !file.is_empty() && crate::paths::repository_path(file).is_ok_and(|normalized| &normalized == file),
            "The revision's file list names {file}, which isn't a normalized repository-relative path"
        );
    }
    files.sort();
    files.dedup();
    Ok(files)
}

#[cfg(test)]
mod tests {
    /// A `.git` directory Git takes for a checkout's.
    fn checkout_in(directory: &std::path::Path) {
        std::fs::create_dir_all(directory.join(".git").join("objects")).unwrap();
        std::fs::create_dir_all(directory.join(".git").join("refs")).unwrap();
        std::fs::write(directory.join(".git").join("HEAD"), "ref: refs/heads/main\n").unwrap();
    }

    /// A program named `name` in `directory` that runs.
    fn program(directory: &std::path::Path, name: &str) -> std::path::PathBuf {
        std::fs::create_dir_all(directory).unwrap();
        let file = directory.join(name);
        std::fs::write(&file, "#!/bin/sh\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        file
    }

    #[test]
    fn git_is_never_one_a_relative_path_entry_finds_where_the_extractor_runs() {
        // A relative directory on PATH, as this process's own directory (where the extractor runs) finds it.
        let planted = tempfile::tempdir_in(std::env::current_dir().unwrap()).unwrap();
        program(planted.path(), "git");
        let relative = std::ffi::OsString::from(planted.path().file_name().unwrap());
        assert!(super::git_program_on(None, None, &relative, false).is_err());
        // An empty entry too, which the system's lookup reads as the directory it runs in.
        let empty = std::ffi::OsString::from(":");
        assert!(super::git_program_on(None, Some(planted.path()), &empty, false).is_err());
    }

    #[test]
    fn git_is_never_one_a_sibling_worktree_of_the_checkout_plants() {
        let scratch = tempfile::tempdir().unwrap();
        let base = crate::canonical(scratch.path()).unwrap();
        let (_, one, two) = crate::programs::tests::linked_worktrees(&base);
        program(&two.join("bin"), "git.exe");
        let installed = program(&base.join("machine"), "git.exe");
        // As on Windows, so the files need no execute bit; from the worktree being read.
        let both = std::env::join_paths([two.join("bin"), base.join("machine")]).unwrap();
        assert_eq!(super::git_program_on(None, Some(&one), &both, true).unwrap(), installed);
        let planted = std::env::join_paths([two.join("bin")]).unwrap();
        assert!(super::git_program_on(None, Some(&one), &planted, true).is_err());
    }

    #[test]
    fn git_reading_a_bare_repository_is_never_one_its_worktree_plants() {
        let scratch = tempfile::tempdir().unwrap();
        let base = crate::canonical(scratch.path()).unwrap();
        let (bare, _, two) = crate::programs::tests::bare_with_worktrees(&base);
        program(&two.join("bin"), "git.exe");
        let installed = program(&base.join("machine"), "git.exe");
        let both = std::env::join_paths([two.join("bin"), base.join("machine")]).unwrap();
        // Only the Git directory is known, as when reading a commit from Git objects.
        assert_eq!(super::git_program_on(Some(&bare), None, &both, true).unwrap(), installed);
    }

    #[test]
    fn git_is_never_one_the_checkout_plants_in_a_directory_on_path() {
        let scratch = tempfile::tempdir().unwrap();
        let base = crate::canonical(scratch.path()).unwrap();
        let (checkout, machine) = (base.join("checkout"), base.join("machine"));
        checkout_in(&checkout);
        std::fs::create_dir_all(checkout.join("sub")).unwrap();
        program(&checkout.join("bin"), "git");
        let installed = program(&machine, "git");
        // From a subdirectory of the checkout, with its `bin` first on PATH: the machine's Git, never the checkout's.
        let both = std::env::join_paths([checkout.join("bin"), machine.clone()]).unwrap();
        let found = super::git_program_on(None, Some(&checkout.join("sub")), &both, false).unwrap();
        assert_eq!(found, installed);
        let planted = std::env::join_paths([checkout.join("bin")]).unwrap();
        let error = super::git_program_on(None, Some(&checkout.join("sub")), &planted, false).unwrap_err();
        assert!(format!("{error:#}").contains("no git on PATH outside the repository"), "{error:#}");
        // Reading Git's objects, the checkout its Git directory is in is excluded too.
        assert!(super::git_program_on(Some(&checkout.join(".git")), None, &planted, false).is_err());
        // A `.git` file planted in the subdirectory that names no Git directory doesn't move the boundary down to it.
        std::fs::write(checkout.join("sub").join(".git"), "junk\n").unwrap();
        assert!(super::git_program_on(None, Some(&checkout.join("sub")), &planted, false).is_err());
        std::fs::remove_file(checkout.join("sub").join(".git")).unwrap();
        // On Windows, only `git.exe`, never a batch file of the name earlier on PATH.
        program(&machine, "git.cmd");
        let exe = program(&machine, "git.exe");
        assert_eq!(super::git_program_on(None, Some(&checkout), &both, true).unwrap(), exe);
    }

    #[test]
    fn what_a_failed_git_wrote_is_no_part_of_the_failure_reported() {
        // Git names the directory it can't read on stderr, so a canary in its name is what Git wrote.
        let root = tempfile::tempdir().unwrap();
        let directory = root.path().join("pj-canary-git-dir");
        std::fs::create_dir(&directory).unwrap();
        let Err(error) = super::GitObjects::open(&directory, &"0".repeat(40)) else {
            panic!("an empty directory is not a Git directory");
        };
        assert!(error.downcast_ref::<crate::Failure>().is_some(), "{error:#}");
        assert!(
            format!("{error:#}").contains("pj-canary-git-dir"),
            "the run's log keeps it: {error:#}"
        );
        let failed = crate::Failed::of(&error);
        // How Git ended, in the words every SDK uses for a failed tool.
        assert_eq!(failed.to_string(), "git exited with exit code 128");
        assert!(!failed.to_string().contains("pj-canary"), "{failed}");
    }
}
