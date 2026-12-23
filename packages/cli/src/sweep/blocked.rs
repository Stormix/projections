//! Candidates that can't run here, as the sweep's own extractions show: one whose every extraction failed is `blocked`,
//! with its first error, rather than `ready` with a signal. Explore can't predict every setup a candidate needs (a
//! repository's own code generation, a package it never installed), and a candidate no change touched is tried only on
//! changes outside its relevance hints, so without this one whose only extraction failed read as `ready` and `quiet`.
//! It costs no extraction and holds for every ecosystem. `-p <id>` still sweeps one.

use super::signal::{Signal, Tally};
use super::{context, failure_reason};
use serde_json::{Value, json};

/// The status of a candidate whose every extraction failed ([`Signal::Blocked`]).
pub const STATUS: &str = "blocked";

/// The first error of `projection`'s extractions, worded as [`failure_reason`] words a cell's: of a change it sampled by
/// its relevance hints when one failed, else of one outside them; and of one it extracted before one it skipped once it
/// stopped ([`super::stops`]), which only says it stopped.
pub fn first_error<'a>(projection: &str, cells: impl IntoIterator<Item = &'a Value>) -> Option<String> {
    let failed: Vec<&Value> = cells
        .into_iter()
        .filter(|cell| cell["projection"] == projection && cell["status"] == "failed")
        .collect();
    let extracted = |cell: &&&Value| cell["skipped"] != true;
    let hinted = |cell: &&&Value| cell["outsideHints"] != true;
    failed
        .iter()
        .find(|cell| extracted(cell) && hinted(cell))
        .or_else(|| failed.iter().find(extracted))
        .or_else(|| failed.iter().find(hinted))
        .or(failed.first())
        .map(|cell| failure_reason(cell))
}

/// `row`, a ready candidate's, as a blocked one when its `tally` says every extraction failed: its status `blocked`
/// and its `error` the first of them, with no signal. Its counts stay.
pub fn mark<'a>(row: &mut Value, tally: &Tally, cells: impl IntoIterator<Item = &'a Value>) {
    if tally.signal != Signal::Blocked {
        return;
    }
    let id = row["projection"].as_str().unwrap_or_default().to_owned();
    row["status"] = json!(STATUS);
    let error = first_error(&id, cells).unwrap_or_else(|| "every extraction failed".to_owned());
    // The needs explore reported for it, which may be why ([`super::needs::failed_text`]), after an error that may end
    // its own sentence (the lockfile note does).
    row["error"] = json!(match super::needs::failed_text(row) {
        Some(needs) => format!("{}. And {needs}", error.trim_end_matches('.')),
        None => error,
    });
    if let Some(object) = row.as_object_mut() {
        object.remove("signal");
    }
}

/// Of `rows`, the ready candidates whose every extraction (of `cells`) failed, with their first errors. How often changes
/// touch them doesn't matter to that.
pub fn among(rows: &[Value], cells: &[Value]) -> Vec<(String, String)> {
    let ready: Vec<String> = rows
        .iter()
        .filter(|row| row["status"] == "ready")
        .filter_map(|row| row["projection"].as_str().map(str::to_owned))
        .collect();
    of(&ready, cells)
}

/// Of `ids`, those whose every extraction (of `cells`) failed, with their first errors: none for one `cells` doesn't
/// hold.
pub fn of(ids: &[String], cells: &[Value]) -> Vec<(String, String)> {
    ids.iter()
        .filter(|id| super::signal::tally(id, cells, None).signal == Signal::Blocked)
        .map(|id| (id.clone(), first_error(id, cells).unwrap_or_default()))
        .collect()
}

/// Whose extractions of a candidate adopt skips all failed.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Swept {
    /// A sweep whose results are kept: the latest `explore --sweep`, or an earlier adopt's own.
    Kept,
    /// The adopt saying so, just now: a candidate the latest sweep didn't try (one it left out for an unmet need, say)
    /// or whose kept results it couldn't reuse.
    Now,
}

/// What adopting says of a candidate it skips because every extraction of it failed: whose extractions they were
/// (`swept`), the first `error`, and the needs explore reported for it (`reported`: its candidate, or its sweep row),
/// which may be why. One never swept is adopted, or swept by adopt first; one with an unmet need that doesn't block
/// (an install, say) is tried, as `-p` tries it, since a need can be reported wrongly. One with a need explore marks
/// blocking is left out before any sweep ([`crate::onboard::unmet`]).
pub fn not_adopted(id: &str, error: &str, swept: Swept, reported: Option<&Value>) -> String {
    let whose = match swept {
        Swept::Kept => "every extraction of it failed when it was last swept",
        Swept::Now => "every extraction of it adopt just made failed",
    };
    let needs = reported
        .and_then(super::needs::failed_text)
        .map(|needs| format!(" And {needs}."))
        .unwrap_or_default();
    format!(
        "{id} isn't adopted: {whose}, so it can't run here as proposed. The first error: {}.{needs} Once that's fixed, sweep it again with `projections explore --sweep -p {id}`",
        error.trim_end_matches('.')
    )
}

/// A blocked candidate's lines in a sweep's text: its first error, what that means, and what it said around it.
pub fn text(id: &str, tally: &Tally, cells: &[Value]) -> String {
    let mut text = format!("  {id}: {STATUS}: {}\n", first_error(id, cells).unwrap_or_default());
    if let Some(note) = super::signal::note(tally) {
        text.push_str(&format!("    {note}\n"));
    }
    let failed = |cell: &&Value| cell["projection"] == id && cell["status"] == "failed";
    if let Some(cell) = cells
        .iter()
        .find(|cell| failed(cell) && cell["skipped"] != true)
        .or_else(|| cells.iter().find(failed))
    {
        for line in context(cell, &failure_reason(cell)) {
            text.push_str(&format!("      {line}\n"));
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_blocked_rows_error_and_needs_join_with_one_period() {
        // The lockfile note ends its own sentence, so the needs follow it with one period, not two.
        let reason = "module lookup disabled by GOPROXY=off. This commit's lockfiles differ from the working tree's (go.sum), and it used the working tree's packages: declare prepare steps in .github/projections/environment.json so a workspace installs its own.";
        let cells = [json!({"projection": "go-public-api", "status": "failed", "reason": reason})];
        let mut row = json!({"projection": "go-public-api", "status": "ready", "signal": "failed",
                             "needs": [{"kind": "network", "message": "downloads modules"}]});
        mark(&mut row, &super::super::signal::tally("go-public-api", &cells, None), &cells);
        assert_eq!(row["status"], STATUS);
        let error = row["error"].as_str().unwrap();
        assert!(
            error.ends_with("installs its own. And explore reported it needs, which may be why: downloads modules"),
            "{error}"
        );
        assert!(row.get("signal").is_none());
    }
}
