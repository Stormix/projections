//! What a sweep says about each projection: how often it changed across the
//! swept changes, and so whether it singles out the changes that reshape the
//! system it shows. A projection that sampled its changes from those touching
//! its files ([`super::sample`]) is judged by both rates: how often changes
//! touch it, times how often the sampled ones changed it. The Inspector's
//! Explore view judges the same way, for sweeps that don't sample
//! (packages/host/inspector/src/sweep/stats.ts); keep the two together.
//!
//! Two kinds of change count for less. One that only moved versions
//! (`versionOnly` cells) doesn't count as a change at all. One a bot made
//! (`bot` cells, see [`super::bots`]) counts as a quarter of a change ([`BOT_SHARE`]),
//! both when it changed and when it didn't; and once a sweep has judged a
//! projection on enough changes people made ([`JUDGED_FROM`]), changing only on
//! bot changes leaves it quiet. Ranking is all these change: extractions,
//! comparisons and pictures are the same for every change.

pub use super::advice::advice;
use super::sample::Touch;
pub use super::wording::note;
use serde_json::Value;

pub use super::constants::{BOT_SHARE, JUDGED_FROM};
use super::constants::{NOISY_FROM, RARE_UP_TO};

/// A projection's signal across a sweep, best first.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Signal {
    /// Changed on a quarter of the changes or fewer: the structural ones.
    Rare,
    Steady,
    /// Too few changes to judge, or none, such as one whose subject is absent at most of them or was only added.
    Unknown,
    /// Failed on some changes, so not judged: what it showed on the rest may not be all it would show.
    Partial,
    /// Changed on four in five changes or more: likely noise.
    Noisy,
    /// Never changed, apart from versions, or only on bot changes.
    Quiet,
    /// Failed on every change it was swept on.
    Failed,
    /// Every extraction the sweep made of it failed, its changes outside its relevance hints included: it can't run
    /// here, whatever explore predicted, so its row's status is `blocked` rather than a signal.
    Blocked,
}

impl Signal {
    pub fn name(self) -> &'static str {
        match self {
            Self::Rare => "rare",
            Self::Steady => "steady",
            Self::Unknown => "unknown",
            Self::Partial => "partial",
            Self::Noisy => "noisy",
            Self::Quiet => "quiet",
            Self::Failed => "failed",
            Self::Blocked => "blocked",
        }
    }
}

/// One projection's tally across a sweep.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tally {
    /// Changes it changed on, apart from those where only versions moved.
    pub changed: usize,
    /// Of those, the bot changes (`bot` cells).
    pub bots: usize,
    /// Changes where only versions moved (`versionOnly` cells): a bump, not a change in what it shows.
    pub versions: usize,
    /// Changes it was extracted on both sides of, with what it describes present on both, whether or not it changed.
    pub judged: usize,
    /// Of those, the bot changes.
    pub bots_judged: usize,
    pub failed: usize,
    /// Changes that added what it describes (`presence: "added"` cells): every item shows as added, which says nothing
    /// about how often it changes, so they aren't judged.
    pub added: usize,
    /// Changes that removed what it describes (`presence: "removed"`), not judged either.
    pub removed: usize,
    /// Changes at whose revisions what it describes doesn't exist (`presence: "absent"`): nothing to compare.
    pub absent: usize,
    pub signal: Signal,
    /// How often changes touch it, when it sampled its changes from those that do.
    pub touch: Option<Touch>,
    /// Changes it was swept on though they touched none of its relevance hints (`outsideHints` cells), not failed:
    /// they check the hints, so none of them is judged.
    pub beyond_hints: usize,
    /// Of those, the ones it changed on: its hints miss files it reads.
    pub changed_beyond_hints: usize,
    /// Changes outside its relevance hints it failed on, which checked nothing.
    pub failed_beyond_hints: usize,
    /// Of the changes outside its relevance hints it didn't fail on, those that lacked what it describes on both sides:
    /// it ran on nothing there.
    pub absent_beyond_hints: usize,
    /// Of the changes it failed on, within its hints or outside them, those where a revision extracted (only comparing
    /// them, or the other revision, failed); a failed cell that doesn't say is counted as extracting neither.
    pub failed_but_extracted: usize,
}

impl Tally {
    /// Changes it changed on, weighted: each bot change counts as 1 / [`BOT_SHARE`] of a change. In shares.
    pub fn weighted_changed(&self) -> usize {
        (self.changed - self.bots) * BOT_SHARE + self.bots
    }

    /// Changes it was judged on, weighted as [`Tally::weighted_changed`] is.
    pub fn weighted_judged(&self) -> usize {
        (self.judged - self.bots_judged) * BOT_SHARE + self.bots_judged
    }

    /// Changes it was swept on: judged, failed, or without what it describes on some side.
    pub fn swept(&self) -> usize {
        self.judged + self.failed + self.outside()
    }

    /// Changes it was extracted on that added or removed what it describes, or lacked it on both sides: not judged.
    pub fn outside(&self) -> usize {
        self.added + self.removed + self.absent
    }

    /// Those changes in words, when there are any: `added on 1, absent on 9`.
    pub fn presence_text(&self) -> Option<String> {
        let parts: Vec<String> = [("added", self.added), ("removed", self.removed), ("absent", self.absent)]
            .into_iter()
            .filter(|(_, count)| *count > 0)
            .map(|(word, count)| format!("{word} on {count}"))
            .collect();
        (!parts.is_empty()).then(|| parts.join(", "))
    }

    /// How many changes it failed on, of those it was swept on: `failed 13/20`.
    pub fn failed_text(&self) -> String {
        format!("failed {}/{}", self.failed, self.swept())
    }
}

/// The conditions [`RULES`] classify a tally by.
impl Tally {
    /// No change of the window touched the files it reads, so it was swept on none: it sampled its changes from those
    /// that do ([`Tally::touch`]).
    pub fn untouched(&self) -> bool {
        self.touch.is_some_and(|touch| touch.touching == 0)
    }

    /// Every extraction the sweep made of it failed: it failed on at least one change, counting those outside its
    /// relevance hints, on none of them did it run, and none of its failed changes extracted either revision. A change
    /// that lacked what it describes on both sides, within its hints or outside them, ran on nothing, which doesn't
    /// show that it can run here, so it doesn't count as running.
    pub fn every_extraction_failed(&self) -> bool {
        self.failed + self.failed_beyond_hints > 0
            && self.judged + self.added + self.removed + self.beyond_hints - self.absent_beyond_hints == 0
            && self.failed_but_extracted == 0
    }

    /// It failed on every change it was swept on.
    pub fn failed_on_every_change(&self) -> bool {
        self.failed > 0 && self.judged + self.outside() == 0
    }

    /// It failed on at least one change it was swept on.
    pub fn failed_on_some_change(&self) -> bool {
        self.failed > 0
    }

    /// None of the changes it was swept on could be judged: each added or removed what it describes, or lacked it on
    /// both sides. Such a change shows every item as added or removed, or has nothing to compare, so it says nothing
    /// about how often the projection changes, however many of them there were.
    pub fn nothing_judged(&self) -> bool {
        self.judged == 0
    }

    /// It was swept on every change of the window that touches it, a window of at least [`JUDGED_FROM`], so its rate
    /// is known however few those were.
    pub fn swept_every_touching_change(&self) -> bool {
        self.touch
            .is_some_and(|touch| self.judged + self.outside() == touch.touching && touch.window >= JUDGED_FROM)
    }

    /// Fewer than [`JUDGED_FROM`] of its changes were judged, and it wasn't swept on every change that touches it.
    pub fn too_few_judged(&self) -> bool {
        self.judged < JUDGED_FROM && !self.swept_every_touching_change()
    }

    /// It changed on none of the changes it was judged on, apart from versions, or only on bot changes once at least
    /// [`JUDGED_FROM`] changes people made were judged.
    pub fn never_changed(&self) -> bool {
        self.changed == 0 || (self.changed == self.bots && self.judged - self.bots_judged >= JUDGED_FROM)
    }

    /// It changes on [`NOISY_FROM`] of the window's changes or more.
    pub fn changes_often(&self) -> bool {
        let (changed, of) = self.rate();
        changed * NOISY_FROM.of >= of * NOISY_FROM.parts
    }

    /// It changes on [`RARE_UP_TO`] of the window's changes or fewer.
    pub fn changes_seldom(&self) -> bool {
        seldom(self.rate())
    }

    /// It changes on [`RARE_UP_TO`] of the changes it was judged on or fewer, however often changes touch it: when it
    /// doesn't, but [`Tally::changes_seldom`] holds, it is rare only because changes seldom touch its files.
    pub fn changes_seldom_when_touched(&self) -> bool {
        seldom((self.weighted_changed(), self.weighted_judged()))
    }

    /// How often it changes on the window's changes, as a fraction: (touching / window) × (changed / judged), its
    /// changes weighted as [`Tally::weighted_changed`] says. Without sampling, every change of the window touches it.
    fn rate(&self) -> (usize, usize) {
        let (touching, window) = self
            .touch
            .map_or((self.judged, self.judged), |touch| (touch.touching, touch.window));
        (self.weighted_changed() * touching, self.weighted_judged() * window)
    }
}

/// Whether `changed` of `of` changes is [`RARE_UP_TO`] of them or fewer.
fn seldom((changed, of): (usize, usize)) -> bool {
    changed * RARE_UP_TO.of <= of * RARE_UP_TO.parts
}

/// A share of changes: `parts` in every `of`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Share {
    pub parts: usize,
    pub of: usize,
}

/// One rule of [`classify`]: the signal a tally gets when this is the first rule that holds for it.
pub struct Rule {
    pub signal: Signal,
    pub holds: fn(&Tally) -> bool,
}

/// How a tally's signal is decided, in order: the first rule that holds gives it, and a tally none holds for is
/// [`Signal::Steady`].
///
/// 1. `blocked` when every extraction it made failed ([`Tally::every_extraction_failed`]): it can't run here, which no
///    signal describes, so it is never `ready` and `quiet`, even when no change touched its files and only changes
///    outside its relevance hints were tried.
/// 2. `quiet` when no change of the window touched it ([`Tally::untouched`]): sampled by the files it reads, it
///    provably didn't change on any of them.
/// 3. `failed` when it failed on every change it was swept on ([`Tally::failed_on_every_change`]), and 4. `partial`
///    when it failed on some ([`Tally::failed_on_some_change`]): any failure is said, never read as a projection that
///    showed nothing.
/// 5. `unknown` when none of its changes could be judged ([`Tally::nothing_judged`]), such as one whose only change
///    added what it describes, even having swept every change that touches it: not judged is never quiet. 6. `unknown`
///    too when too few of them could be ([`Tally::too_few_judged`]).
/// 7. `quiet` when it never changed on them, or only on bot changes ([`Tally::never_changed`]).
/// 8. `noisy` when it changes on [`NOISY_FROM`] of changes or more ([`Tally::changes_often`]), and 9. `rare` when on
///    [`RARE_UP_TO`] or fewer ([`Tally::changes_seldom`]).
pub const RULES: [Rule; 9] = [
    Rule {
        signal: Signal::Blocked,
        holds: Tally::every_extraction_failed,
    },
    Rule {
        signal: Signal::Quiet,
        holds: Tally::untouched,
    },
    Rule {
        signal: Signal::Failed,
        holds: Tally::failed_on_every_change,
    },
    Rule {
        signal: Signal::Partial,
        holds: Tally::failed_on_some_change,
    },
    Rule {
        signal: Signal::Unknown,
        holds: Tally::nothing_judged,
    },
    Rule {
        signal: Signal::Unknown,
        holds: Tally::too_few_judged,
    },
    Rule {
        signal: Signal::Quiet,
        holds: Tally::never_changed,
    },
    Rule {
        signal: Signal::Noisy,
        holds: Tally::changes_often,
    },
    Rule {
        signal: Signal::Rare,
        holds: Tally::changes_seldom,
    },
];

/// A tally's signal, by the first of [`RULES`] that holds for it.
pub fn classify(tally: &Tally) -> Signal {
    RULES
        .iter()
        .find(|rule| (rule.holds)(tally))
        .map_or(Signal::Steady, |rule| rule.signal)
}

/// The tally of `projection`'s cells, given how often changes touch it (`touch`) when it sampled them from those that
/// do, with its signal by [`classify`]. Cells of changes outside its relevance hints (`outsideHints`) are counted apart
/// ([`Tally::beyond_hints`], [`Tally::failed_beyond_hints`]) and judge nothing.
pub fn tally<'a>(projection: &str, cells: impl IntoIterator<Item = &'a Value>, touch: Option<Touch>) -> Tally {
    let (mut changed, mut bots, mut versions, mut judged, mut bots_judged, mut failed) = (0, 0, 0, 0, 0, 0);
    let (mut added, mut removed, mut absent) = (0, 0, 0);
    let (mut beyond_hints, mut changed_beyond_hints, mut failed_beyond_hints, mut absent_beyond_hints) = (0, 0, 0, 0);
    let mut failed_but_extracted = 0;
    for cell in cells.into_iter().filter(|cell| cell["projection"] == projection) {
        failed_but_extracted += usize::from(cell["status"] == "failed" && cell["extracted"].as_u64().unwrap_or(0) > 0);
        // A change outside its relevance hints only checks them: its rate is judged on the changes that touch them.
        if cell["outsideHints"] == true {
            if cell["status"] == "failed" {
                failed_beyond_hints += 1;
            } else {
                beyond_hints += 1;
                changed_beyond_hints += usize::from(cell["status"] == "changed");
                absent_beyond_hints += usize::from(cell["presence"] == "absent");
            }
            continue;
        }
        let bot = cell["bot"] == true;
        match (cell["status"].as_str(), cell["presence"].as_str()) {
            (Some("failed"), _) => failed += 1,
            // A change that adds or removes what it describes changes every item; one without it on either side has
            // nothing to compare. Neither says how often it changes, so neither is judged, whoever made it and whether
            // or not only versions moved.
            (_, Some("added")) => added += 1,
            (_, Some("removed")) => removed += 1,
            (_, Some("absent")) => absent += 1,
            (status, _) => {
                judged += 1;
                bots_judged += usize::from(bot);
                match status {
                    Some("changed") if cell["versionOnly"] == true => versions += 1,
                    Some("changed") => {
                        changed += 1;
                        bots += usize::from(bot);
                    }
                    _ => {}
                }
            }
        }
    }
    let mut tally = Tally {
        changed,
        bots,
        versions,
        judged,
        bots_judged,
        failed,
        added,
        removed,
        absent,
        signal: Signal::Unknown,
        touch,
        beyond_hints,
        changed_beyond_hints,
        failed_beyond_hints,
        absent_beyond_hints,
        failed_but_extracted,
    };
    tally.signal = classify(&tally);
    tally
}

/// A sweep row's signal: its tally's when it ran, `failed` when it failed before any change was swept (its definition
/// is invalid, say), and none when it was skipped (it needs --trust) or timed out.
pub fn of_row(row: &Value, tally: Option<&Tally>) -> Option<Signal> {
    match tally {
        Some(tally) => Some(tally.signal),
        None => (row["status"] == "failed").then_some(Signal::Failed),
    }
}

/// Ready rows in signal order (rare, steady, unknown, partial, noisy, quiet, failed, blocked), then by
/// how often they changed and by ID; rows that didn't run come last, as they came. A row with `touching` sampled its
/// changes from the `window`'s.
pub fn ranked<'a>(rows: impl IntoIterator<Item = &'a Value>, cells: &[&Value], window: Option<usize>) -> Vec<(&'a Value, Option<Tally>)> {
    let mut ready: Vec<(&Value, Option<Tally>)> = Vec::new();
    let mut skipped = Vec::new();
    for row in rows {
        if row["status"] == "ready" {
            let id = row["projection"].as_str().unwrap_or_default();
            ready.push((row, Some(tally(id, cells.iter().copied(), touch(row, window)))));
        } else {
            skipped.push((row, None));
        }
    }
    ready.sort_by(|(a, x), (b, y)| {
        let (x, y) = (x.expect("ready rows are tallied"), y.expect("ready rows are tallied"));
        x.signal
            .cmp(&y.signal)
            .then(y.weighted_changed().cmp(&x.weighted_changed()))
            .then(a["projection"].as_str().cmp(&b["projection"].as_str()))
    });
    ready.extend(skipped);
    ready
}

/// How often changes touch the projection of `row`, when it sampled its changes from the `window`'s that do.
pub fn touch(row: &Value, window: Option<usize>) -> Option<Touch> {
    Some(Touch {
        touching: usize::try_from(row["touching"].as_u64()?).ok()?,
        window: window?,
    })
}
