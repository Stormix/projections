//! Holding the extractor fixed (`--hold-extractor`): a commit whose lockfiles differ from the working tree's runs over
//! the working tree's installed packages, and so with the extractor they hold, rather than its own. Without it, a side
//! that needs its own packages installed and can't install them (remote use is off, or `--offline`) fails the
//! comparison ([`super::not_installed::InstallNeedsNetwork`], docs/runner/network.md).

use std::sync::atomic::{AtomicBool, Ordering};

use anyhow::Result;
use serde_json::Value;

use super::{Runner, revision::Revision};

/// The variable that holds the extractor fixed, as `--hold-extractor` does, when it is set to anything but empty, `0`,
/// `false`, `no` or `off`.
pub const HOLD_EXTRACTOR_VARIABLE: &str = "PROJECTIONS_HOLD_EXTRACTOR";

/// Whether `--hold-extractor` was passed to this process.
static HOLD_FLAG: AtomicBool = AtomicBool::new(false);

/// Holds the extractor fixed for every run in this process: `--hold-extractor`.
pub fn set(hold: bool) {
    HOLD_FLAG.store(hold, Ordering::SeqCst);
}

/// Whether this process holds the extractor fixed: `--hold-extractor`, or [`HOLD_EXTRACTOR_VARIABLE`].
pub fn held() -> bool {
    HOLD_FLAG.load(Ordering::SeqCst) || std::env::var(HOLD_EXTRACTOR_VARIABLE).is_ok_and(|value| crate::network::truthy(&value))
}

impl Runner {
    /// Holds the extractor fixed when `hold`, as `--hold-extractor` does for every runner.
    pub fn with_hold_extractor(mut self, hold: bool) -> Self {
        self.hold_extractor = hold;
        self
    }

    /// Whether this runner holds the extractor fixed: [`Runner::with_hold_extractor`], or [`held`].
    pub(crate) fn holds_extractor(&self) -> bool {
        self.hold_extractor || held()
    }

    /// Whether this run holds the extractor fixed for `examined`, with `program`'s definition: a commit whose own Node
    /// packages the runner would otherwise install runs over the working tree's instead, so no extraction made with its
    /// own (the cache's, or CI's) stands for it. Not one that reads only files, nor one whose selected prepare steps a
    /// trusted run runs, which supply its packages either way ([`super::node_dependencies`]).
    pub(super) fn held_for(&self, examined: &Revision, program: &Revision, definition: &Value) -> Result<bool> {
        if !self.holds_extractor() || !examined.is_commit() || crate::environment::reads_files(definition) {
            return Ok(false);
        }
        if self.trust
            && let Some(environment) = self.environment_of(program)?
            && !crate::environment::selected(definition, &environment.prepare).is_empty()
        {
            return Ok(false);
        }
        let differing = self.borrowed_lockfiles_for(examined, definition)?;
        Ok(self.node_install(examined, definition, &differing).is_some())
    }

    /// Whether CI's extraction of `examined` may stand for this run of `program`'s `definition`: a commit's, run with
    /// its own environment file, as CI ran it, by a run that doesn't hold the extractor fixed ([`Runner::held_for`]).
    pub(super) fn ci_may_stand_for(&self, examined: &Revision, program: &Revision, definition: &Value) -> Result<bool> {
        Ok(examined.is_commit() && self.same_environment(examined, program)? && !self.held_for(examined, program, definition)?)
    }
}
