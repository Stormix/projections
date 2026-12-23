//! What `adopt` prints without `--json`.

use super::{NotAdopted, text};
use serde_json::Value;

/// What `adopt` prints without `--json`: what it adopted (`result`), each of its `notes` and why each candidate in
/// `not_adopted` was left out, then, when it `adopted` any, what to do next.
pub fn adopted_text(result: &Value, notes: &[String], not_adopted: &[NotAdopted], adopted: bool, dry_run: bool) -> String {
    let mut text = text(result, dry_run);
    for note in notes.iter().chain(not_adopted.iter().map(|left_out| &left_out.message)) {
        text.push_str(&format!("note: {note}\n"));
    }
    // With nothing adopted, there's nothing to write or commit: the error says so.
    if adopted {
        text.push_str(if dry_run {
            "\nNothing was written. Adopt them: rerun without --dry-run.\n"
        } else {
            "\nCommit these files. See one in the viewer: `projections view show -p <id> --open`. Add them to CI with your coding agent: `projections help agents ci`.\n"
        });
    }
    text
}
