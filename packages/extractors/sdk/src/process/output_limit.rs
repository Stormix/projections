//! A tool's stdout over the limit it was held to, and what raises that limit.

use super::MAX_STDOUT;

/// A tool that wrote more to stdout than the extraction may read, or than its command allowed
/// ([`crate::ToolCommand::max_stdout`]): not a missing or broken tool, so its error says which setting raises the limit.
#[derive(Debug)]
pub struct TooMuchOutput {
    /// The tool, as its argv names it.
    pub tool: String,
    /// The limit it was held to, in bytes.
    pub limit: usize,
    /// How much it wrote, or `None` when that was more than [`MAX_STDOUT`].
    pub written: Option<usize>,
    /// The extraction's limit (`execution.maxOutputBytes`) when the command's own, lower one
    /// ([`crate::ToolCommand::max_stdout`]) is `limit`; `None` when `limit` is the extraction's.
    pub extraction_limit: Option<usize>,
}

impl std::fmt::Display for TooMuchOutput {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match (self.written, self.extraction_limit) {
            (Some(written), Some(extraction)) if written <= extraction => write!(
                formatter,
                "{} wrote {written} bytes ({}) to stdout, more than the command's limit of {} bytes ({}), which its \
                 max_stdout sets: set max_stdout to at least {written} (it may be up to the extraction's limit of \
                 {extraction} bytes, {})",
                self.tool,
                size_text(written),
                self.limit,
                size_text(self.limit),
                size_text(extraction)
            ),
            (Some(written), Some(_)) => write!(
                formatter,
                "{} wrote {written} bytes ({}) to stdout, more than the command's limit of {} bytes ({}), which its \
                 max_stdout sets: set max_stdout and execution.maxOutputBytes to at least {written} \
                 (execution.maxOutputBytes may be up to {MAX_STDOUT}, {})",
                self.tool,
                size_text(written),
                self.limit,
                size_text(self.limit),
                size_text(MAX_STDOUT)
            ),
            (Some(written), None) => write!(
                formatter,
                "{} wrote {written} bytes ({}) to stdout, more than the extraction's limit of {} bytes ({}), which \
                 execution.maxOutputBytes sets: set execution.maxOutputBytes to at least {written} (it may be up to \
                 {MAX_STDOUT}, {})",
                self.tool,
                size_text(written),
                self.limit,
                size_text(self.limit),
                size_text(MAX_STDOUT)
            ),
            (None, _) => write!(
                formatter,
                "{} wrote more than {MAX_STDOUT} bytes ({}) to stdout, the most execution.maxOutputBytes may allow: \
                 narrow what the projection extracts (its inputs or execution.scope) or split it into several",
                self.tool,
                size_text(MAX_STDOUT)
            ),
        }
    }
}

impl std::error::Error for TooMuchOutput {}

/// `bytes` for people: `64 MiB`, `1.5 MiB`, `812 KiB`, `96 bytes`.
fn size_text(bytes: usize) -> String {
    const MIB: usize = 1024 * 1024;
    match bytes {
        _ if bytes >= MIB && bytes.is_multiple_of(MIB) => format!("{} MiB", bytes / MIB),
        _ if bytes >= MIB => format!("{:.1} MiB", bytes as f64 / MIB as f64),
        _ if bytes >= 1024 => format!("{} KiB", bytes / 1024),
        _ => format!("{bytes} bytes"),
    }
}
