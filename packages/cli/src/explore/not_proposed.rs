//! Projects explore found but didn't propose, each with the reason, so none is dropped silently: a Rust workspace's
//! library crates past its safety cap, for one. A proposer returns such a project among its candidates, marked with
//! [`MARK`]; [`split`] lists them apart.

use serde_json::Value;

/// The field a proposer marks a project it found but didn't propose with.
pub(super) const MARK: &str = "notProposed";

/// `found`'s candidates, and apart from them the projects marked not proposed (without the mark):
/// `{projection, extractor, project, reason}`.
pub(super) fn split(found: Vec<Value>) -> (Vec<Value>, Vec<Value>) {
    let (mut not_proposed, candidates): (Vec<Value>, Vec<Value>) = found.into_iter().partition(|candidate| candidate[MARK] == true);
    for found in &mut not_proposed {
        if let Some(fields) = found.as_object_mut() {
            fields.remove(MARK);
        }
    }
    (candidates, not_proposed)
}

/// The project at `project` that `extractor` would read as `id`, found but not proposed for `reason`, marked for
/// explore to list apart ([`MARK`]).
pub(super) fn entry(id: &str, extractor: &str, project: &str, reason: &str) -> Value {
    serde_json::json!({MARK: true, "projection": id, "extractor": extractor, "project": project, "reason": reason})
}

/// What explore found but didn't propose, as text: each with the reason.
pub fn text(not_proposed: &[Value]) -> String {
    if not_proposed.is_empty() {
        return String::new();
    }
    let mut text = String::from("\nNot proposed:\n");
    for found in not_proposed {
        text.push_str(&format!(
            "  {}  {}\n",
            found["projection"].as_str().unwrap_or_default(),
            found["reason"].as_str().unwrap_or_default()
        ));
    }
    text
}
