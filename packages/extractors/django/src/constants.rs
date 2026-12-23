//! The library's limits.

/// Helpers inlined inside one another (`_key()` returning `_id()`), at most;
/// a deeper call stays a call.
pub const HELPER_DEPTH: usize = 32;

/// Expression nodes one migration's helper inlining visits, at most; past
/// it, the call being inlined and the migration's later helper calls stay calls.
pub const HELPER_BUDGET: usize = 100_000;
