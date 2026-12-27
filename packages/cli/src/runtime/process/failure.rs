//! A supervised process that failed: what went wrong, and what it wrote, shown with its credentials removed.

use std::path::PathBuf;

/// About how much of a failed process's stderr, and of what it wrote to stdout as log, its error shows.
pub(in crate::runtime) const SHOWN_BYTES: usize = 4096;

/// A process that failed: what went wrong, and what it wrote.
#[derive(Debug)]
pub struct ProcessFailure {
    pub(in crate::runtime) message: String,
    pub(in crate::runtime) stdout: Vec<u8>,
    pub(in crate::runtime) stderr: Vec<u8>,
    /// Whether it was stopped for running past its timeout.
    pub(in crate::runtime) timed_out: bool,
    /// When it wrote more to stdout than it may, how much it wrote, if no more
    /// than the runner counted.
    pub(in crate::runtime) overflow: Option<Option<u64>>,
    /// Whether it was Git the runner ran itself ([`Runner::git`]), set where it does: never a process a definition
    /// named, whatever its executable is called.
    pub(in crate::runtime) runner_git: bool,
    /// The file the CLI wrote its whole error to, outside CI ([`crate::runtime::failure_log`]), which its failure names.
    pub(in crate::runtime) log: Option<PathBuf>,
    /// What it wrote to stdout as log, beside a result it published in a file ([`crate::runtime::result_file`]): its start and
    /// end, saying how much was left out between them.
    pub(in crate::runtime) printed: Vec<u8>,
}

impl ProcessFailure {
    /// A process `program` stopped at its timeout, for tests.
    #[cfg(test)]
    pub(crate) fn timeout(program: &str) -> Self {
        Self {
            message: format!("{program} timed out"),
            stdout: Vec::new(),
            stderr: Vec::new(),
            timed_out: true,
            overflow: None,
            runner_git: false,
            log: None,
            printed: Vec::new(),
        }
    }
    /// Whether the process was Git that the runner ran itself, rather than an extractor or tool a definition named:
    /// known from where it ran, never from the executable's name, so an extractor called `git` is an extractor.
    pub fn is_git(&self) -> bool {
        self.runner_git
    }
    /// What went wrong, for example `node exited with exit status: 1`.
    pub fn message(&self) -> &str {
        &self.message
    }
    /// Whether it was stopped for running past its timeout.
    pub fn timed_out(&self) -> bool {
        self.timed_out
    }

    /// The process's stderr, as text.
    pub fn stderr(&self) -> String {
        String::from_utf8_lossy(&self.stderr).into_owned()
    }

    /// The process's stderr in at most about `maximum` bytes: all of it, or its
    /// start (where the runner names the log holding all of it, and a built-in
    /// extractor puts its error) and its end (where a tool says why it failed),
    /// each cut at a line.
    pub fn stderr_shown(&self, maximum: usize) -> String {
        shown(self.stderr(), maximum)
    }

    /// What it wrote to stdout as log, beside a result it published in a file: its start and end, saying how much was
    /// left out between them, without the credentials of its URLs (already cut at lines or words, so none is left
    /// without its `@host`). Empty when it published none.
    pub fn printed(&self) -> String {
        projections_extractor_sdk::redaction::without_credentials(&String::from_utf8_lossy(&self.printed)).into_owned()
    }

    /// [`Self::stderr_shown`] without the credentials of the URLs in it, removed from all of it before it is cut, so a
    /// cut can't keep a password without the `@host` that marks it as one.
    pub fn stderr_without_credentials(&self, maximum: usize) -> String {
        let stderr = self.stderr();
        shown(
            projections_extractor_sdk::redaction::without_credentials(&stderr).into_owned(),
            maximum,
        )
    }

    /// A process that exited (or timed out) with `message`, having written `stderr`, for tests.
    #[cfg(test)]
    pub(crate) fn exited(message: &str, stderr: &str, timed_out: bool) -> Self {
        Self {
            message: message.into(),
            stdout: Vec::new(),
            stderr: stderr.as_bytes().to_vec(),
            timed_out,
            overflow: None,
            runner_git: false,
            log: None,
            printed: Vec::new(),
        }
    }

    /// This failure as Git's that the runner ran itself ([`Runner::git`]), for tests.
    #[cfg(test)]
    pub(crate) fn of_runner_git(self) -> Self {
        Self { runner_git: true, ..self }
    }
}
/// `stderr` in at most about `maximum` bytes ([`ProcessFailure::stderr_shown`]).
fn shown(stderr: String, maximum: usize) -> String {
    if stderr.len() <= maximum {
        return stderr;
    }
    let half = maximum / 2;
    let mut head = half;
    while !stderr.is_char_boundary(head) {
        head -= 1;
    }
    let head = stderr[..head].rfind('\n').map_or(&stderr[..head], |newline| &stderr[..=newline]);
    let mut tail = stderr.len() - half;
    while !stderr.is_char_boundary(tail) {
        tail += 1;
    }
    let tail = &stderr[tail..];
    let tail = tail
        .split_once('\n')
        .filter(|(_, rest)| !rest.is_empty())
        .map_or(tail, |(_, rest)| rest);
    format!("{head}[…]\n{tail}")
}

impl std::fmt::Display for ProcessFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}", self.message)?;
        // Credentials are removed from all of it before it is cut, which could keep a password without its `@host`.
        if !String::from_utf8_lossy(&self.stderr).trim().is_empty() {
            write!(formatter, ": {}", self.stderr_without_credentials(SHOWN_BYTES))?;
        }
        let printed = self.printed();
        if !printed.trim().is_empty() {
            write!(formatter, "\n[stdout]\n{printed}")?;
        }
        Ok(())
    }
}
impl std::error::Error for ProcessFailure {}
