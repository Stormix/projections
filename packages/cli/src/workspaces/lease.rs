//! Leasing persistent workspaces: a locked slot per run, its checkout created
//! for the strategy (a worktree, a copy-on-write seeded clone, or a sparse
//! worktree) when missing or broken, then switched to the commit; and listing
//! and cleaning a repository's workspaces.

use super::{SLOTS, Strategy, clone_file, directory};
use crate::{file_lock::Held, runtime::Runner};
use anyhow::{Context, Result};
use serde_json::{Value, json};
use std::{
    fs,
    path::{Path, PathBuf},
};

/// A workspace leased to one run: its checkout holds the commit, and it is
/// locked until dropped.
#[derive(Debug)]
pub struct Lease {
    pub strategy: Strategy,
    /// The checkout holding the commit.
    pub root: PathBuf,
    /// Where its prepare runs are recorded.
    pub records: crate::environment::Records,
    /// Notes for provenance, such as a fallback.
    pub notes: Vec<String>,
    /// Where a run records the links it lends the checkout ([`crate::runtime::lending`]), so the next lease removes
    /// any it left.
    pub lent: PathBuf,
    /// Where the extractor's process group is recorded while it runs, so the next lease stops it if this run is killed
    /// ([`crate::supervision::reclaim`]).
    pub running: PathBuf,
    _lock: Held,
}

/// The record of the links a run lent a workspace's checkout, in its slot.
const LENT: &str = "lent.json";

/// Where the extractor process groups a run starts are recorded while they run, in its slot.
const RUNNING: &str = "running";

/// Leases a persistent workspace of `strategy` (worktree, clone or sparse),
/// switched to `commit`. `scope` limits a sparse one.
pub fn lease(runner: &Runner, commit: &str, strategy: Strategy, scope: Option<&[String]>) -> Result<Lease> {
    let mut notes = Vec::new();
    let root = runner.repository_root()?;
    let mut strategy = strategy;
    if strategy == Strategy::Sparse && scope.is_none() {
        notes.push("The sparse workspace strategy needs a declared scope; this projection has none, so a full worktree was used.".into());
        strategy = Strategy::Worktree;
    }
    crate::cache::private_directory(&directory(runner)?)?;
    let base = slots(runner)?;
    crate::cache::private_directory(&base)?;
    let (home, lock) = slot(&base, &family(strategy, scope))?;
    // An extractor a killed run left reading the slot is stopped before anything changes it.
    crate::supervision::reclaim(&home.join(RUNNING))?;
    // Links into the working tree's packages that an interrupted run lent the checkout, before anything writes there.
    crate::runtime::lending::reclaim(&home.join(LENT))?;
    let checkout = home.join("checkout");
    if !healthy(runner, &checkout) {
        create(runner, &root, &checkout, strategy, scope, commit, &mut notes)?;
    }
    if remove_index_lock(&checkout)? {
        notes.push("Removed a stale Git index.lock left in this workspace by an interrupted run.".into());
    }
    // Only changed files are rewritten; ignored files (prepared dependencies,
    // build caches) stay, untracked ones are removed.
    let switched = runner
        .git(
            &checkout,
            &["checkout", "--quiet", "--detach", "--force", commit],
            None,
            1024 * 1024,
        )
        .and_then(|_| runner.git(&checkout, &["clean", "-ffdq"], None, 1024 * 1024));
    if let Err(error) = switched {
        // Git stopped (a timeout, or cancellation) leaves its lock behind; this run holds the slot, so it's ours.
        remove_index_lock(&checkout)?;
        return Err(error.context(format!(
            "Failed to switch workspace {} to {}; its Git index lock is cleared",
            checkout.display(),
            &commit[..commit.len().min(12)]
        )));
    }
    fs::write(
        home.join("state.json"),
        crate::json_text::pretty(&json!({"strategy": strategy.as_str(), "commit": commit,
            "at": crate::runtime::utc_now(), "scope": scope}))?,
    )?;
    Ok(Lease {
        strategy,
        root: projections_extractor_sdk::canonical(&checkout)?,
        records: crate::environment::Records::new(home.join("records")),
        notes,
        lent: home.join(LENT),
        running: home.join(RUNNING),
        _lock: lock,
    })
}

/// The slots' name: the strategy, a sparse one per scope.
fn family(strategy: Strategy, scope: Option<&[String]>) -> String {
    match (strategy, scope) {
        (Strategy::Sparse, Some(scope)) => {
            use sha2::Digest;
            let digest = sha2::Sha256::digest(scope.join("\n").as_bytes());
            format!("sparse-{}", &format!("{digest:x}")[..12])
        }
        _ => strategy.as_str().to_owned(),
    }
}

/// Where this repository's slots are. Versions before a slot's lock moved beside it kept their slots, the lock inside,
/// in [`directory`] itself, so a run of one never shares a slot with a run of the other.
fn slots(runner: &Runner) -> Result<PathBuf> {
    Ok(directory(runner)?.join("slots"))
}

/// The first free slot of `family`, locked, else the first once it frees; its directory is (re)created while locked,
/// since [`clean`] may have removed it.
fn slot(base: &Path, family: &str) -> Result<(PathBuf, Held)> {
    let mut chosen = None;
    for slot in 0..SLOTS {
        let name = format!("{family}-{slot}");
        let file = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock_path(base, &name))?;
        if let Ok(lock) = Held::try_exclusive(file) {
            chosen = Some((name, lock));
            break;
        }
    }
    let (name, lock) = match chosen {
        Some(chosen) => chosen,
        None => {
            let name = format!("{family}-0");
            let lock = Held::exclusive(fs::OpenOptions::new().write(true).open(lock_path(base, &name))?)?;
            (name, lock)
        }
    };
    let home = base.join(name);
    crate::cache::private_directory(&home)?;
    Ok((home, lock))
}

/// The lock of the slot `name`: beside its directory, not in it, so [`clean`] removes the directory while holding it
/// (Windows can't remove a directory holding an open file), and a run waiting for the slot finds all of it or none.
/// It is never removed: a run waiting on it would hold a lock no other run sees.
fn lock_path(base: &Path, name: &str) -> PathBuf {
    base.join(format!("{name}.lock"))
}

/// Whether a run holds the lock at `path`.
fn held(path: &Path) -> bool {
    fs::OpenOptions::new()
        .write(true)
        .open(path)
        .is_ok_and(|file| Held::try_exclusive(file).is_err())
}

/// A slot's lock in versions that kept it inside the slot, in [`directory`].
const LEGACY_LOCK: &str = "lock";

/// Removes `index.lock` from `checkout`'s Git directory if present, returning
/// `true` if one was removed. Call only while holding the workspace's slot
/// lock, when no other run can be running Git in `checkout`.
fn remove_index_lock(checkout: &Path) -> Result<bool> {
    let Ok(pointer) = fs::read_to_string(checkout.join(".git")) else {
        return Ok(false);
    };
    let Some(directory) = pointer.lines().find_map(|line| line.strip_prefix("gitdir: ")) else {
        return Ok(false);
    };
    let directory = checkout.join(directory.trim());
    let lock = directory.join("index.lock");
    match fs::remove_file(&lock) {
        Ok(()) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error).with_context(|| format!("Cannot remove the stale Git lock {}", lock.display())),
    }
}

/// Whether `checkout` is a working linked worktree.
fn healthy(runner: &Runner, checkout: &Path) -> bool {
    checkout.join(".git").is_file()
        && runner
            .git_text(checkout, &["rev-parse", "--is-inside-work-tree"])
            .is_ok_and(|inside| inside == "true")
}

/// Creates the slot's checkout afresh for `strategy`, noting a fallback.
fn create(
    runner: &Runner,
    root: &Path,
    checkout: &Path,
    strategy: Strategy,
    scope: Option<&[String]>,
    commit: &str,
    notes: &mut Vec<String>,
) -> Result<()> {
    if checkout.exists() {
        fs::remove_dir_all(checkout)?;
    }
    runner.git(root, &["worktree", "prune"], None, 1024 * 1024)?;
    let path = checkout.to_str().context("Non-UTF-8 workspace path")?;
    match strategy {
        Strategy::Clone => {
            let head = runner.resolve(root, "HEAD")?;
            runner.git(
                root,
                &["worktree", "add", "--no-checkout", "--detach", "--force", path, &head],
                None,
                1024 * 1024,
            )?;
            if let Err(error) = seed(runner, root, checkout) {
                notes.push(format!(
                    "The checkout couldn't be cloned copy-on-write ({error:#}), so a plain worktree was used."
                ));
                fs::remove_dir_all(checkout).ok();
                runner.git(root, &["worktree", "prune"], None, 1024 * 1024)?;
                worktree(runner, root, path, commit)?;
            }
        }
        Strategy::Sparse => {
            runner.git(
                root,
                &["worktree", "add", "--no-checkout", "--detach", "--force", path, commit],
                None,
                1024 * 1024,
            )?;
            let mut arguments = vec!["sparse-checkout", "set", "--no-cone"];
            let patterns: Vec<String> = scope.unwrap_or_default().iter().map(|path| sparse_pattern(path)).collect();
            arguments.extend(patterns.iter().map(String::as_str));
            runner.git(checkout, &arguments, None, 1024 * 1024)?;
        }
        _ => worktree(runner, root, path, commit)?,
    }
    Ok(())
}

/// A non-cone sparse-checkout pattern naming exactly `path` (the scope as the revision holds it), from the root: the
/// characters a pattern reads as a glob or a negation (`*`, `?`, `[`, `\`, `!`, `#`) escaped, so `src/[id]/page.tsx`
/// is that file, not a character class.
fn sparse_pattern(path: &str) -> String {
    let mut pattern = String::from("/");
    for character in path.chars() {
        if matches!(character, '*' | '?' | '[' | '\\' | '!' | '#') {
            pattern.push('\\');
        }
        pattern.push(character);
    }
    pattern
}

/// Adds a plain linked worktree at `path`, checked out at `commit`.
fn worktree(runner: &Runner, root: &Path, path: &str, commit: &str) -> Result<()> {
    runner.git(root, &["worktree", "add", "--detach", "--force", path, commit], None, 1024 * 1024)?;
    Ok(())
}

/// Seeds a no-checkout worktree with a copy-on-write clone of the checkout's files.
fn seed(runner: &Runner, root: &Path, checkout: &Path) -> Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        if entry.file_name() == ".git" {
            continue;
        }
        clone_file(&entry.path(), &checkout.join(entry.file_name()))?;
    }
    // The clone's files are the checkout's; Git rehashes them once.
    runner.git(checkout, &["read-tree", "HEAD"], None, 1024 * 1024)?;
    runner.git(checkout, &["update-index", "-q", "--refresh"], None, 1024 * 1024).ok();
    Ok(())
}

/// This repository's workspaces: `[{"name", "strategy", "commit", "at", "path", "busy", "prepared"}]`.
pub fn list(runner: &Runner) -> Result<Vec<Value>> {
    let mut workspaces = Vec::new();
    for (base, legacy) in [(slots(runner)?, false), (directory(runner)?, true)] {
        for entry in fs::read_dir(&base).into_iter().flatten().flatten() {
            let home = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            let lock = if legacy { home.join(LEGACY_LOCK) } else { lock_path(&base, &name) };
            if !home.is_dir() || (legacy && !lock.exists()) {
                continue;
            }
            let state: Value = fs::read(home.join("state.json"))
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .unwrap_or(Value::Null);
            let records = crate::environment::Records::new(home.join("records")).load();
            let prepared: Vec<Value> = records["steps"]
                .as_object()
                .into_iter()
                .flatten()
                .map(|(id, record)| json!({"id": id, "status": record["status"], "at": record["at"]}))
                .collect();
            workspaces.push(json!({"name": name,
                "strategy": state["strategy"], "commit": state["commit"], "at": state["at"],
                "scope": state["scope"], "path": home.join("checkout"), "busy": held(&lock), "prepared": prepared}));
        }
    }
    workspaces.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(workspaces)
}

/// What [`clean`] removed and what it kept.
#[derive(Debug, serde::Serialize)]
pub struct Cleaned {
    /// The workspaces removed.
    pub removed: Vec<String>,
    /// The workspaces kept, each with why.
    pub kept: Vec<Kept>,
}

/// A workspace [`clean`] kept, and why.
#[derive(Debug, serde::Serialize)]
pub struct Kept {
    pub name: String,
    pub reason: String,
}

/// A slot a run is using.
const IN_USE: &str = "A run is using it.";

/// Removes this repository's workspaces that no run is using; busy ones, and any a killed run's extractor may still be
/// reading, are kept, saying why.
pub fn clean(runner: &Runner) -> Result<Cleaned> {
    clean_with(runner, |_| {})
}

/// [`clean`], calling `removing` with each slot just before its directory is removed, its lock still held.
fn clean_with(runner: &Runner, mut removing: impl FnMut(&Path)) -> Result<Cleaned> {
    let root = runner.repository_root()?;
    let base = slots(runner)?;
    let mut removed = Vec::new();
    let mut kept = Vec::new();
    for entry in fs::read_dir(&base).into_iter().flatten().flatten() {
        let home = entry.path();
        if !real_directory(&home) {
            continue;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        let Ok(file) = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock_path(&base, &name))
        else {
            continue;
        };
        let Ok(lock) = Held::try_exclusive(file) else {
            kept.push(Kept {
                name,
                reason: IN_USE.into(),
            });
            continue;
        };
        // Another clean may have removed it while this one waited.
        if !real_directory(&home) {
            continue;
        }
        // A slot a killed run's extractor may still be reading is kept.
        if let Err(error) = crate::supervision::reclaim(&home.join(RUNNING)) {
            kept.push(Kept {
                name,
                reason: format!("{error:#}"),
            });
            continue;
        }
        release(runner, &root, &home);
        removing(&home);
        // Removed under the lock, so a run waiting for the slot finds all of it or none.
        remove_dir(&home)?;
        drop(lock);
        removed.push(name);
    }
    // An earlier version's slots, removed as it removed them: the lock released first, since Windows can't remove a
    // directory holding an open file.
    for entry in fs::read_dir(directory(runner)?).into_iter().flatten().flatten() {
        let home = entry.path();
        if !real_directory(&home) {
            continue;
        }
        let Ok(file) = fs::OpenOptions::new().write(true).open(home.join(LEGACY_LOCK)) else {
            continue;
        };
        let Ok(lock) = Held::try_exclusive(file) else {
            kept.push(Kept {
                name: entry.file_name().to_string_lossy().into_owned(),
                reason: IN_USE.into(),
            });
            continue;
        };
        release(runner, &root, &home);
        drop(lock);
        remove_dir(&home)?;
        removed.push(entry.file_name().to_string_lossy().into_owned());
    }
    runner.git(&root, &["worktree", "prune"], None, 1024 * 1024)?;
    removed.sort();
    kept.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(Cleaned { removed, kept })
}

/// Whether `path` is a directory itself, not a link to one: a slot is trusted only under its own name, the one its lock
/// is named after, never through a link to another slot whose lock another run may hold.
fn real_directory(path: &Path) -> bool {
    fs::symlink_metadata(path).is_ok_and(|metadata| metadata.is_dir())
}

/// Removes what a run lent the slot `home`'s checkout, and its Git worktree.
fn release(runner: &Runner, root: &Path, home: &Path) {
    // Removing the slot never follows a link, so one that can't be removed first goes with it.
    let _ = crate::runtime::lending::reclaim(&home.join(LENT));
    let checkout = home.join("checkout");
    if checkout.exists()
        && let Some(path) = checkout.to_str()
    {
        let _ = runner.git(root, &["worktree", "remove", "--force", path], None, 1024 * 1024);
    }
}

/// Removes the slot directory `home`, unless another clean already has.
fn remove_dir(home: &Path) -> Result<()> {
    match fs::remove_dir_all(home) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
            Err(error).with_context(|| format!("Cannot remove the workspace {}", home.display()))
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A slot reached through a link to another, which a live run holds, is never trusted: its records name that run's
    /// extractor, which nothing but the run holding the slot's lock may stop.
    #[cfg(unix)]
    #[test]
    fn a_link_to_a_slot_a_run_holds_never_stops_its_extractor() {
        use std::os::unix::fs::symlink;
        let repository = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let root = repository.path();
        let runner = Runner::new(root.into(), false).with_cache_base(cache.path());
        runner.git_text(root, &["init", "--quiet", "--template="]).unwrap();
        // A live run's slot, its extractor's group recorded as a run records it.
        let base = slots(&runner).unwrap();
        crate::cache::private_directory(&base).unwrap();
        let (home, _held) = slot(&base, "worktree").unwrap();
        let mut group = crate::supervision::Group::new().unwrap();
        group.record_in(&home.join(RUNNING)).unwrap();
        let mut command = std::process::Command::new("sleep");
        command.arg("30");
        group.prepare(&mut command);
        let mut extractor = command.spawn().unwrap();
        group.adopt(&mut extractor).unwrap();
        // Another slot's entry that is a link to it.
        symlink(&home, base.join("worktree-1")).unwrap();
        let cleaned = clean(&runner).unwrap();
        let running = extractor.try_wait().unwrap().is_none();
        group.stop(&mut extractor).unwrap();
        extractor.wait().unwrap();
        group.drain().unwrap();
        assert!(running, "{cleaned:?}");
        assert!(cleaned.removed.is_empty(), "{cleaned:?}");
        assert_eq!(cleaned.kept.len(), 1, "{cleaned:?}");
        assert_eq!(cleaned.kept[0].name, "worktree-0");
    }

    #[test]
    fn a_run_leasing_a_slot_as_it_is_cleaned_keeps_its_checkout() {
        let repository = tempfile::tempdir().unwrap();
        let cache = tempfile::tempdir().unwrap();
        let root = repository.path();
        let runner = Runner::new(root.into(), false).with_cache_base(cache.path());
        let git = |args: &[&str]| runner.git_text(root, args).unwrap();
        git(&["init", "--quiet", "--template="]);
        fs::write(root.join("src.txt"), "first").unwrap();
        git(&["add", "--all"]);
        git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "--message",
            "First",
        ]);
        let head = git(&["rev-parse", "HEAD"]);
        drop(lease(&runner, &head, Strategy::Worktree, None).unwrap());
        // A run leases the same strategy at the last moment before the slot is removed.
        let mut leased = None;
        let removed = clean_with(&runner, |_| {
            leased.get_or_insert_with(|| lease(&runner, &head, Strategy::Worktree, None).unwrap());
        })
        .unwrap()
        .removed;
        assert_eq!(removed, ["worktree-0"]);
        let leased = leased.unwrap();
        assert_eq!(fs::read_to_string(leased.root.join("src.txt")).unwrap(), "first");
        // Cleaned, the slot is leased again from nothing; an earlier version's slot, its lock inside, goes too.
        drop(leased);
        let legacy = directory(&runner).unwrap().join("clone-0");
        fs::create_dir_all(&legacy).unwrap();
        fs::write(legacy.join(LEGACY_LOCK), "").unwrap();
        assert_eq!(clean(&runner).unwrap().removed, ["clone-0", "worktree-1"]);
        assert!(!legacy.exists());
        let again = lease(&runner, &head, Strategy::Worktree, None).unwrap();
        assert!(again.root.ends_with("worktree-0/checkout"), "{}", again.root.display());
        assert_eq!(fs::read_to_string(again.root.join("src.txt")).unwrap(), "first");
    }

    /// A child another thread forked still has a released slot's lock open: the next run takes that slot, its checkout
    /// ready, rather than making another.
    #[cfg(unix)]
    #[test]
    fn a_released_slot_is_leased_again_while_a_forked_child_holds_its_lock() {
        let cache = tempfile::tempdir().unwrap();
        let base = cache.path().join("slots");
        crate::cache::private_directory(&base).unwrap();
        let (first, lock) = slot(&base, "worktree").unwrap();
        let child = crate::file_lock::ForkedChild::spawn();
        drop(lock);
        let busy = held(&lock_path(&base, "worktree-0"));
        let (again, _lock) = slot(&base, "worktree").unwrap();
        child.exec();
        assert!(!busy, "the child's copy kept the slot locked");
        assert_eq!(again, first);
    }

    #[test]
    fn a_sparse_pattern_names_exactly_its_path() {
        assert_eq!(sparse_pattern("api"), "/api");
        assert_eq!(sparse_pattern("src/[id]/page.tsx"), "/src/\\[id]/page.tsx");
        assert_eq!(sparse_pattern("notes/*draft?"), "/notes/\\*draft\\?");
    }
}
