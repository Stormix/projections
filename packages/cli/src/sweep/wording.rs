//! What a sweep's signals mean, in words: a projection's note under its row ([`note`]). The closing advice is in
//! [`super::advice`].

use super::Change;
use super::signal::{Signal, Tally};
use serde_json::Value;

/// What a tally means, in words, when it means something: why a noisy
/// projection is likely noise, that a quiet one showed nothing, and that one
/// that failed isn't judged.
pub fn note(tally: &Tally) -> Option<String> {
    match tally.signal {
        Signal::Blocked => Some(format!(
            "{}{}, so it can't run here as defined, whatever explore predicted: meet what the error says, then sweep it again with -p",
            match tally.failed + tally.failed_beyond_hints {
                1 => "its only extraction failed".to_owned(),
                count => format!("every one of its {count} extractions failed"),
            },
            match tally.failed_beyond_hints {
                0 => String::new(),
                1 if tally.failed == 0 => " (on a change outside its relevance hints)".to_owned(),
                outside => format!(" ({outside} on changes outside its relevance hints)"),
            }
        )),
        Signal::Failed => Some(format!(
            "failed on every one of these {} changes, so it shows nothing yet: fix the failure and sweep again",
            tally.swept()
        )),
        Signal::Partial => Some(format!(
            "failed on {} of {} changes, so it isn't judged: fix the failures and sweep again",
            tally.failed,
            tally.swept()
        )),
        Signal::Noisy => Some(format!(
            "likely noise: it changed on {} of {} changes{}, so it doesn't single out the ones that reshape what it shows. \
             Adopt it only if every change really does; for a custom extractor, look for data that changes for unrelated reasons",
            tally.changed,
            tally.judged,
            touched_text(tally)
        )),
        Signal::Quiet if tally.changed_beyond_hints > 0 => Some(
            "changed only on changes outside its relevance hints, which don't count toward its signal: widen its definition's `relevance` (below) and sweep again"
                .to_owned(),
        ),
        Signal::Quiet if tally.touch.is_some_and(|touch| touch.touching == 0) && tally.beyond_hints + tally.failed_beyond_hints > 0 => {
            Some(format!(
                "none of these {} changes touched its relevance hints{}: nothing to show unless older or other changes touch what it reads (--since sweeps more)",
                tally.touch.map_or(0, |touch| touch.window),
                checked_outside(tally)
            ))
        }
        Signal::Quiet if tally.touch.is_some_and(|touch| touch.touching == 0) => Some(format!(
            "none of these {} changes touched its files, so it wasn't extracted: nothing to show unless older or other changes touch what it reads (--since sweeps more)",
            tally.touch.map_or(0, |touch| touch.window)
        )),
        Signal::Quiet if tally.bots > 0 => Some(format!(
            "changed only on bot updates ({} of them), never on the {} other changes: nothing characteristic to show",
            tally.bots,
            tally.judged - tally.bots_judged
        )),
        Signal::Quiet if tally.versions > 0 => Some(format!(
            "only versions changed on these {} changes (a dependency or action bump on {} of them): nothing structural to show",
            tally.judged, tally.versions
        )),
        Signal::Quiet => Some(format!(
            "never changed on these {} changes{}: nothing to show unless older or larger changes touch what it reads (--last N sweeps more)",
            tally.judged,
            touched_text(tally)
        )),
        Signal::Rare if tally.touch.is_some() && !tally.changes_seldom_when_touched() => tally.touch.map(|touch| {
            format!(
                "{}, and only {} of {} changes touch them, so it changes only on a few, likely the structural ones: worth a look",
                changed_when_touched(tally, touch.touching),
                touch.touching,
                touch.window
            )
        }),
        Signal::Rare => Some(format!(
            "changes only on a few changes{}, likely the structural ones: worth a look",
            touched_text(tally)
        )),
        Signal::Unknown if tally.nothing_judged() && tally.outside() > 0 => Some(format!(
            "what it describes isn't on both sides of any of these changes ({}), so it isn't judged: --last N or --since sweeps more",
            tally.presence_text().unwrap_or_default()
        )),
        Signal::Unknown if tally.outside() > 0 => Some(format!(
            "what it describes isn't on both sides of most of these changes ({}), so it isn't judged: --last N sweeps more",
            tally.presence_text().unwrap_or_default()
        )),
        Signal::Unknown => Some(format!(
            "swept on only {} {}{}, too few to judge (it takes {}): --last N sweeps more",
            tally.swept(),
            if tally.swept() == 1 { "change" } else { "changes" },
            touched_text(tally),
            super::signal::JUDGED_FROM
        )),
        Signal::Steady => None,
    }
}

/// How often changes touch a sampling projection, said after its change rate: `, sampled from the 49 of 475 that
/// touched its files`; nothing when every change touches it.
fn touched_text(tally: &Tally) -> String {
    match tally.touch {
        Some(touch) if touch.touching < touch.window => {
            format!(", sampled from the {} of {} that touched its files", touch.touching, touch.window)
        }
        _ => String::new(),
    }
}

/// How often a projection rare only because changes seldom touch its files changed on those it was judged on, before
/// how often changes touch them: `changes on every change to its files` when it was judged on all `touching` of them.
fn changed_when_touched(tally: &Tally, touching: usize) -> String {
    match (tally.changed == tally.judged, tally.judged == touching) {
        (true, true) => "changes on every change to its files".to_owned(),
        (true, false) => format!("changed on every one of the {} sampled changes to its files", tally.judged),
        (false, _) => format!("changed on {} of the {} sampled changes to its files", tally.changed, tally.judged),
    }
}

/// How the changes a quiet projection sampled outside its relevance hints went, when none changed it (that is said
/// first): `, and it didn't
/// change on the 1 sampled outside them`, and `, and it failed on 1 sampled outside them, which checked nothing`.
fn checked_outside(tally: &Tally) -> String {
    let mut text = String::new();
    if tally.beyond_hints > 0 {
        text.push_str(&format!(
            ", and it didn't change on the {} sampled outside them",
            tally.beyond_hints
        ));
    }
    if tally.failed_beyond_hints > 0 {
        text.push_str(&format!(
            ", and it failed on {} sampled outside them, which checked nothing",
            tally.failed_beyond_hints
        ));
    }
    text
}

/// What the changes a projection sampled outside its relevance hints (`beyond`, its `outsideHints` cells) say, when one
/// changed it: its hints miss files it reads.
pub fn beyond_hints(beyond: &[&Value], changes: &[Change]) -> Option<String> {
    let changed: Vec<String> = changes
        .iter()
        .filter(|change| {
            beyond
                .iter()
                .any(|cell| cell["after"] == change.after.as_str() && cell["status"] == "changed")
        })
        .map(Change::label)
        .collect();
    if changed.is_empty() {
        return None;
    }
    let swept = beyond.iter().filter(|cell| cell["status"] != "failed").count();
    Some(format!(
        "changed on {} of the {swept} changes sampled outside its relevance hints ({}): they miss files it reads, so it changes more often than this says. Add them to its definition's `relevance`",
        changed.len(),
        changed.join(", ")
    ))
}
