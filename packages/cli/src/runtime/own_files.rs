//! Whether a custom extractor reads the examined revision only through
//! `request.repository.root`, as the extractor contract requires.
//!
//! Its working directory is the definition's project in the revision that
//! supplied the definition. In a comparison that is one revision for both
//! sides, so a file the extractor reads relative to its working directory (or
//! its own location) comes from that revision on every side, and the
//! comparison shows no change in it.

use anyhow::Result;
use serde_json::Value;

use super::{Runner, document::Origin, placement::Placement, placement::program_paths};

impl Runner {
    /// Extracts the working tree again with projection `id`'s custom extractor
    /// run from a copy holding only the definition's own files (its definition
    /// directories, declared sources and command paths), the examined revision
    /// still at `repository.root`, and measures how that differs from `first`,
    /// the working tree's extraction. `None` for a built-in extractor (which
    /// reads through the SDK), an `observed` one or under container isolation;
    /// otherwise the definition's own files the copy held, and the difference,
    /// or why the run from the copy failed.
    /// Third, the installed packages it may load that link to the repository's own source outside the extractor's own
    /// code ([`is_own`]) and that the copy doesn't hold, so they load the working tree's, as `name → path`: of those
    /// the copy doesn't hold, only the ones the extractor's code imports, and executables only when it may run one
    /// ([`loaded::read`]), unless that can't be read from its source.
    pub fn verify_own_files(&self, id: &str, first: &Value) -> Result<Option<OwnFilesVerification>> {
        let working = self.capture("working-tree")?;
        let definition = self.definition(&working, id)?;
        if definition["extractor"].is_string()
            || self.isolation.is_some()
            || super::determinism(&definition) == projections_extractor_sdk::Determinism::Observed
        {
            return Ok(None);
        }
        self.require_trust(&definition, super::TrustRequired::One)?;
        let paths = program_paths(&definition);
        let own = self.materialize_paths("working-tree", Some(&paths))?;
        let lent = super::lending::lend(&self.repository_root()?, own.root(), &own.files, None)?;
        let code = extractor_code(&definition);
        let loaded = loaded::read(
            &self.repository_root()?,
            own.root(),
            &own.files,
            crate::project::prefix(),
            &definition,
            &code,
        );
        let linked =
            lent.linked_source_via(|how, _, path| !is_own(&code, path) && loaded.as_ref().is_none_or(|loaded| loaded.loads(how, path)));
        let own_files = paths.into_iter().filter(|path| own.root().join(path).exists()).collect();
        let digest = self.definition_digest(&definition, &working)?;
        *self.current.lock().expect("revision lock") = working.repository.clone();
        let repository = self.repository_root()?;
        let own_working = super::listing::on_disk(&repository, &working);
        let mut placement = Placement {
            mode: "in-place",
            root: Some(repository.clone()),
            cwd: own.root().to_path_buf(),
            checkout: Some(repository),
            git: None,
            source: "local-in-place",
            strategy: None,
            fidelity: "exact",
            tree: None,
            limitations: [
                "Run from a copy of the definition's own files, to verify that it reads the revision through repository.root.".to_owned(),
            ]
            .into_iter()
            .chain(lent.limitations())
            .collect(),
            check: None,
            prepared: Vec::new(),
            build_outputs: Vec::new(),
            files: Some(super::listing::files_list(&own_working)?),
            install_failed: false,
            borrowed: None,
            unprepared: None,
            _lent: vec![lent],
            _lease: None,
            _scratch: Vec::new(),
            _held: Vec::new(),
            scope: working.scope(&definition),
        };
        let probed = (|| {
            placement.build_outputs = self.build_outputs(&working, &definition, &mut placement)?;
            let argv = self.extractor_argv(&definition, &own, &placement)?;
            let request = self.placed_request(&definition, &mut placement)?;
            let extraction = self.run_request(&definition, &argv, request, &placement)?;
            let probed = self.extraction_document(&working, &own, &definition, digest, extraction, Origin::Ran(&placement))?;
            crate::determinism::variation(first, &probed)
        })();
        Ok(Some((own_files, probed, linked)))
    }
}

/// What [`Runner::verify_own_files`] found: the definition's own files the copy held, how the run from it differed (or
/// why it failed), and the lent packages linked to source outside the extractor's own code.
pub type OwnFilesVerification = (Vec<String>, Result<crate::determinism::Variation>, Vec<String>);

/// The extractor's own code, repository-relative: its declared sources and the command's arguments that are paths. A
/// renderer's or comparator's sources aren't among them.
pub(super) fn extractor_code(definition: &Value) -> Vec<String> {
    let declared = definition["extractor"]["sources"].as_array().into_iter().flatten();
    let commands = definition["extractor"]["command"].as_array().into_iter().flatten();
    let mut paths: Vec<String> = declared
        .filter_map(|path| crate::project::resolve(path.as_str()?).ok())
        .chain(
            commands
                .filter_map(Value::as_str)
                .filter(|argument| crate::project::path_argument(argument))
                .filter_map(|argument| crate::project::resolve(argument).ok()),
        )
        .filter(|path| !path.is_empty())
        .collect();
    paths.sort();
    paths.dedup();
    paths
}

/// Whether `path` (repository-relative), a workspace package's source, is the extractor's own code (`code`): inside
/// one of its paths, or a package holding one.
pub(super) fn is_own(code: &[String], path: &str) -> bool {
    super::scope::within(code, path)
        || (!path.is_empty() && code.iter().any(|inner| inner == path || inner.starts_with(&format!("{path}/"))))
}

mod loaded;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_extractors_own_code_leaves_out_a_renderers() {
        let definition = json!({"extractor": {"command": ["node", "tools/extract.mjs"], "sources": ["tools/lib"]},
            "renderer": {"sources": ["renderers/model"]}});
        let code = extractor_code(&definition);
        assert_eq!(code, ["tools/extract.mjs", "tools/lib"]);
        assert!(is_own(&code, "tools") && is_own(&code, "tools/lib/model"));
        assert!(!is_own(&code, "renderers/model") && !is_own(&code, ""));
    }
}
