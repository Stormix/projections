//! Whether a run will be lent the working tree's installed packages, told before it runs: such a run is never read
//! from or written to the cache, since what it loads from them is nothing its key holds.

use anyhow::Result;
use serde_json::Value;

use crate::runtime::{Runner, revision::Revision};

impl Runner {
    /// Whether a custom extractor's run of `definition` on `examined`, its program from `program`, may be lent the
    /// working tree's installed packages ([`super::lend`]): a copy of the program's revision, or a copy or workspace
    /// of the examined commit whose dependencies are borrowed, as [`Runner::place`] decides, where the working tree
    /// has a `node_modules` beside the revision's files. Each copy is taken to hold its whole revision.
    /// One that holds the extractor fixed ([`Runner::held_for`]), a built-in's included, runs over the working tree's
    /// packages, lent or not; a run in a container never is.
    pub(in crate::runtime) fn may_lend(&self, examined: &Revision, program: &Revision, definition: &Value) -> Result<bool> {
        if self.isolation.is_some() {
            return Ok(false);
        }
        if self.held_for(examined, program, definition)? {
            return Ok(true);
        }
        // A built-in, a scripted one included, imports nothing from installed packages.
        if crate::extractors::builtin(definition).is_some() {
            return Ok(false);
        }
        let root = self.repository_root()?;
        let lent = |revision: &Revision| -> Result<bool> {
            let files: Vec<String> = revision.entries.keys().cloned().collect();
            Ok(!super::installed(&root, &files)?.is_empty())
        };
        if program.repository != examined.repository && self.in_place(program)?.is_none() && lent(program)? {
            return Ok(true);
        }
        Ok(examined.is_commit()
            && self.in_place_for(examined, program, definition, false)?.is_none()
            && self.borrows(examined, program, definition)?
            && lent(examined)?)
    }

    /// Whether a custom extractor's run on the commit `examined`, away from the checkout, borrows the working tree's
    /// dependencies: it reads only files, or neither prepare steps nor the runner's own install put the commit's there.
    fn borrows(&self, examined: &Revision, program: &Revision, definition: &Value) -> Result<bool> {
        if crate::environment::reads_files(definition) {
            return Ok(true);
        }
        if self.trust
            && let Some(environment) = self.environment_of(program)?
            && !crate::environment::selected(definition, &environment.prepare).is_empty()
        {
            return Ok(false);
        }
        let differing = self.borrowed_lockfiles_for(examined, definition)?;
        Ok(!(self.trust && !self.holds_extractor() && self.node_install(examined, definition, &differing).is_some()))
    }
}
