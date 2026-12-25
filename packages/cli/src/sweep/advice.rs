//! The closing advice for a ranked sweep ([`advice`]): what its projections' signals ([`super::signal`]) say to do,
//! together.

use super::signal::{Signal, Tally, of_row};
use serde_json::Value;

/// The closing advice for a ranked sweep: which projections are worth a look,
/// which are likely noise, which never changed and which failed.
pub fn advice(ranked: &[(&Value, Option<Tally>)]) -> String {
    let names = |wanted: &[Signal]| -> Vec<&str> {
        ranked
            .iter()
            .filter(|(_, tally)| tally.is_some_and(|tally| wanted.contains(&tally.signal)))
            .filter_map(|(row, _)| row["projection"].as_str())
            .collect()
    };
    let mut lines = Vec::new();
    let worth = names(&[Signal::Rare, Signal::Steady]);
    if !worth.is_empty() {
        lines.push(format!("Worth a look: {}.", worth.join(", ")));
    }
    let noisy = names(&[Signal::Noisy]);
    if !noisy.is_empty() {
        lines.push(format!("Likely noise (changed on nearly every change): {}.", noisy.join(", ")));
    }
    let quiet = |bumped: bool| -> Vec<&str> {
        ranked
            .iter()
            .filter(|(_, tally)| {
                tally.is_some_and(|tally| {
                    tally.signal == Signal::Quiet && tally.bots == 0 && tally.changed_beyond_hints == 0 && (tally.versions > 0) == bumped
                })
            })
            .filter_map(|(row, _)| row["projection"].as_str())
            .collect()
    };
    let bumped = quiet(true);
    if !bumped.is_empty() {
        lines.push(format!(
            "Only versions changed (dependency or action bumps): {}.",
            bumped.join(", ")
        ));
    }
    let botted = names_where(ranked, |tally| tally.signal == Signal::Quiet && tally.bots > 0);
    if !botted.is_empty() {
        lines.push(format!("Changed only on bot updates: {}.", botted.join(", ")));
    }
    let missed = names_where(ranked, |tally| {
        tally.signal == Signal::Quiet && tally.bots == 0 && tally.changed_beyond_hints > 0
    });
    if !missed.is_empty() {
        lines.push(format!(
            "Changed only outside their relevance hints (widen them and sweep again): {}.",
            missed.join(", ")
        ));
    }
    let quiet = quiet(false);
    if !quiet.is_empty() {
        lines.push(format!("Never changed here: {}.", quiet.join(", ")));
    }
    let failed = |signal: Signal| -> Vec<String> {
        ranked
            .iter()
            .filter_map(|(row, tally)| Some((row["projection"].as_str()?, tally.filter(|tally| tally.signal == signal)?)))
            .map(|(id, tally)| format!("{id} ({})", tally.failed_text()))
            .collect()
    };
    let partial = failed(Signal::Partial);
    if !partial.is_empty() {
        lines.push(format!("Failed on some changes, so not judged: {}.", partial.join(", ")));
    }
    let failed = failed(Signal::Failed);
    if !failed.is_empty() {
        lines.push(format!("Failed on every change: {}.", failed.join(", ")));
    }
    let blocked = names(&[Signal::Blocked]);
    if !blocked.is_empty() {
        lines.push(format!(
            "Blocked (every extraction failed, so they can't run here as defined; adopt skips them): {}.",
            blocked.join(", ")
        ));
    }
    let unmet: Vec<&str> = ranked
        .iter()
        .filter(|(row, _)| super::needs::left_out(row))
        .filter_map(|(row, _)| row["projection"].as_str())
        .collect();
    if !unmet.is_empty() {
        lines.push(format!(
            "Not swept, as explore found they can't run yet (do what each needs, or name one with -p to sweep it anyway): {}.",
            unmet.join(", ")
        ));
    }
    let unswept: Vec<&str> = ranked
        .iter()
        .filter(|(row, tally)| tally.is_none() && of_row(row, None) == Some(Signal::Failed))
        .filter_map(|(row, _)| row["projection"].as_str())
        .collect();
    if !unswept.is_empty() {
        lines.push(format!("Failed before sweeping any change: {}.", unswept.join(", ")));
    }
    if worth.is_empty() && !(noisy.is_empty() && quiet.is_empty() && bumped.is_empty() && botted.is_empty()) {
        lines.push(
            "None of these singles out particular changes: build a projection of what this repository is about (projections help agents create-projection)."
                .to_owned(),
        );
    }
    lines.iter().map(|line| format!("{line}\n")).collect()
}

/// The projections whose tallies `wanted` accepts, in ranked order.
fn names_where<'a>(ranked: &[(&'a Value, Option<Tally>)], wanted: impl Fn(&Tally) -> bool) -> Vec<&'a str> {
    ranked
        .iter()
        .filter(|(_, tally)| tally.as_ref().is_some_and(&wanted))
        .filter_map(|(row, _)| row["projection"].as_str())
        .collect()
}
