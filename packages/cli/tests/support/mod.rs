//! What every test that runs the CLI, a runner or the Inspector's service shares: a per-user cache of its own under
//! Cargo's temporary directory for integration tests, never the user's, so nothing a test runs (a failed extraction's
//! log, unpacked helpers, workspaces) lands in `~/Library/Caches/projections` or `~/.cache/projections`. Kept between
//! runs, so helpers are unpacked once. `tests/execution.rs` checks that no test reaches the CLI another way.
#![allow(dead_code)]

use std::path::PathBuf;
use std::process::Command;

use projections_cli::runtime::{ExecutionPolicy, Runner};

/// The per-user cache the tests use.
pub fn cache() -> PathBuf {
    PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("projections-cache")
}

/// The CLI, with [`cache`] as its per-user cache (`PROJECTIONS_CACHE_DIR`), which a test may still set otherwise.
pub fn projections() -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_projections"));
    command.env(projections_cli::cache::VARIABLE, cache());
    command
}

/// A runner of `root`, in this process, with [`cache`] as its per-user cache.
pub fn runner(root: PathBuf, trust: bool) -> Runner {
    Runner::new(root, trust).with_cache_base(&cache())
}

/// The execution policy of an Inspector a test starts: the default, with [`cache`] as its per-user cache.
pub fn policy() -> ExecutionPolicy {
    ExecutionPolicy {
        cache_base: Some(cache()),
        ..ExecutionPolicy::default()
    }
}

/// Whether the Java built-ins' programs are published for this source checkout, publishing them first with
/// `packages/extractors/sdk-java/scripts/publish.mjs --only programs`, which needs Node and a JDK 17 or newer and
/// rewrites them only when they changed. Tests publish one at a time, holding a lock under Cargo's temporary directory,
/// so none rewrites a program while another runs it.
pub fn java_programs() -> bool {
    let lock = std::fs::File::create(PathBuf::from(env!("CARGO_TARGET_TMPDIR")).join("java-programs.lock")).unwrap();
    lock.lock().unwrap();
    let published = Command::new(std::env::var("PROJECTIONS_NODE").unwrap_or_else(|_| "node".into()))
        .arg(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../extractors/sdk-java/scripts/publish.mjs"))
        .args(["--only", "programs"])
        .status()
        .is_ok_and(|status| status.success());
    lock.unlock().unwrap();
    published
}
