//! Where `pr` reads projection definitions, so it can say where it looked for them.

use std::collections::BTreeSet;

use crate::runtime::Runner;

/// What `pr` reads definitions from, for messages that say where it looked.
pub(super) const COMMITTED_ONLY: &str = "projections pr reads only the definitions committed at the pull request's merge base and head, never a local checkout's working tree: commit a projection's definition to the base branch to review pull requests with it";

/// Why a pull request whose merge base and head define no projections has nothing to compare, naming the definition
/// files of theirs that aren't valid, when it can read them.
pub(super) fn nothing_to_compare(runner: &Runner, merge_base: &str, head: &str) -> String {
    let mut message = format!(
        "Neither the merge base ({merge_base}) nor the head ({head}) of the pull request defines any projections, so there is nothing to compare."
    );
    let invalid: BTreeSet<String> = [merge_base, head]
        .into_iter()
        .filter_map(|revision| runner.discover_all(revision).ok())
        .flat_map(|(_, invalid)| invalid)
        .filter_map(|file| file["path"].as_str().map(str::to_owned))
        .collect();
    if !invalid.is_empty() {
        let paths: Vec<&str> = invalid.iter().map(String::as_str).collect();
        message.push_str(&format!(" These definition files aren't valid: {}.", paths.join(", ")));
    }
    format!("{message} {COMMITTED_ONLY}")
}
