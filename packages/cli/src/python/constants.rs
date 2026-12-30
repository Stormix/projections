//! The limits the Python launcher keeps to.

/// The most Python 3 answers the launcher remembers before it forgets them all: each extraction's environment holds its
/// own temporary directories, so a long-lived host would otherwise keep one per extraction forever.
pub(super) const MAX_INTERPRETER_ANSWERS: usize = 256;
