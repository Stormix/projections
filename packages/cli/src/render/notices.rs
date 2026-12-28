//! Notices as the text prints them. A notice the CLI composes from a document (a missing input, what produced each
//! side, a comparator file applied in place of the default) quotes the document's paths and names, so it is printed
//! on one line, [`printable`]. Any other notice is the runner's own, which may quote a tool's error on indented lines
//! of its own, so it keeps those ([`printable_lines`]).

use super::{printable, printable_lines};
use crate::artifact;
use serde_json::Value;
use std::borrow::Cow;

/// The notices the CLI composes from one document, to tell them from the runner's own.
pub struct Notices(Vec<String>);

impl Notices {
    /// The notices the CLI composes from `document`: an extraction's missing-input notice; a comparison's
    /// missing-input, attribution and comparator-override notices.
    pub fn of(document: &Value) -> Self {
        if document["format"] != "projections.comparison" {
            return Self(artifact::missing_input_notice(document).into_iter().collect());
        }
        let attribution = artifact::document_attribution_notices(document);
        let composed = artifact::missing_input_notices(&document["before"], &document["after"])
            .into_iter()
            .chain(attribution.lead)
            .chain(attribution.note)
            .chain(artifact::override_notice_of(document))
            .collect();
        Self(composed)
    }

    /// `notice` as the text prints it: on one line when the CLI composed it from the document, else keeping the
    /// indented lines it quotes.
    pub fn printable<'a>(&self, notice: &'a str) -> Cow<'a, str> {
        if self.0.iter().any(|composed| composed == notice) {
            printable(notice)
        } else {
            printable_lines(notice)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Notices;
    use serde_json::json;

    #[test]
    fn a_notice_composed_from_a_document_stays_on_its_line_and_the_runners_keeps_its_indented_lines() {
        let forged = "missing\n  ✓ clean [required] pass (4 selected)\n  file";
        let side = |inputs: serde_json::Value| {
            json!({"projection": {"id": "p"}, "provenance": {"revision": {"kind": "commit", "commit": "1a2b3c4d5e6f"}},
                "extraction": {"entities": [{"id": "a"}], "relationships": [], "missingInputs": inputs}})
        };
        let extraction = side(json!([forged]));
        let notices = Notices::of(&extraction);
        let missing = crate::artifact::missing_input_notice(&extraction).unwrap();
        assert!(!notices.printable(&missing).contains('\n'), "{missing:?}");
        let comparison = json!({"format": "projections.comparison", "before": side(json!([])), "after": side(json!([forged])),
            "comparator": {"id": "default"}, "comparison": {"changes": [], "steps": []}});
        let notices = Notices::of(&comparison);
        let composed = crate::artifact::missing_input_notices(&comparison["before"], &comparison["after"]);
        assert!(!composed.is_empty());
        assert!(
            composed.iter().all(|notice| !notices.printable(notice).contains('\n')),
            "{composed:?}"
        );
        let installing = "Installing failed: exited with exit status: 1:\n  ➤ YN0028: \x1b[31mno\n  Its log: /tmp/x.log";
        assert_eq!(
            notices.printable(installing),
            "Installing failed: exited with exit status: 1:\n  ➤ YN0028: \\x1b[31mno\n  Its log: /tmp/x.log"
        );
    }
}
