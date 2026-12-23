//! Stopping a projection that keeps failing, in a sweep that stops early ([`StopEarly`]): once its extractor timed out
//! on [`CONSECUTIVE_TIMEOUTS`] consecutive revisions, or failed the same way (for the same reason) on
//! [`CONSECUTIVE_FAILURES`] consecutive ones, or once comparing its two extractions of a change failed the same way on
//! [`CONSECUTIVE_FAILURES`] consecutive changes (its comparator ran out of memory, say), its remaining revisions are
//! skipped rather than extracted only to fail again. One that stopped on timeouts has its row reported again, as
//! `timedOut`, when the sweep ends; one that stopped on repeated failures is said in a note ([`Stops::notes`]), and
//! each revision it skipped says why.
//!
//! Revisions are consecutive among those the projection extracts, by their order ([`Stops::failed`]'s `index`), so a
//! revision it extracted in between, or hasn't finished, breaks a run; changes likewise among those it samples
//! ([`Stops::compare_failed`]'s `index`).

use super::constants::{MIN_COMMIT_ABBREVIATION, REVISION_PLACEHOLDER};
use super::{CONSECUTIVE_FAILURES, CONSECUTIVE_TIMEOUTS};
use crate::runtime::Prepared;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap},
    sync::Mutex,
};

/// When a sweep skips the rest of a projection's revisions because it keeps failing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StopEarly {
    /// Never: every revision is extracted, however often it fails.
    Never,
    /// Once it failed the same way on [`CONSECUTIVE_FAILURES`] consecutive revisions: each further extraction would
    /// only fail again. What `adopt` sweeps with: a timeout isn't a candidate that can't run, and its `timedOut` row
    /// would be a second row for the projection.
    OnRepeatedFailures,
    /// Also once its extractor timed out on [`CONSECUTIVE_TIMEOUTS`] consecutive revisions: what `explore --sweep`
    /// sweeps with, reporting the projection's row again, as `timedOut`.
    OnRepeatedFailuresOrTimeouts,
}

/// Each projection's failures in one sweep, to stop one that keeps failing.
pub(super) struct Stops {
    /// Which repeated failures have a projection's other revisions skipped.
    mode: StopEarly,
    /// Each projection's failures, by projection.
    projections: Mutex<HashMap<String, Projection>>,
}

/// One projection's failures in a sweep that stops early.
#[derive(Default)]
struct Projection {
    /// The revisions, by index, its extraction timed out on.
    revisions: BTreeSet<usize>,
    /// Why it first timed out.
    first: Option<String>,
    /// Whether it timed out on [`CONSECUTIVE_TIMEOUTS`] consecutive revisions, so the rest are skipped.
    stopped: bool,
    /// The revisions, by index, its extraction failed on without timing out, each with why.
    failures: BTreeMap<usize, String>,
    /// The changes, by index, comparing its extractions of failed on, each with why.
    comparisons: BTreeMap<usize, String>,
    /// Why it failed on [`CONSECUTIVE_FAILURES`] consecutive revisions or changes, the same each time, so the rest are
    /// skipped.
    repeated: Option<Repeated>,
    /// Revisions skipped once it stopped.
    skipped: BTreeSet<String>,
    /// Changes, by their before and after commits, whose cells were skipped once it stopped.
    skipped_changes: BTreeSet<(String, String)>,
}

impl Projection {
    fn stopped(&self) -> bool {
        self.stopped || self.repeated.is_some()
    }

    /// Records that it failed on the `index`th of `failures` for `reason`, stopping it, as failing on `step`, once
    /// that makes [`CONSECUTIVE_FAILURES`] consecutive ones for the same reason.
    fn record(&mut self, step: Step, index: usize, reason: String) {
        let failures = match step {
            Step::Extraction => &mut self.failures,
            Step::Comparison => &mut self.comparisons,
        };
        failures.insert(index, reason.clone());
        let same: BTreeSet<usize> = failures
            .iter()
            .filter(|(_, other)| **other == reason)
            .map(|(index, _)| *index)
            .collect();
        if self.repeated.is_none() && consecutive(&same, index) >= CONSECUTIVE_FAILURES {
            self.repeated = Some(Repeated { step, reason });
        }
    }
}

/// What a projection failed the same way on, [`CONSECUTIVE_FAILURES`] times running.
#[derive(Clone, Copy)]
enum Step {
    /// Extracting a revision (or materializing it to extract).
    Extraction,
    /// Comparing a change's two extractions, both made: its comparator, or reading what it compared.
    Comparison,
}

/// Why a projection stopped on repeated failures.
struct Repeated {
    step: Step,
    reason: String,
}

impl Repeated {
    /// What it failed on, [`CONSECUTIVE_FAILURES`] times running, as a sentence's start: `{id} failed …`.
    fn failed(&self) -> String {
        match self.step {
            Step::Extraction => format!("failed the same way on {CONSECUTIVE_FAILURES} consecutive revisions"),
            Step::Comparison => format!("failed the same way comparing {CONSECUTIVE_FAILURES} consecutive changes"),
        }
    }

    /// What it skipped, as the sweep's note says it: its other revisions, after failing on revisions, else its other
    /// changes.
    fn skipped(&self, projection: &Projection) -> String {
        match self.step {
            Step::Extraction => format!("its other {}", projection.skipped.len()),
            Step::Comparison => {
                let changes = projection.skipped_changes.len();
                format!("its other {changes} {}", plural(changes, "change", "changes"))
            }
        }
    }

    /// How many it skipped, as [`Repeated::skipped`] counts them.
    fn count(&self, projection: &Projection) -> usize {
        match self.step {
            Step::Extraction => projection.skipped.len(),
            Step::Comparison => projection.skipped_changes.len(),
        }
    }
}

fn plural<'a>(count: usize, one: &'a str, many: &'a str) -> &'a str {
    if count == 1 { one } else { many }
}

impl Stops {
    pub(super) fn new(mode: StopEarly) -> Self {
        Self {
            mode,
            projections: Mutex::new(HashMap::new()),
        }
    }

    /// Records that `id` failed to extract the `index`th of its revisions with `error`, described by `failure`,
    /// stopping it if its extractor timed out and that makes [`CONSECUTIVE_TIMEOUTS`] consecutive revisions, or it
    /// failed otherwise for the same reason ([`same_reason`]) as on the revisions just before or after, making
    /// [`CONSECUTIVE_FAILURES`].
    pub(super) fn failed(&self, id: &str, index: usize, error: &anyhow::Error, failure: &Value) {
        let timed_out = extractor_timed_out(error);
        let counted = match self.mode {
            StopEarly::Never => false,
            StopEarly::OnRepeatedFailures => !timed_out,
            StopEarly::OnRepeatedFailuresOrTimeouts => true,
        };
        if !counted {
            return;
        }
        let mut projections = self.projections.lock().unwrap();
        let projection = projections.entry(id.to_owned()).or_default();
        if !timed_out {
            projection.record(Step::Extraction, index, same_reason(failure));
            return;
        }
        projection.revisions.insert(index);
        projection
            .first
            .get_or_insert_with(|| failure["error"].as_str().unwrap_or_default().to_owned());
        projection.stopped |= consecutive(&projection.revisions, index) >= CONSECUTIVE_TIMEOUTS;
    }

    /// Records that comparing `id`'s extractions of both revisions of the `index`th of its changes failed for `reason`
    /// (its comparator ran out of memory, say), stopping it once it failed for the same reason on
    /// [`CONSECUTIVE_FAILURES`] consecutive changes: its comparator would only fail again on the next, after the
    /// extractions it needs, which can take minutes each. A change it doesn't sample (no `index`) counts for nothing.
    pub(super) fn compare_failed(&self, id: &str, index: Option<usize>, reason: &str) {
        let Some(index) = index.filter(|_| self.mode != StopEarly::Never) else {
            return;
        };
        let mut projections = self.projections.lock().unwrap();
        projections
            .entry(id.to_owned())
            .or_default()
            .record(Step::Comparison, index, reason.to_owned());
    }

    /// The failure to record for `id`'s cell on a change whose revisions it has both extracted, when its comparisons
    /// stopped it: its comparator would only fail again, though no extraction is left to skip (both were cached, or
    /// extracted before it stopped). `None` when they didn't stop it.
    pub(super) fn skip_comparison(&self, id: &str) -> Option<Value> {
        let projections = self.projections.lock().unwrap();
        let repeated = projections.get(id)?.repeated.as_ref()?;
        matches!(repeated.step, Step::Comparison)
            .then(|| json!({"error": format!("Skipped: it {} before this one: {}", repeated.failed(), repeated.reason), "skipped": true}))
    }

    /// Records `id`'s `cell` on the change from `before` to `after` when it was skipped.
    pub(super) fn skipped_change(&self, id: &str, before: &str, after: &str, cell: &Value) {
        if cell["skipped"] != true {
            return;
        }
        let mut projections = self.projections.lock().unwrap();
        if let Some(projection) = projections.get_mut(id) {
            projection.skipped_changes.insert((before.to_owned(), after.to_owned()));
        }
    }

    /// The failure to record for `id` at `commit` when `id` stopped, counting `commit` as skipped; `None` when it
    /// didn't stop.
    pub(super) fn skip(&self, id: &str, commit: &str) -> Option<Value> {
        let mut projections = self.projections.lock().unwrap();
        let projection = projections.get_mut(id).filter(|projection| projection.stopped())?;
        projection.skipped.insert(commit.to_owned());
        let error = match &projection.repeated {
            Some(repeated) if !projection.stopped => {
                format!("Skipped: it {} before this one: {}", repeated.failed(), repeated.reason)
            }
            _ => format!("Skipped: it timed out on {CONSECUTIVE_TIMEOUTS} consecutive revisions before this one"),
        };
        Some(json!({"error": error, "skipped": true}))
    }

    /// Reports the row of each projection that stopped on timeouts again, as `timedOut`.
    pub(super) fn report(&self, prepared: &[(String, Prepared)], on_row: &(dyn Fn(Value) + Sync)) {
        let projections = self.projections.lock().unwrap();
        for (id, definition) in prepared {
            let Some(projection) = projections.get(id).filter(|projection| projection.stopped) else {
                continue;
            };
            let skipped = projection.skipped.len();
            on_row(json!({
                "projection": id, "status": "timedOut",
                "requiresTrust": crate::extractors::requires_trust(&definition.definition),
                "timeouts": projection.revisions.len(), "skipped": skipped,
                "error": format!(
                    "It timed out on {CONSECUTIVE_TIMEOUTS} consecutive revisions, so its other {skipped} {} skipped. The first: {}",
                    if skipped == 1 { "was" } else { "were" },
                    projection.first.as_deref().unwrap_or_default()
                ),
            }));
        }
    }

    /// What the sweep says of each projection (in `prepared`'s order) that stopped on repeated failures, and skipped
    /// any revisions for it: how many, and why.
    pub(super) fn notes(&self, prepared: &[(String, Prepared)]) -> Vec<String> {
        let projections = self.projections.lock().unwrap();
        prepared
            .iter()
            .filter_map(|(id, _)| {
                let projection = projections.get(id).filter(|projection| !projection.stopped)?;
                let repeated = projection.repeated.as_ref()?;
                (repeated.count(projection) > 0).then(|| {
                    format!(
                        "{id} {}, so the sweep skipped {}: {}",
                        repeated.failed(),
                        repeated.skipped(projection),
                        repeated.reason
                    )
                })
            })
            .collect()
    }
}

/// What makes two failures the same, for [`CONSECUTIVE_FAILURES`]: the reason a summary gives (the extractor's own
/// words, chosen from its stderr), else the runner's error. Neither names the revision or where it was materialized.
pub(super) fn same_reason(failure: &Value) -> String {
    failure["reason"]
        .as_str()
        .or_else(|| failure["error"].as_str())
        .unwrap_or_default()
        .to_owned()
}

/// What makes two failed comparisons the same: a comparator that ran out of something the runtime bounds (its memory,
/// say) failed the same way whatever limit its input's size gave it, which its message names; any other failure, by its
/// whole message.
pub(super) fn comparison_reason(error: &anyhow::Error) -> String {
    match error
        .chain()
        .find_map(|cause| cause.downcast_ref::<crate::artifact::ComparatorFailed>())
    {
        Some(failed) if failed.out_of_bounds() => format!("{} failed ({})", failed.comparator, failed.code),
        _ => format!("{error:#}"),
    }
}

/// `text` with `commit`'s ID, whole or abbreviated to [`MIN_COMMIT_ABBREVIATION`] hex digits or more, replaced by
/// [`REVISION_PLACEHOLDER`], so a failure that names the revision it failed on (a Git command that timed out on it,
/// say) reads the same on every revision.
pub(super) fn without_revision(text: &str, commit: &str) -> String {
    let mut result = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find(|character: char| character.is_ascii_hexdigit()) {
        result.push_str(&rest[..start]);
        let length = rest[start..]
            .find(|character: char| !character.is_ascii_hexdigit())
            .unwrap_or(rest.len() - start);
        let digits = &rest[start..start + length];
        if digits.len() >= MIN_COMMIT_ABBREVIATION && commit.starts_with(digits) {
            result.push_str(REVISION_PLACEHOLDER);
        } else {
            result.push_str(digits);
        }
        rest = &rest[start + length..];
    }
    result.push_str(rest);
    result
}

/// Records `row` in `rows`, replacing an earlier row for its projection: a
/// projection that stopped on timeouts is reported again, as `timedOut`.
pub fn keep_row(rows: &Mutex<Vec<Value>>, row: Value) {
    let mut rows = rows.lock().unwrap();
    rows.retain(|kept| kept["projection"] != row["projection"]);
    rows.push(row);
}

/// Warns on stderr of each projection in `rows` that stopped on timeouts.
pub fn warn_timed_out(rows: &[Value]) {
    for row in rows.iter().filter(|row| row["status"] == "timedOut") {
        eprintln!(
            "projections: warning: {} timed out on {CONSECUTIVE_TIMEOUTS} consecutive revisions, so the sweep skipped its other {}: raise its execution.timeoutMs to sweep it",
            row["projection"].as_str().unwrap_or_default(),
            row["skipped"]
        );
    }
}

/// Whether an extraction failed because its extractor ran past its
/// `execution.timeoutMs`, not because Git, which has its own deadline, did
/// while materializing the revision.
pub(super) fn extractor_timed_out(error: &anyhow::Error) -> bool {
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<crate::runtime::ProcessFailure>())
        .any(|failure| failure.timed_out() && !failure.is_git())
}

/// Why a change failed when either of its revisions did: the first failure,
/// marked `skipped` when either revision was skipped (workers finish
/// revisions out of order, so one side can time out and the other be skipped).
pub(super) fn either(before: Option<Value>, after: Option<Value>) -> Value {
    let skipped = [&before, &after]
        .into_iter()
        .any(|failure| failure.as_ref().is_some_and(|failure| failure["skipped"] == true));
    let mut failure = before.or(after).unwrap_or_else(|| json!({"error": "Not extracted"}));
    if skipped {
        failure["skipped"] = json!(true);
    }
    failure
}

/// How many consecutive revisions in `revisions` run through `index`.
pub(super) fn consecutive(revisions: &BTreeSet<usize>, index: usize) -> usize {
    if !revisions.contains(&index) {
        return 0;
    }
    let before = (1..=index).take_while(|step| revisions.contains(&(index - step))).count();
    let after = (1..).take_while(|step| revisions.contains(&(index + step))).count();
    before + 1 + after
}
