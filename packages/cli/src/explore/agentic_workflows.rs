//! `github-agentic-workflows` detects every markdown file beside the workflows (`.github/workflows/*.md`), such as a
//! README documenting the repository's Actions workflows, so a candidate keeps only the files the extractor reads as
//! agentic workflows: markdown other than a README whose front matter has `on`, by the extractor's own predicate.
//! Without one, the projection would show nothing at any revision.

use super::policies::Policy;
use std::path::Path;

/// The extractor this filters for.
const EXTRACTOR: &str = "github-agentic-workflows";

/// The largest file read, as the extractor reads at most.
const MAX_SOURCE: u64 = 32 * 1024 * 1024;

/// Proposed only where a file is an agentic workflow.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).detect(|scan, matched| workflows(scan.id, scan.root, matched))];

/// The files of `matched` the extractor reads as agentic workflows, when `extractor` is `github-agentic-workflows`;
/// else `matched` unchanged.
fn workflows<'a>(extractor: &str, root: &Path, matched: Vec<(&'a str, &'a String)>) -> Vec<(&'a str, &'a String)> {
    if extractor != EXTRACTOR {
        return matched;
    }
    let project = crate::project::directory(root);
    matched
        .into_iter()
        // The whole file, as the extractor reads it: front matter closed past a prefix would read as unclosed.
        .filter(|(_, file)| {
            super::files::whole(&project, file, MAX_SOURCE)
                .is_some_and(|text| projections_extractor_catalog::reads_agentic_workflow(file, &text))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use std::path::Path;

    fn proposal(root: &Path) -> Option<serde_json::Value> {
        let found = crate::explore::candidates(&crate::runtime::Runner::new(root.to_path_buf(), false), root).unwrap();
        found
            .into_iter()
            .find(|candidate| candidate["extractor"] == "github-agentic-workflows")
    }

    #[test]
    fn only_agentic_workflows_propose_the_extractor_never_a_readme() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let output = std::process::Command::new("git")
            .args(["init", "-q", "--template="])
            .current_dir(&root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        let write = |file: &str, text: &str| {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        // Documentation of the repository's Actions workflows, and a shared component without `on`: the extractor
        // reads no workflow in either.
        write(
            ".github/workflows/README.md",
            "# GitHub Actions Workflows\n\nWhat each workflow does.\n",
        );
        write(".github/workflows/ci.yml", "on: push\njobs: {}\n");
        write(".github/workflows/notes.md", "Release notes are drafted by hand.\n");
        write(".github/workflows/shared.md", "---\ntools:\n  github:\n---\nShared instructions.\n");
        // A shared component whose front matter closes past the start explore reads of most files.
        let padding = "# padding\n".repeat(32 * 1024);
        write(
            ".github/workflows/large.md",
            &format!("---\n{padding}tools:\n  github:\n---\nShared.\n"),
        );
        assert_eq!(proposal(&root), None);

        write(
            ".github/workflows/triage.md",
            "---\non:\n  issues:\n    types: [opened]\npermissions: read-all\n---\nTriage the issue.\n",
        );
        let proposed = proposal(&root).expect("an agentic workflow proposes the extractor");
        assert_eq!(proposed["basis"]["count"], 1, "{proposed}");
        assert_eq!(proposed["basis"]["examples"], json!([".github/workflows/triage.md"]), "{proposed}");
    }
}
