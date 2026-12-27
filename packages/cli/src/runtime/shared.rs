//! Failures as they are shared: what a CI artifact, a pull request comment, a job summary, annotations and SARIF say
//! of a failed process, and where the rest is.

use super::reasons::structured;

/// Why a process failed, as it may be said where others read it (a CI artifact and its manifest, a pull request
/// comment, a job summary, annotations, SARIF), for a run whose log is at `log`, when it is known: [`shared_summary`],
/// then where the whole error is ([`pointer`]). What a diagnostic says ([`super::diagnostic`], [`pointed`]), without
/// what the runner knows about the run.
#[cfg(test)]
pub(crate) fn shared_reason_in(failure: &super::ProcessFailure, log: Option<&str>) -> String {
    sentence(&shared_summary(failure), &pointer(failure, log))
}

/// What a shared failure says a process did, never a line of what it, or a tool it ran, wrote (that is the payload
/// [`super::reasons::process_reason`] picks for the run's log), without where the whole error is: the failure the
/// extractor reported, as
/// its envelope (its summary, and its first error's location and code,
/// [`projections_extractor_sdk::Failed::envelope`]); for one the runner stopped (at its timeout, or cancelled), the
/// runner's message; else how it exited, and that it didn't report why ([`super::constants::UNREPORTED`]).
pub(super) fn shared_summary(failure: &super::ProcessFailure) -> String {
    if let Some(failed) = structured(failure) {
        // The summary is bounded on its own, so its first error's location and code, and where the rest is, are kept.
        return projections_extractor_sdk::Failed {
            summary: bounded_summary(&failed.summary),
            ..failed.clone()
        }
        .envelope();
    }
    if failure.stopped() {
        return failure.message().to_owned();
    }
    sentence(failure.message(), super::constants::UNREPORTED)
}

impl super::ProcessFailure {
    /// Whether the runner stopped it, at its timeout or when the run was cancelled, rather than it failing.
    pub fn stopped(&self) -> bool {
        self.timed_out || self.cancelled()
    }

    /// Whether the runner stopped it because the run was cancelled (a shutdown request, or a bound the CLI enforces),
    /// rather than it failing or running out of time.
    pub fn cancelled(&self) -> bool {
        !self.timed_out && self.message == super::constants::CANCELLED
    }

    /// The file the CLI wrote its whole error to, outside CI, as a failure names it
    /// (`~/Library/Caches/projections/logs/….log`).
    pub fn log(&self) -> Option<String> {
        self.log.as_deref().map(super::failure_log::shown)
    }
}

/// Whether `error` is the runner's cancellation: a process it stopped because the run was cancelled, or a step it
/// didn't start for that reason ([`super::Runner::check_cancelled`]). Never a failure of what it ran.
pub fn cancelled(error: &anyhow::Error) -> bool {
    error.chain().any(|cause| match cause.downcast_ref::<super::ProcessFailure>() {
        Some(failure) => failure.cancelled(),
        None => cause.to_string() == super::constants::CANCELLED,
    })
}

/// The sentence that ends every shared failure of `failure`, saying where its whole error is (`.decisions/0034`): the
/// file the CLI wrote it to, outside CI (`The whole error is in ~/Library/Caches/projections/logs/….log`,
/// [`super::failure_log`]); else the run's log, linked to `log` when CI says where it is
/// (`The whole error is in the run's log (https://…).`).
pub(crate) fn pointer(failure: &super::ProcessFailure, log: Option<&str>) -> String {
    use super::constants::{RUN_LOG, WHOLE_ERROR};
    if let Some(file) = failure.log() {
        return format!("{WHOLE_ERROR}{file}");
    }
    match log {
        Some(url) => format!("{WHOLE_ERROR}{RUN_LOG} ({url})."),
        None => format!("{WHOLE_ERROR}{RUN_LOG}."),
    }
}

/// `message`, the CLI's own report of `failure` (where it ran, not shared), ending with the file its whole error is in,
/// outside CI ([`pointer`]). In CI, `message` as it is: the report is in the run's log, with the extractor's stderr.
pub fn with_log_file(message: String, failure: &super::ProcessFailure) -> String {
    match failure.log() {
        Some(file) => sentence(&message, &format!("{}{file}", super::constants::WHOLE_ERROR)),
        None => message,
    }
}

/// `message`, a shared diagnostic's of `error`, ending with where the whole error of the process that failed in it is
/// ([`pointer`]), when one did other than the runner's own Git, whose failure is said as Git said it.
pub(super) fn pointed(error: &anyhow::Error, message: String) -> String {
    let failed = error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .find(|failure| !failure.is_git());
    match failed {
        Some(failure) => sentence(&message, &pointer(failure, run_log(|name| std::env::var(name).ok()).as_deref())),
        None => message,
    }
}

/// Where the run's log is, when CI says: a GitHub Actions run's attempt, from the variables every job has
/// (`GITHUB_SERVER_URL`, `GITHUB_REPOSITORY`, `GITHUB_RUN_ID` and `GITHUB_RUN_ATTEMPT`), each checked for its form so
/// a value that isn't one names no place.
pub(crate) fn run_log(variable: impl Fn(&str) -> Option<String>) -> Option<String> {
    let server = variable("GITHUB_SERVER_URL")?;
    let repository = variable("GITHUB_REPOSITORY")?;
    let run = variable("GITHUB_RUN_ID")?;
    let attempt = variable("GITHUB_RUN_ATTEMPT").unwrap_or_else(|| "1".to_owned());
    let host = server.strip_prefix("https://")?;
    let named = |text: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
    let number = |text: &str| !text.is_empty() && text.chars().all(|c| c.is_ascii_digit());
    let (owner, name) = repository.split_once('/')?;
    let valid = !host.is_empty()
        && host.chars().all(|c| c.is_ascii_alphanumeric() || "-.:".contains(c))
        && named(owner)
        && named(name)
        && number(&run)
        && number(&attempt);
    valid.then(|| format!("https://{host}/{owner}/{name}/actions/runs/{run}/attempts/{attempt}"))
}

/// An extractor's `summary`, its credentials removed from all of it before it is cut to
/// [`super::constants::MAX_SHARED_SUMMARY_CHARS`] characters with an ellipsis, since a cut could keep a URL's password
/// without the `@host` that marks it as one.
fn bounded_summary(summary: &str) -> String {
    let summary = projections_extractor_sdk::redaction::without_credentials(summary);
    match summary.char_indices().nth(super::constants::MAX_SHARED_SUMMARY_CHARS) {
        Some((at, _)) => format!("{}…", &summary[..at]),
        None => summary.into_owned(),
    }
}

/// `message`, a shared diagnostic's, in at most `maximum` characters: whole when it fits, else its start and its end
/// around an ellipsis. An envelope's suffix (its first error's location and code and where the run's log is,
/// [`envelope_suffix`]) is kept whole when it leaves room for at least
/// [`super::constants::SHORTENED_MIN_SUMMARY_CHARS`] of its summary, which gets the rest; otherwise the start kept is
/// that minimum for an envelope, or [`super::constants::SHORTENED_START_CHARS`] for any other message. For a consumer
/// that has less room than the diagnostic (a pull request comment, a line naming what CI didn't project).
pub fn shortened(message: &str, maximum: usize) -> String {
    use super::constants::{SHORTENED_MIN_SUMMARY_CHARS, SHORTENED_START_CHARS};
    let count = message.chars().count();
    if count <= maximum {
        return message.to_owned();
    }
    let start = match envelope_suffix(message) {
        Some(suffix) if suffix + 1 + SHORTENED_MIN_SUMMARY_CHARS <= maximum => maximum - suffix - 1,
        Some(_) => SHORTENED_MIN_SUMMARY_CHARS,
        None => SHORTENED_START_CHARS,
    }
    .min(maximum.saturating_sub(1));
    let end = maximum.saturating_sub(start + 1);
    let head: String = message.chars().take(start).collect();
    let tail: String = message.chars().skip(count - end).collect();
    format!("{head}…{tail}")
}

/// How many characters an envelope's suffix in `message` has, when it has one: from the earliest of
/// [`super::constants::ENVELOPE_SUFFIX_STARTS`], each its last occurrence, with the stop that ends the summary before it.
fn envelope_suffix(message: &str) -> Option<usize> {
    let at = super::constants::ENVELOPE_SUFFIX_STARTS
        .iter()
        .filter_map(|start| message.rfind(start))
        .min()?;
    let at = if message[..at].ends_with(['.', '!', '?', ':']) {
        at - 1
    } else {
        at
    };
    Some(message[at..].chars().count())
}

/// `first`, then `then`, as two sentences.
fn sentence(first: &str, then: &str) -> String {
    let stop = if first.ends_with(['.', '!', '?']) { "" } else { "." };
    format!("{first}{stop} {then}")
}

#[cfg(test)]
pub(crate) mod tests {
    /// Where a shared diagnostic of a failure without a file of its own says the whole error is, where these tests run:
    /// the run's log, linked in a GitHub Actions job.
    pub(crate) fn pointer_here() -> String {
        super::run_log(|name| std::env::var(name).ok()).map_or_else(
            || "The whole error is in the run's log.".to_owned(),
            |url| format!("The whole error is in the run's log ({url})."),
        )
    }

    #[test]
    fn the_run_s_log_is_linked_where_ci_says_where_it_is() {
        let job = |name: &str| {
            [
                ("GITHUB_SERVER_URL", "https://github.com"),
                ("GITHUB_REPOSITORY", "example/shop"),
                ("GITHUB_RUN_ID", "4242"),
                ("GITHUB_RUN_ATTEMPT", "2"),
            ]
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| (*value).to_owned())
        };
        let url = super::run_log(job).unwrap();
        assert_eq!(url, "https://github.com/example/shop/actions/runs/4242/attempts/2");
        let failure = super::super::ProcessFailure::exited("python3 exited with exit status: 1", "boom\n", false);
        assert!(super::shared_reason_in(&failure, Some(&url)).ends_with(&format!(" The whole error is in the run's log ({url}).")));
        // Outside CI, or with a value that isn't of its form, no place is named.
        assert_eq!(super::run_log(|_| None), None);
        let odd = |name: &str| {
            if name == "GITHUB_RUN_ID" {
                Some("1; rm".to_owned())
            } else {
                job(name)
            }
        };
        assert_eq!(super::run_log(odd), None);
    }

    #[test]
    fn every_shared_failure_ends_with_where_the_whole_error_is() {
        use super::super::ProcessFailure;
        let url = "https://github.com/example/shop/actions/runs/4242/attempts/2";
        let reported = |summary: &str, first: bool, stderr: &str| {
            let mut failure = serde_json::json!({"summary": summary});
            if first {
                failure["first"] = serde_json::json!({"message": "m", "path": "src/App.cs", "line": 12, "code": "CS0103"});
            }
            ProcessFailure {
                stdout: serde_json::json!({"protocolVersion": 0, "failure": failure})
                    .to_string()
                    .into_bytes(),
                ..ProcessFailure::exited("projections exited with 1", stderr, false)
            }
        };
        let file = ["Library", "Caches", "projections", "logs", "2026-12-20T10-49-59Z-api-node.log"]
            .iter()
            .fold(
                std::path::PathBuf::from(std::env::var_os("HOME").unwrap_or_default()),
                |path, part| path.join(part),
            );
        let shown = super::super::failure_log::shown(&file);
        // The summaries an SDK forms of an error it wasn't told of, and those the runner forms itself.
        let failures = [
            reported("A command exited with exit code 2", false, "the tool's whole error\n"),
            reported("A file or command failed: No such file or directory.", false, "Traceback …\n"),
            reported(
                "A file or command failed (ERR_INVALID_ARG_TYPE)",
                false,
                "TypeError [ERR_INVALID_ARG_TYPE]: …\n",
            ),
            reported("The extractor failed with ValueError", false, ""),
            reported("The build of App.csproj failed with 1 error", true, ""),
            ProcessFailure::exited("python3 exited with exit status: 1", "boom\n", false),
            ProcessFailure::exited("python3 exited with exit status: 1", "", false),
            ProcessFailure::exited(
                "node timed out after 30000 ms. Give it longer with the definition's execution.timeoutMs (now 30000, at most 3600000), or read less with execution.scope",
                "",
                true,
            ),
            ProcessFailure::exited(super::super::constants::CANCELLED, "", false),
            ProcessFailure::exited("Process output exceeded 16777216 bytes", "", false),
        ];
        for failure in failures {
            let linked = super::shared_reason_in(&failure, Some(url));
            assert!(
                linked.ends_with(&format!(". The whole error is in the run's log ({url}).")),
                "{linked}"
            );
            let unlinked = super::shared_reason_in(&failure, None);
            assert!(unlinked.ends_with(". The whole error is in the run's log."), "{unlinked}");
            let local = ProcessFailure {
                log: Some(file.clone()),
                printed: Vec::new(),
                ..failure
            };
            // A local file is named whether or not CI says where a run's log is: there is none.
            let shared = super::shared_reason_in(&local, Some(url));
            assert!(shared.ends_with(&format!(". The whole error is in {shown}")), "{shared}");
            // Its summary comes first, as it was.
            assert_eq!(
                shared.strip_suffix(&format!(" The whole error is in {shown}")),
                linked.strip_suffix(&format!(" The whole error is in the run's log ({url})."))
            );
        }
        assert!(shown.starts_with('~') || std::env::var_os("HOME").is_none(), "{shown}");
        // The exact sentences: an SDK's summary of a failed tool, then where its whole error is.
        let tool = reported("A command exited with exit code 2", false, "the tool's whole error\n");
        assert_eq!(
            super::shared_reason_in(&tool, Some(url)),
            format!("A command exited with exit code 2. The whole error is in the run's log ({url}).")
        );
        assert_eq!(
            super::shared_reason_in(&tool, None),
            "A command exited with exit code 2. The whole error is in the run's log."
        );
        let local = ProcessFailure {
            log: Some(file.clone()),
            printed: Vec::new(),
            ..tool
        };
        assert_eq!(
            super::shared_reason_in(&local, None),
            format!("A command exited with exit code 2. The whole error is in {shown}")
        );
        // Shared with what the runner knows about the run, the pointer still ends it.
        let error = super::super::reasons::with_circumstance(Some("It borrowed the working tree's packages."), anyhow::Error::from(local));
        let message = super::super::diagnostic(&error)["message"].as_str().unwrap().to_owned();
        assert_eq!(
            message,
            format!("A command exited with exit code 2. It borrowed the working tree's packages. The whole error is in {shown}")
        );
    }

    #[test]
    fn a_long_summary_keeps_its_first_error_s_location_and_code_and_the_whole_log_reference() {
        let url = "https://github.com/example/shop/actions/runs/4242/attempts/2";
        let reported = |summary: &str| {
            let report = serde_json::json!({"protocolVersion": 0, "failure": {"summary": summary,
                "first": {"message": "pj-canary-message", "path": "src/App.cs", "line": 12, "code": "CS0103"}}});
            super::super::ProcessFailure {
                stdout: report.to_string().into_bytes(),
                ..super::super::ProcessFailure::exited("projections exited with 1", "", false)
            }
        };
        let tail = format!(". First: src/App.cs:12 CS0103. The whole error is in the run's log ({url}).");
        for length in [1000, 990, 600] {
            let shared = super::shared_reason_in(&reported(&"x".repeat(length)), Some(url));
            assert!(
                shared.ends_with(&format!("{}…{tail}", "x".repeat(super::super::constants::MAX_SHARED_SUMMARY_CHARS))),
                "{shared}"
            );
        }
        // A password across where the summary is cut is removed, not cut in two.
        let at = super::super::constants::MAX_SHARED_SUMMARY_CHARS - 20;
        let shared = super::shared_reason_in(
            &reported(&format!("{} https://user:pj-canary-secret@db.example.test/x", "x".repeat(at))),
            Some(url),
        );
        assert!(
            !shared.contains("pj-canary") && !shared.contains("user:") && shared.ends_with(&tail),
            "{shared}"
        );
        // A short one is whole.
        let shared = super::shared_reason_in(&reported("The build failed"), Some(url));
        assert_eq!(shared, format!("The build failed{tail}"));
    }

    #[test]
    fn a_shortened_diagnostic_keeps_its_first_error_and_the_log_reference() {
        let url = "https://github.com/example/shop/actions/runs/4242/attempts/2";
        let report = serde_json::json!({"protocolVersion": 0, "failure": {"summary": "x".repeat(1000),
            "first": {"message": "m", "path": "src/App.cs", "line": 12, "code": "CS0103"}}});
        let failure = super::super::ProcessFailure {
            stdout: report.to_string().into_bytes(),
            ..super::super::ProcessFailure::exited("projections exited with 1", "", false)
        };
        let shared = super::shared_reason_in(&failure, Some(url));
        let tail = format!(". First: src/App.cs:12 CS0103. The whole error is in the run's log ({url}).");
        // The cuts a pull request comment and CI's account of what it didn't project make.
        for maximum in [500, 300] {
            let shortened = super::shortened(&shared, maximum);
            assert_eq!(shortened.chars().count(), maximum);
            assert!(shortened.starts_with(&"x".repeat(100)) && shortened.ends_with(&tail), "{shortened}");
        }
        assert_eq!(super::shortened("short", 300), "short");
    }

    #[test]
    fn a_shortened_diagnostic_keeps_a_long_first_error_location_whole() {
        let url = "https://github.com/example/shop/actions/runs/4242/attempts/2";
        let path = format!("src/{}App.cs", "nested/".repeat(12));
        assert_eq!(path.len(), 94);
        let report = serde_json::json!({"protocolVersion": 0, "failure": {"summary": "x".repeat(1000),
            "first": {"message": "m", "path": path, "line": 12, "code": "CS0103"}}});
        let failure = super::super::ProcessFailure {
            stdout: report.to_string().into_bytes(),
            ..super::super::ProcessFailure::exited("projections exited with 1", "", false)
        };
        let shared = super::shared_reason_in(&failure, Some(url));
        let suffix = format!(". First: {path}:12 CS0103. The whole error is in the run's log ({url}).");
        // CI's account of what it didn't project has 300 characters; the summary gets what the suffix leaves.
        let shortened = super::shortened(&shared, 300);
        assert_eq!(shortened.chars().count(), 300);
        assert!(shortened.ends_with(&format!("x…{suffix}")), "{shortened}");
        // A suffix that leaves the summary less than its minimum is cut from its start instead.
        let cramped = super::shortened(&shared, 200);
        assert_eq!(cramped.chars().count(), 200);
        assert!(
            cramped.starts_with(&format!("{}…", "x".repeat(40))) && cramped.ends_with(&format!("({url}).")),
            "{cramped}"
        );
        // Any other message keeps its first 100 characters and its end.
        let other = format!("{}{}", "a".repeat(200), "b".repeat(200));
        assert_eq!(super::shortened(&other, 300), format!("{}…{}", "a".repeat(100), "b".repeat(199)));
    }

    #[test]
    fn a_shared_diagnostic_never_quotes_what_a_process_or_its_tool_wrote() {
        let marker = "pj-canary-diagnostic-4c1e";
        let reported = format!(
            r#"{{"protocolVersion":0,"failure":{{"summary":"The build of App.csproj failed with 1 error","first":{{"message":"{marker}","path":"src/App.cs","line":12,"code":"CS0103"}}}}}}"#
        );
        let structured = anyhow::Error::from(super::super::ProcessFailure {
            stdout: reported.into_bytes(),
            ..super::super::ProcessFailure::exited("projections exited with 1", &format!("error: {marker}\n"), false)
        });
        let unreported = anyhow::Error::from(super::super::ProcessFailure::exited(
            "python3 exited with exit status: 1",
            &format!("Traceback (most recent call last):\nValueError: https://user:{marker}@db.example.test/{marker}\n"),
            false,
        ));
        let pointer = pointer_here();
        for (error, shared) in [
            (
                &structured,
                format!("The build of App.csproj failed with 1 error. First: src/App.cs:12 CS0103. {pointer}"),
            ),
            (
                &unreported,
                format!(
                    "python3 exited with exit status: 1. It didn't report why. An extractor that reports its failure with a summary (an SDK's `fail`) is named here by it. {pointer}"
                ),
            ),
        ] {
            assert_eq!(super::super::diagnostic(error)["message"], shared);
        }
        // The run's log says what the tool said, without the credentials in its URLs.
        assert!(super::super::detail(&structured).contains(&format!("CS0103: {marker}")));
        assert_eq!(
            super::super::detail(&unreported),
            format!("ValueError: https://db.example.test/{marker}")
        );
    }
}
