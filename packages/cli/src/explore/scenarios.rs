//! `renderer-scenarios` proposals need `projections.scenarios` documents: its detection pattern matches every
//! `scenarios.json`, so a candidate keeps only those the extractor reads, rather than leaves out. A test suite's own
//! `scenarios.json` (an evaluation harness's cases) isn't one, and a proposal of only those would extract nothing.

use super::policies::Policy;
use std::path::Path;

const EXTRACTOR: &str = "renderer-scenarios";

/// The largest document read, as the extractor's own limit: one is parsed whole, so its start isn't enough.
const MAX_DOCUMENT: u64 = 32 * 1024 * 1024;

/// Proposed only for the `projections.scenarios` documents.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).detect(|scan, matched| documents(scan.root, matched))];

/// The files of `matched` that are `projections.scenarios` documents.
fn documents<'a>(root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    let project = crate::project::directory(root);
    matched
        .into_iter()
        .filter(|(_, file)| {
            super::files::whole(&project, file, MAX_DOCUMENT)
                .is_some_and(|text| projections_extractor_catalog::candidacy::declares_renderer_scenarios(&text))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::{EXTRACTOR, documents};
    use std::fs;

    /// What n8n's instance-ai evaluations keep in their own `scenarios.json` files.
    const EVALUATION: &str = r#"[{"name": "creates a workflow", "prompt": "Build a workflow", "expected": {"nodes": 2}}]"#;

    #[test]
    fn only_projections_scenarios_documents_are_proposed() {
        let root = tempfile::tempdir().unwrap();
        let mut files = vec![];
        for (file, text) in [
            (
                "renderers/graph/scenarios.json",
                r#"{"format": "projections.scenarios", "version": 0, "scenarios": []}"#,
            ),
            ("evaluations/instance-ai/scenarios.json", EVALUATION),
            ("evaluations/other/scenarios.json", r#"{"format": "other", "scenarios": []}"#),
            ("broken/scenarios.json", "{"),
        ] {
            let path = root.path().join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, text).unwrap();
            files.push(file.to_owned());
        }
        let matched: Vec<_> = files.iter().map(|file| ("**/scenarios.json", file)).collect();
        assert_eq!(documents(root.path(), matched), [("**/scenarios.json", &files[0])]);
    }

    #[test]
    fn a_repository_of_other_scenarios_files_is_not_proposed_it() {
        let root = tempfile::tempdir().unwrap();
        let root = fs::canonicalize(root.path()).unwrap();
        let init = std::process::Command::new("git")
            .args(["init", "-q", "--template="])
            .current_dir(&root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .status()
            .unwrap();
        assert!(init.success());
        let path = root.join("packages/instance-ai/evaluations/scenarios.json");
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, EVALUATION).unwrap();
        let candidates = crate::explore::candidates(&crate::runtime::Runner::new(root.clone(), false), &root).unwrap();
        assert!(
            candidates.iter().all(|candidate| candidate["extractor"] != EXTRACTOR),
            "{candidates:?}"
        );
    }
}
