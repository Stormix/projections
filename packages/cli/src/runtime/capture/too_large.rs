//! A revision too large to copy whole: the limits on a copy, and what a run that exceeds one is told.

use anyhow::Result;

use crate::runtime::{MAX_BYTES, MAX_FILES, constants::NOTED_PATHS};

/// Overrides the cap on a revision copied whole, in bytes.
pub const COPY_LIMIT_VARIABLE: &str = "PROJECTIONS_MAX_COPY_BYTES";

/// The most bytes a whole revision may copy: 256 MiB, or `PROJECTIONS_MAX_COPY_BYTES`.
pub(in crate::runtime) fn copy_limit() -> usize {
    std::env::var(COPY_LIMIT_VARIABLE)
        .ok()
        .and_then(|value| value.parse().ok())
        .filter(|limit| *limit > 0)
        .unwrap_or(MAX_BYTES)
}

pub(in crate::runtime) fn copy_limit_text() -> String {
    let limit = copy_limit();
    if limit.is_multiple_of(1024 * 1024) {
        format!("{} MiB", limit / (1024 * 1024))
    } else {
        format!("{limit} bytes")
    }
}

/// The paths a scoped copy holds, as its note names them: the first [`NOTED_PATHS`], then how many more.
pub(super) fn copied_paths(paths: &[String]) -> String {
    let named = paths.iter().take(NOTED_PATHS).map(String::as_str).collect::<Vec<_>>().join(", ");
    match paths.len().saturating_sub(NOTED_PATHS) {
        0 => named,
        more => format!("{named} and {more} more"),
    }
}

/// A revision too large to copy whole, and the limit it exceeds.
#[derive(Debug)]
pub enum TooLarge {
    /// More than [`MAX_FILES`] files, which no setting raises.
    Files,
    /// More bytes than [`copy_limit`], as [`copy_limit_text`] names it; [`COPY_LIMIT_VARIABLE`] raises it.
    Bytes(String),
}

impl TooLarge {
    /// The limit exceeded, such as `50000 files` or `256 MiB`.
    pub(super) fn limit(&self) -> String {
        match self {
            Self::Files => format!("{MAX_FILES} files"),
            Self::Bytes(limit) => limit.clone(),
        }
    }
}

impl std::fmt::Display for TooLarge {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let limit = self.limit();
        match self {
            Self::Files => write!(
                formatter,
                "Revision exceeds {limit}, too large to copy, and no setting raises that limit. List only the files the projection reads in its definition's execution.scope (or narrow it), so only they are copied"
            ),
            Self::Bytes(_) => write!(
                formatter,
                "Revision exceeds {limit}, too large to copy. List the files the projection reads in its definition's execution.scope, so only they are copied, or raise {COPY_LIMIT_VARIABLE}"
            ),
        }
    }
}

impl std::error::Error for TooLarge {}

pub(super) fn too_large(within: bool, error: impl FnOnce() -> TooLarge) -> Result<()> {
    if within { Ok(()) } else { Err(error().into()) }
}
