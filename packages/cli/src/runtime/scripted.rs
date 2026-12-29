//! Running a built-in extractor composed by a Starlark script (experimental): its argv.

use anyhow::{Context, Result, ensure};
use serde_json::Value;

use super::{Runner, placement::Placement, revision::Revision};
use crate::extractors;

impl Runner {
    /// The argv of a built-in extractor composed by a Starlark script (experimental): the built-in's command, given the
    /// script resolved in the definition's revision, where its sources are.
    pub(super) fn script_argv(&self, definition: &Value, program: &Revision, placement: &Placement) -> Result<Vec<String>> {
        ensure!(
            self.isolation.is_none(),
            "Container mode supports repository-owned executable extractors, not installed built-in extractors or their scripts"
        );
        let builtin = extractors::builtin(definition).context("Missing extractor.builtin")?;
        let script = extractors::script(definition).context("Missing extractor.script")?;
        let resolved = crate::project::resolve(script).with_context(|| format!("Extractor script {script} leaves the repository"))?;
        program.require_materialized(&resolved, "Extractor script")?;
        // The definition digest hashes a symlink's target path, not what it points to, so a symlinked script could
        // change without changing the digest or the cache key.
        ensure!(
            program.is_regular(&resolved),
            "Extractor script {script} must be a regular file, not a symlink"
        );
        let mut argv = extractors::command(self, builtin)?;
        argv.extend(["--script".to_owned(), placement.cwd.join(&resolved).to_string_lossy().into_owned()]);
        Ok(argv)
    }
}
