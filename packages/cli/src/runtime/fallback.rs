//! Where a comparison looks for a projection's definition when neither compared revision has one, and how it says it
//! found none.

use anyhow::Result;

use super::{Runner, compare::WORKING_TREE};

/// That a revision doesn't define a projection and no built-in stands in for it: the failure that is a projection
/// being defined nowhere, not one whose definition couldn't be read or isn't valid.
#[derive(Debug)]
pub(super) struct Undefined(pub(super) String);

impl std::fmt::Display for Undefined {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Undefined {}

impl Runner {
    /// Whether this repository has a working tree: a bare one doesn't.
    pub(super) fn has_working_tree(&self) -> Result<bool> {
        Ok(self.git_text(&self.repository_root()?, &["rev-parse", "--is-bare-repository"])? != "true")
    }

    /// The references a comparison can take a definition from when neither compared revision has one, with what to
    /// call each: the working tree, unless the repository is bare, and `HEAD`, once it has a commit.
    pub(super) fn fallback_references(&self) -> Vec<(&'static str, &'static str)> {
        let mut references = Vec::new();
        if self.has_working_tree().unwrap_or(false) {
            references.push((WORKING_TREE, "the working tree"));
        }
        if self.repository_root().is_ok_and(|root| self.resolve(&root, "HEAD").is_ok()) {
            references.push(("HEAD", "HEAD"));
        }
        references
    }

    /// That projection `id` is defined at neither compared revision, nor at any of the `read` places
    /// ([`Runner::fallback_references`]): every place it read, then, when the revision's definition is `missing`
    /// ([`Undefined`]) rather than unreadable or not valid, [`Runner::undefined_note`], if there is one.
    pub(super) fn undefined_message(&self, id: &str, read: &[(&str, &str)], missing: bool) -> String {
        let revisions = "the base or the head revision";
        let message = match read {
            [] => format!("Projection {id} is not defined at {revisions}"),
            [(_, place)] => format!("Projection {id} is not defined at {revisions}, or {place}"),
            [(_, first), (_, second), ..] => format!("Projection {id} is not defined at {revisions}, {first} or {second}"),
        };
        match (&self.undefined_note, missing) {
            (Some(note), true) => format!("{message}. {note}"),
            _ => message,
        }
    }
}
