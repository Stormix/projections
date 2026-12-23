//! The numbers a sweep judges projections by ([`super::signal`]). The Inspector's Explore view judges with the same
//! ones (packages/host/inspector/src/sweep/stats.ts); keep the two together.

use super::signal::Share;

/// Below this many judged changes (swept, not failed, and with what it describes on both sides), a projection isn't
/// judged.
pub const JUDGED_FROM: usize = 4;

/// How much a bot change counts, as a share of a change people made: a quarter (1 / `BOT_SHARE`). A dependency bump,
/// translation sync or release commit says little about what a projection shows of the work a repository's people
/// do, but not nothing: a bump can still reshape a dependency graph. A quarter keeps a run of them (the 7 bumps of 20
/// changes a busy repository's Renovate makes) from deciding a projection's signal, which then rests on the changes
/// people made, while a projection that changes on every bot change and every other change stays noisy.
pub const BOT_SHARE: usize = 4;

/// A projection that changes on this share of changes or more is likely noise: four in five.
pub const NOISY_FROM: Share = Share { parts: 4, of: 5 };

/// A projection that changes on this share of changes or fewer singles out the structural ones: a quarter.
pub const RARE_UP_TO: Share = Share { parts: 1, of: 4 };

/// The fewest hex digits of a commit's ID taken to name it in a failure's text, as Git abbreviates them by default; see
/// `super::stops::without_revision`.
pub const MIN_COMMIT_ABBREVIATION: usize = 7;

/// What a failure's text names its revision by once `super::stops::without_revision` takes the commit's ID out.
pub const REVISION_PLACEHOLDER: &str = "<revision>";

/// Go's `go/constant` shows a string constant (quoted) of more than this many runes shortened, as signatures do
/// (`Value.String`): its first runes, then [`GO_SHORTENED`], this many in all. See `super::versions::restated`.
pub const GO_SHOWN_RUNES: usize = 72;

/// What ends a string constant Go shows shortened (see [`GO_SHOWN_RUNES`]).
pub const GO_SHORTENED: &str = "...";
