//! History sweeps: each projection across the repository's recent changes, so
//! people can see which projections show something on the changes this
//! repository actually makes before adopting any.
//!
//! The changes are the current branch's first-parent history: each
//! first-parent commit, whether a merge or a squash, compared with its first
//! parent, so a repository that merges, squashes or mixes the two has every
//! change it took swept. Every
//! revision is extracted with the working tree's definition, so a sweep tests
//! the projection being tuned. Extractions are cached by the definition's
//! digest and the revision's Git tree, each revision is materialized once for
//! every projection, and at most [`DEFAULT_CONCURRENCY`] extractor processes
//! run at once.
//!
//! Bot changes ([`bots`]) are sampled only after people's ([`humans`]), and
//! changes that only move versions ([`versions`]) like any other. Swept, both
//! count for less, or not at all, when projections are ranked ([`signal`]).
//! Neither changes an extraction, a comparison or a picture.

use crate::runtime::Runner;
use anyhow::Result;
use serde_json::{Value, json};
use std::{path::Path, sync::Arc};

mod advice;
pub mod blocked;
pub mod bots;
mod cache;
mod constants;
pub mod counts;
pub mod footprint;
mod humans;
mod lines;
mod log;
pub mod needs;
pub mod presence;
mod range;
mod ranges;
mod reason;
pub mod results;
mod reuse;
mod run;
pub mod sample;
pub mod signal;
mod stops;
mod titles;
mod versions;
mod window;
mod wording;

pub use lines::{Lines, signalled};
use log::{LOG_FORMAT, parse_log};
pub use titles::{history_note, merge_title};

pub use cache::Cache;
pub use range::{Adopting, Range, adopt_changes, record, recorded};
use reason::context;
pub use reason::failure_reason;
pub use results::Results;
pub use reuse::Swept;
pub use run::{comparison, prepare, run, run_prepared};
pub use stops::{StopEarly, keep_row, warn_timed_out};
pub use window::{Window, partial_note, shallow_note, shallow_window_note, since, spread, window_note};

/// Changes swept by default.
pub const DEFAULT_LAST: usize = 20;
/// Changes swept at most.
pub const MAX_LAST: usize = 100;
/// Extractor processes running at once, by default.
pub const DEFAULT_CONCURRENCY: usize = 2;
/// Consecutive revisions a projection's extraction may time out on before a
/// sweep that stops early skips its remaining revisions ([`stops`]).
pub const CONSECUTIVE_TIMEOUTS: usize = 3;
/// Consecutive revisions a projection's extraction may fail on the same way (for the same reason) before a sweep
/// that stops early skips its remaining revisions ([`stops`]): the same failure three times running is what the
/// projection does here (a public API no package declares, a missing tool), not something about one change, and each
/// further extraction would only fail again.
pub const CONSECUTIVE_FAILURES: usize = 3;

/// One change to sweep: a revision compared with the one before it.
#[derive(Clone, Debug)]
pub struct Change {
    pub before: String,
    pub after: String,
    pub title: String,
    /// The pull request number its message names (`#123`), if any.
    pub number: Option<u64>,
    /// `merge` (a merge commit) or `commit`.
    pub kind: &'static str,
    pub date: String,
    /// Who made it: a commit's author, or the author of the pull request a merge merged.
    pub author: Option<String>,
    /// Whether a bot made it ([`bots`]), so it counts for less when projections are ranked.
    pub bot: bool,
}

impl Change {
    pub fn json(&self) -> Value {
        let mut value = json!({"before": self.before, "after": self.after, "title": self.title,
            "number": self.number, "kind": self.kind, "date": self.date, "bot": self.bot});
        if let Some(author) = &self.author {
            value["author"] = json!(author);
        }
        value
    }

    /// How a change reads: `#123`, else the short commit.
    pub fn label(&self) -> String {
        self.number
            .map_or_else(|| self.after[..self.after.len().min(8)].to_owned(), |number| format!("#{number}"))
    }
}

/// The last `last` changes into `HEAD`: its last first-parent commits, each
/// one change whether it is a merge or a squash (or a rebased or pushed
/// commit), compared with its first parent. With `since` (a resolved window),
/// they are `last` changes spaced evenly across every first-parent commit since
/// it starts, so a busy repository's sweep covers weeks rather than its last
/// few hours.
pub fn changes(runner: &Runner, root: &Path, last: usize, since: Option<&Window>) -> Result<Vec<Change>> {
    let last = last.clamp(1, MAX_LAST);
    if let Some(since) = since {
        return window::changes(runner, root, last, since);
    }
    let count = last.to_string();
    let args = ["log", "-z", "--first-parent", "--max-count", &count, LOG_FORMAT, "HEAD"];
    Ok(parse_log(runner, root, &runner.git_text(root, &args)?))
}

/// The projections a sweep tries by default: in a repository that defines its
/// own, those plus the candidates; otherwise just the candidates. A definition
/// file that isn't valid is tried too, so its row fails with the validation
/// error, as it does when `-p` names it, rather than being left out; and so is
/// a candidate no definition stands for (by its ID, or the one that adopted
/// it), so its row says why rather than the candidate vanishing.
pub fn projections(runner: &Runner, candidates: &[Value]) -> Result<Vec<String>> {
    let root = runner.repository_root()?;
    let authored = crate::workspace::authored(&root);
    let (definitions, invalid) = runner.discover_all("working-tree")?;
    let defined = |id: &Value| definitions.iter().chain(&invalid).any(|definition| definition["id"] == *id);
    let missing: Vec<&Value> = candidates
        .iter()
        .filter(|candidate| !defined(&candidate["id"]) && !defined(&candidate["adopted"]))
        .map(|candidate| &candidate["id"])
        .collect();
    let mut seen = std::collections::BTreeSet::new();
    Ok(definitions
        .iter()
        .filter(|definition| authored || candidates.iter().any(|candidate| candidate["id"] == definition["id"]))
        .chain(&invalid)
        .map(|item| &item["id"])
        .chain(missing)
        .filter_map(|id| id.as_str().map(str::to_owned))
        .filter(|id| seen.insert(id.clone()))
        .collect())
}

/// A sweep's request.
pub struct Request<'a> {
    /// Projections the working tree defines (trials included).
    pub projections: Vec<String>,
    pub changes: Vec<Change>,
    pub cache: &'a Cache,
    pub concurrency: usize,
    /// When to skip a projection's remaining revisions because it keeps failing ([`StopEarly`]): it failed the same way
    /// on [`CONSECUTIVE_FAILURES`] consecutive ones, which the sweep's notes say; or, with
    /// [`StopEarly::OnRepeatedFailuresOrTimeouts`], its extraction timed out on [`CONSECUTIVE_TIMEOUTS`] consecutive
    /// ones, when its row is reported again, as `timedOut`, when the sweep ends.
    pub stop_early: StopEarly,
    /// The latest sweep's kept results, to reuse the cells that still match instead of extracting them again.
    pub reuse: Option<&'a Results>,
    /// Each projection's own sample of `changes`; without one, a projection sweeps every change.
    pub sampling: Option<&'a sample::Sampling>,
}

/// A cell's key among a sweep's comparisons: `projection|before|after`.
pub fn cell_key(cell: &Value) -> String {
    let text = |key: &str| cell[key].as_str().unwrap_or_default();
    format!("{}|{}|{}", text("projection"), text("before"), text("after"))
}

/// A finished cell: one projection on one change.
pub struct Cell {
    pub value: Value,
    /// The comparison, when the projection changed.
    pub comparison: Option<Arc<Value>>,
    /// Whether it was reused from the latest sweep's kept results rather than swept.
    pub reused: bool,
}

/// A sweep's results as text: per projection, best signal first, the changes
/// it showed something on (of those it sampled from the `window`'s, when it
/// sampled) and what its signal means; then which are worth a look, which are
/// likely noise and which never changed.
pub fn text(changes: &[Change], rows: &[Value], cells: &[Value], window: Option<usize>) -> String {
    let mut text = format!(
        "Swept {} recent change{}:\n",
        changes.len(),
        if changes.len() == 1 { "" } else { "s" }
    );
    if let Some(note) = bots::note(changes.iter().filter(|change| change.bot).count(), changes.len()) {
        text.push_str(&format!("  {note}\n"));
    }
    let ranked = signal::ranked(rows, &cells.iter().collect::<Vec<_>>(), window);
    for (row, tally) in &ranked {
        let id = row["projection"].as_str().unwrap_or_default();
        let Some(tally) = tally else {
            let outcome = match row["status"].as_str() {
                Some("failed") => "failed",
                Some("timedOut") => "timed out",
                Some(blocked::STATUS) => blocked::STATUS,
                _ => "skipped",
            };
            text.push_str(&format!("  {id}: {outcome}. {}\n", row["error"].as_str().unwrap_or_default()));
            continue;
        };
        row_text(&mut text, row, tally, changes, cells);
    }
    let advice = signal::advice(&ranked);
    if !advice.is_empty() {
        text.push('\n');
        text.push_str(&advice);
    }
    if let Some(summary) = failures(cells) {
        text.push('\n');
        text.push_str(&summary);
        text.push('\n');
    }
    text
}

/// How many of a sweep's cells failed, and the first reason, when any did.
pub fn failures(cells: &[Value]) -> Option<String> {
    let failed: Vec<&Value> = cells.iter().filter(|cell| cell["status"] == "failed").collect();
    let first = failed.first()?;
    let reason = failure_reason(first);
    let projection = first["projection"].as_str().unwrap_or_default();
    Some(if every_cell_failed(cells) {
        format!(
            "Every extraction failed ({} of {}), so this sweep shows nothing. The first, {projection}: {reason}",
            failed.len(),
            cells.len()
        )
    } else {
        format!(
            "{} of {} extractions failed. The first, {projection}: {reason}",
            failed.len(),
            cells.len()
        )
    })
}

/// Whether a sweep ran cells and every one failed.
pub fn every_cell_failed(cells: &[Value]) -> bool {
    !cells.is_empty() && cells.iter().all(|cell| cell["status"] == "failed")
}

/// A ready projection's lines: the changes it changed on, its signal and why it first failed.
fn row_text(text: &mut String, row: &Value, tally: &signal::Tally, changes: &[Change], cells: &[Value]) {
    let id = row["projection"].as_str().unwrap_or_default();
    if tally.signal == signal::Signal::Blocked {
        text.push_str(&blocked::text(id, tally, cells));
        text.extend(needs::failed_text(row).map(|needs| format!("    {needs}\n")));
        return;
    }
    if tally.failed > 0
        && let Some(needs) = needs::failed_text(row)
    {
        text.push_str(&format!("    {needs}\n"));
    }
    // Said when changes touching what it reads were fewer than the window's; else the window's note says it all.
    let sampled = sample::sampled_text(row)
        .filter(|_| tally.touch.is_some_and(|touch| touch.touching < touch.window))
        .map(|sampled| format!(" ({sampled})"))
        .unwrap_or_default();
    // Changes outside its relevance hints only check them, said apart below.
    let (beyond, mine): (Vec<&Value>, Vec<&Value>) = cells
        .iter()
        .filter(|cell| cell["projection"] == id)
        .partition(|cell| cell["outsideHints"] == true);
    let changed: Vec<String> = changes
        .iter()
        .filter_map(|change| {
            let cell = mine.iter().find(|cell| cell["after"] == change.after.as_str())?;
            (cell["status"] == "changed" && cell["versionOnly"] != true && !presence::outside(cell)).then(|| {
                format!(
                    "{} ({}; {} step{}{})",
                    change.label(),
                    counts::text(&cell["counts"]),
                    cell["steps"],
                    if cell["steps"] == 1 { "" } else { "s" },
                    if change.bot { ", bot update" } else { "" }
                )
            })
        })
        .collect();
    let bumped: Vec<String> = changes
        .iter()
        .filter(|change| {
            mine.iter()
                .any(|cell| cell["after"] == change.after.as_str() && cell["versionOnly"] == true)
        })
        .map(Change::label)
        .collect();
    // Failures first, with their count, so a projection that failed is never read as one that showed nothing.
    let failed = match mine.iter().find(|cell| cell["status"] == "failed") {
        Some(cell) if tally.signal == signal::Signal::Failed => format!("{}: {}", tally.failed_text(), failure_reason(cell)),
        Some(cell) => format!("partial, {}: {}; ", tally.failed_text(), failure_reason(cell)),
        None => String::new(),
    };
    let ran = if tally.failed > 0 {
        format!("the {} it ran on", tally.judged)
    } else {
        tally.swept().to_string()
    };
    text.push_str(&if tally.signal == signal::Signal::Failed {
        format!("  {id}: {failed}\n")
    } else if tally.swept() == 0 {
        format!("  {id}: {}\n", sample::sampled_text(row).unwrap_or_default())
    } else {
        format!(
            "  {id}: {failed}changed in {} of {ran}{sampled}{}{}{}\n",
            changed.len(),
            if changed.is_empty() {
                String::new()
            } else {
                format!(": {}", changed.join(", "))
            },
            if bumped.is_empty() {
                String::new()
            } else {
                format!("; only versions on {}", bumped.join(", "))
            },
            presence::text(&mine, changes),
        )
    });
    if let Some(note) = signal::note(tally) {
        text.push_str(&format!("    {note}\n"));
    }
    if let Some(note) = wording::beyond_hints(&beyond, changes) {
        text.push_str(&format!("    {note}\n"));
    }
    // Why it failed, on a change outside its relevance hints when it failed on no other.
    if let Some(cell) = mine.iter().chain(&beyond).find(|cell| cell["status"] == "failed") {
        for line in context(cell, &failure_reason(cell)) {
            text.push_str(&format!("      {line}\n"));
        }
    }
}

#[cfg(test)]
mod tests;
