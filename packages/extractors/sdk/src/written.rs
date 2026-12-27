//! A declaration's written form (api/v0's `data.written`, docs/design/signature-pieces.md): its text as its language
//! writes it, as ordered fragments that join to exactly `data.signature`.

use crate::schema::api::WrittenFragment;

/// A declaration's written form, built a fragment at a time, so [`Written::signature`] and [`Written::fragments`]
/// (`data.written`) come from the same calls and always agree.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Written {
    fragments: Vec<WrittenFragment>,
}

impl Written {
    /// An empty written form.
    pub fn new() -> Self {
        Self::default()
    }

    /// Appends `text`, belonging to the `contract` structure `of` (a JSON Pointer) and of kind `kind`. Empty text
    /// appends nothing.
    pub fn push(&mut self, text: impl Into<String>, of: Option<&str>, kind: Option<&str>) -> &mut Self {
        let text = text.into();
        if !text.is_empty() {
            self.fragments.push(WrittenFragment {
                text,
                of: of.map(str::to_owned),
                kind: kind.map(str::to_owned),
            });
        }
        self
    }

    /// The declaration's text: the fragments' texts joined, `data.signature`.
    pub fn signature(&self) -> String {
        written_text(&self.fragments, None)
    }

    /// The fragments so far, in order: `data.written`.
    pub fn fragments(&self) -> &[WrittenFragment] {
        &self.fragments
    }

    /// The fragments, in order: `data.written`.
    pub fn into_fragments(self) -> Vec<WrittenFragment> {
        self.fragments
    }
}

/// Whether a fragment belonging to `of` belongs to `structure`: that pointer, or one inside it.
fn belongs_to(of: Option<&str>, structure: &str) -> bool {
    of.is_some_and(|of| {
        of.strip_prefix(structure)
            .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
    })
}

/// A written form's text: every fragment's joined, or, given a structure's JSON Pointer `of`, only the fragments that
/// belong to it (whose `of` is that pointer or one inside it).
pub fn written_text(fragments: &[WrittenFragment], of: Option<&str>) -> String {
    fragments
        .iter()
        .filter(|fragment| of.is_none_or(|structure| belongs_to(fragment.of.as_deref(), structure)))
        .map(|fragment| fragment.text.as_str())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const PARAMETERS: &str = "/signatures/0/parameters";

    #[test]
    fn a_written_forms_signature_is_its_fragments_text_and_a_structures_text_is_its_fragments() {
        let first = format!("{PARAMETERS}/0");
        let second = format!("{PARAMETERS}/1");
        let mut written = Written::new();
        written
            .push("fn ", None, Some("keyword"))
            .push("f", None, Some("name"))
            .push("(", Some(PARAMETERS), None)
            .push("a", Some(&first), Some("parameter"))
            .push(": ", Some(&first), None)
            .push("&str", Some(&format!("{first}/type")), Some("type"))
            .push(", ", Some(PARAMETERS), Some("separator"))
            .push("b", Some(&second), Some("parameter"))
            .push("", Some(&second), None)
            .push(": ", Some(&second), None)
            .push("u8", Some(&format!("{second}/type")), Some("type"))
            .push(")", Some(PARAMETERS), None)
            .push(" -> ", Some("/signatures/0"), None)
            .push("bool", Some("/signatures/0/returns"), Some("type"));
        assert_eq!(written.signature(), "fn f(a: &str, b: u8) -> bool");
        assert!(
            written.fragments().iter().all(|fragment| !fragment.text.is_empty()),
            "empty text appends nothing"
        );
        assert_eq!(
            written.fragments()[2],
            WrittenFragment {
                text: "(".into(),
                of: Some(PARAMETERS.into()),
                kind: None
            }
        );
        let fragments = written.clone().into_fragments();
        assert_eq!(written_text(&fragments, None), written.signature());
        assert_eq!(written_text(&fragments, Some(&second)), "b: u8");
        assert_eq!(written_text(&fragments, Some(PARAMETERS)), "(a: &str, b: u8)");
        assert_eq!(written_text(&fragments, Some("/signatures/0")), "(a: &str, b: u8) -> bool");
        // A pointer belongs to a structure segment by segment, never by a prefix of a segment.
        assert_eq!(written_text(&fragments, Some("/signatures/0/param")), "");
    }
}
