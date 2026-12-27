//! Sizes and names the runtime uses: its failure reporting, and the command lines it gives Git.

/// The most characters a failed process's reason keeps in the run's log line that names it: a reason is one line
/// someone reads.
pub(super) const MAX_REASON_CHARS: usize = 1000;

/// The most characters of an extractor's summary a shared diagnostic keeps: bounded apart from its first error's
/// location and code and the reference to the run's log, which are always kept whole after it.
pub(super) const MAX_SHARED_SUMMARY_CHARS: usize = 500;

/// How many characters of a shared diagnostic's start [`super::shortened`] keeps when it cuts one without an envelope's
/// suffix it can keep whole: enough to say what failed; the rest of what fits is its end.
pub(super) const SHORTENED_START_CHARS: usize = 100;

/// The fewest characters of an envelope's summary [`super::shortened`] keeps before its suffix (its first error's
/// location and code and where the run's log is): a suffix that leaves less room is cut from its start instead.
pub(super) const SHORTENED_MIN_SUMMARY_CHARS: usize = 40;

/// What starts the sentence that ends every shared failure, saying where the whole error is ([`super::shared::pointer`]):
/// the run's log in CI, else the file the CLI wrote it to (`.decisions/0034`).
pub(super) const WHOLE_ERROR: &str = "The whole error is in ";

/// How a shared failure names the run's log: a CI job's log, linked when CI says where it is
/// ([`super::shared::run_log`]).
pub(super) const RUN_LOG: &str = "the run's log";

/// What a shared failure says of a process that reported no failure of its own, before where the whole error is.
pub(super) const UNREPORTED: &str =
    "It didn't report why. An extractor that reports its failure with a summary (an SDK's `fail`) is named here by it.";

/// What starts an envelope's suffix, after its summary: its first error ([`projections_extractor_sdk::Failed::envelope`]),
/// what a process that reported no failure says instead ([`UNREPORTED`]), or, without either, the sentence saying where
/// the whole error is ([`WHOLE_ERROR`]).
pub(super) const ENVELOPE_SUFFIX_STARTS: &[&str] = &[" First: ", " It didn't report why.", " The whole error is in "];

/// What a process the runner stopped because the run was cancelled failed with.
pub(super) const CANCELLED: &str = "Operation was cancelled";

/// The variable GitHub Actions sets to `true` in every job, where a line of a step's output can be a workflow command.
pub(super) const GITHUB_ACTIONS: &str = "GITHUB_ACTIONS";

/// The variable CI services set (to `true` or `1`) in every job, whose log is the run's log: a CLI that sees it, or
/// [`GITHUB_ACTIONS`], writes no file of a failed extraction's whole error ([`super::failure_log`]).
pub(super) const CI: &str = "CI";

/// The values of [`CI`] that say a run is not in CI.
pub(super) const NOT_CI: &[&str] = &["", "0", "false"];

/// The cache's directory (under the per-user cache base, [`crate::cache::base`]) of the logs the CLI writes: a failed
/// extraction's whole error outside CI ([`super::failure_log`]), and a long stderr's start ([`super::limits`]).
pub(super) const LOGS_DIRECTORY: &str = "logs";

/// How many logs [`LOGS_DIRECTORY`] keeps, the latest: an older one is removed when a new one is made.
pub(super) const KEPT_LOGS: usize = 32;

/// How long [`LOGS_DIRECTORY`] keeps a log, at most: an older one is removed when a new one is made.
pub(super) const LOG_RETENTION: std::time::Duration = std::time::Duration::from_secs(14 * 24 * 60 * 60);

/// How many names [`super::failure_log`] tries for a log made in the same second as others of the same projection and
/// extractor (`….log`, then `…-2.log` and on) before it makes none, and the failure names the run's log.
pub(super) const LOG_NAME_ATTEMPTS: usize = 100;

/// The variables naming the home directory, the first set to an absolute path: a log under it is named from `~`.
pub(super) const HOME_VARIABLES: &[&str] = &["HOME", "USERPROFILE"];

/// What a failure's log says when the extractor wrote nothing to stderr, so the file the pointer names is honest.
pub(super) const NOTHING_ON_STDERR: &str = "The extractor wrote nothing to stderr.";

/// The most of the extractor's modules check reads to learn which packages its code imports ([`super::own_files`]):
/// beyond it, every workspace package lent to the copy counts as one it may load.
pub(super) const MOST_SCANNED_OWN_FILES: usize = 5_000;

/// The most installed packages' manifests check reads to follow what the packages the extractor's code imports depend
/// on ([`super::own_files`]): beyond it, every workspace package lent to the copy counts as one it may load.
pub(super) const MOST_READ_MANIFESTS: usize = 10_000;

/// The most names and files a failed extraction says it couldn't find that are looked up for that: the first errors
/// say why it failed.
pub(super) const MOST_MISSING_READ: usize = 32;

/// The most bytes of paths one Git command line carries after its `--` ([`super::Runner::git_paths`]); a longer list is
/// split across several runs. Linux caps a command line and its environment together at a quarter of the stack limit
/// (often 2 MiB, never less than 128 KiB), macOS at 1 MiB, and Windows at 32,767 characters, so a scope that matches
/// tens of thousands of files would otherwise fail to start with "Argument list too long".
#[cfg(not(windows))]
pub(super) const PATH_ARGUMENT_BYTES: usize = 128 * 1024;

/// [`PATH_ARGUMENT_BYTES`] on Windows, half its whole command-line limit, leaving room for Git's path and options.
#[cfg(windows)]
pub(super) const PATH_ARGUMENT_BYTES: usize = 16 * 1024;

/// What each path costs a command line besides its bytes: its pointer and terminating NUL on Unix, its separator and
/// quotes on Windows, with room to spare.
pub(super) const PATH_ARGUMENT_OVERHEAD: usize = 16;

/// How many of its paths the note on a copy of only a projection's scope names before saying how many more: a scope can
/// match tens of thousands of files, and the note is one line of the extraction's limitations.
pub(super) const NOTED_PATHS: usize = 20;

/// The most bytes a failure report an extractor publishes may hold, whatever its extraction may: a report saying the
/// extraction was too large is larger than the smallest `execution.maxOutputBytes`. The bound
/// `projections_extractor_sdk::read_failure_report` reads a report within, so none the runner accepts loses its reason.
pub(super) const MAX_FAILURE_REPORT_BYTES: u64 = 256 * 1024;

/// How long removing what a container left in the result directory may take.
pub(super) const CLEANUP_TIMEOUT_MS: u64 = 30_000;

/// How often, at most, the runner looks at an extractor's result directory while it runs, to stop one that writes more
/// there than a result may hold.
pub(super) const RESULT_WATCH_MS: u64 = 20;

/// The smallest a container's per-file size limit (`--ulimit fsize`) is: what its `/tmp` tmpfs already holds, so the
/// limit, there to bound the result directory, never bounds a file the container could write before.
pub(super) const MIN_CONTAINER_FILE_BYTES: u64 = 64 * 1024 * 1024;
