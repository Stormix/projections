//! Runner failures as diagnostics, and protocol prose helpers.

use serde_json::{Value, json};

use super::Runner;
use super::extract::MAX_TIMEOUT_MS;

/// Running an extractor that executes repository code requires explicit trust,
/// on the revisions the command extracts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TrustRequired {
    /// One revision, as `show` extracts.
    One,
    /// Before and after, as `compare` extracts.
    Both,
    /// Each of the revisions a command reads with one definition, as a sweep does.
    Each,
}

impl std::fmt::Display for TrustRequired {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let revisions = match self {
            Self::One => "the selected revision",
            Self::Both => "both selected revisions",
            Self::Each => "each revision it reads",
        };
        write!(
            formatter,
            "Explicit --trust is required to run this projection's extractor on {revisions}"
        )
    }
}

impl std::error::Error for TrustRequired {}

/// The working tree changed while it was being captured: something else wrote
/// to it, so what was read may be neither version. Running again reads it whole.
#[derive(Debug)]
pub struct WorkingTreeChanged(pub String);

impl std::fmt::Display for WorkingTreeChanged {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for WorkingTreeChanged {}

/// A process that could not start at all, such as an extractor command that
/// doesn't exist where it runs, as opposed to one that ran and failed.
#[derive(Debug)]
pub struct StartFailure {
    pub program: String,
    pub error: std::io::Error,
}

impl std::fmt::Display for StartFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "Could not start {}", self.program)
    }
}

impl std::error::Error for StartFailure {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.error)
    }
}

/// The machine-readable code for a runner failure.
pub fn diagnostic_code(error: &anyhow::Error) -> &'static str {
    if error.chain().any(|cause| cause.is::<TrustRequired>()) {
        "TRUST_REQUIRED"
    } else if error.chain().any(|cause| cause.is::<super::InvalidDefinition>()) {
        "INVALID_DEFINITION"
    } else if error
        .chain()
        .any(|cause| cause.is::<super::build_outputs::BuildOutputsUnavailable>())
    {
        "BUILD_OUTPUTS_UNAVAILABLE"
    } else {
        "RUNNER_ERROR"
    }
}

/// A failure as a diagnostic, the form that is shared (a batch, a CI artifact's manifest, a pull request comment, a
/// job summary, annotations, SARIF): for a process that failed, its envelope ([`super::shared::shared_summary`]),
/// never what it or a tool it ran wrote, which [`detail`] says in the run's log, then what the runner knows about the
/// run, then where the whole error is ([`super::shared::pointer`]).
pub fn diagnostic(error: &anyhow::Error) -> Value {
    let message = super::shared::pointed(error, diagnostic_message(error, super::shared::shared_summary));
    // A backstop for what else a message quotes, such as a failed Git command's remote.
    let message = projections_extractor_sdk::redaction::without_credentials(&message);
    json!({"severity":"error","code":diagnostic_code(error),"path":"","message":message})
}

/// [`diagnostic`], for a failure of `subject` that a command shares: when the diagnostic leaves out what a process or
/// its tool wrote, saying it is in the run's log, it is written there first ([`logged`], [`write_untrusted`]), so it
/// is. Every caller that shares a failure, rather than only failing with it, says it this way.
pub fn logged_diagnostic(subject: &str, error: &anyhow::Error) -> Value {
    if withholds_output(error) {
        write_untrusted(&format!("projections: {subject} failed: {}", logged(error)));
    }
    diagnostic(error)
}

/// Whether [`diagnostic`] leaves out what a process wrote: a process other than Git failed ([`diagnostic_message`]).
fn withholds_output(error: &anyhow::Error) -> bool {
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .any(|failure| !failure.is_git())
}

/// A failure as the run's log says it: [`diagnostic`]'s message with, for a process that failed, what it or its tool
/// said ([`super::reasons::process_reason`]), its URL credentials removed.
pub fn detail(error: &anyhow::Error) -> String {
    let message = diagnostic_message(error, logged_reason);
    projections_extractor_sdk::redaction::without_credentials(&message).into_owned()
}

/// Why a process failed, as the run's log says it ([`super::reasons::process_reason`]): its credentials removed from
/// all of it before it is cut to [`super::constants::MAX_REASON_CHARS`], since a cut could keep a URL's password
/// without the `@host` that marks it as one.
fn logged_reason(failure: &super::ProcessFailure) -> String {
    let reason = super::reasons::process_reason(failure);
    projections_extractor_sdk::redaction::without_credentials(&reason)
        .chars()
        .take(super::constants::MAX_REASON_CHARS)
        .collect()
}

/// A failure as the run's log records it, which a shared diagnostic points to as where the whole error is: [`detail`],
/// then, for a process that failed, all it wrote to stderr as the runner kept it (its last
/// [`super::process::STDERR_TAIL`] bytes), indented, with URL credentials removed. A diagnosis a tool wrote only to
/// stderr, under a failure the extractor reported with a summary alone, is there.
pub fn logged(error: &anyhow::Error) -> String {
    let mut text = detail(error);
    let failure = error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .find(|failure| !failure.is_git());
    let stderr = failure
        .map(|failure| projections_extractor_sdk::redaction::without_credentials(&failure.stderr()).into_owned())
        .unwrap_or_default();
    // What it printed beside a result it published, which is log as stderr is, follows it.
    let printed = failure.map(super::ProcessFailure::printed).unwrap_or_default();
    let printed = if printed.trim().is_empty() {
        printed
    } else {
        format!("[stdout]\n{printed}")
    };
    for line in [stderr, printed]
        .iter()
        .flat_map(|said| said.trim_end().lines().skip_while(|line| line.trim().is_empty()))
    {
        text.push_str("\n  ");
        text.push_str(line);
    }
    text
}

/// Writes `text`, which quotes what a process wrote, to stderr, the run's log, ending its line. In a GitHub Actions
/// job, workflow commands are stopped around it ([`untrusted`]), so none of its lines is read as one: a line of it
/// that is `::error::…` is not an annotation.
pub fn write_untrusted(text: &str) {
    let actions = std::env::var(super::constants::GITHUB_ACTIONS).is_ok_and(|value| value == "true");
    let token = actions.then(|| uuid::Uuid::new_v4().simple().to_string());
    eprint!("{}", untrusted(text, token.as_deref()));
}

/// `text` as its own lines, between `::stop-commands::{token}` and `::{token}::` when there is a `token`: the runner
/// reads no workflow command in between, and the token, made after `text` was, can't be in it to end that early.
fn untrusted(text: &str, token: Option<&str>) -> String {
    let text = text.trim_end();
    match token {
        Some(token) => format!("::stop-commands::{token}\n{text}\n::{token}::\n"),
        None => format!("{text}\n"),
    }
}

/// What a failure says, once: for a process that failed, why (by `reason`, which bounds what it says) rather than the
/// process's own path and its whole stderr, which the raw output keeps; then what the runner knows about the run that
/// the extractor doesn't ([`super::reasons::Circumstance`]).
fn diagnostic_message(error: &anyhow::Error, reason: fn(&super::ProcessFailure) -> String) -> String {
    use super::reasons::{Circumstance, with_circumstances};
    let mut parts = vec![];
    // Context reaches the chain as its text only.
    let circumstance = error.downcast_ref::<Circumstance>().map(ToString::to_string);
    for cause in error.chain() {
        if circumstance.as_ref().is_some_and(|text| *text == cause.to_string()) {
            continue;
        }
        if let Some(failure) = cause.downcast_ref::<super::ProcessFailure>()
            && !failure.is_git()
        {
            parts.push(reason(failure));
            return with_circumstances(error, parts.join(": "));
        }
        parts.push(cause.to_string());
    }
    with_circumstances(error, format!("{error:#}"))
}

/// `text` as an inline code span of protocol prose: notices mark their
/// identifiers, paths and flags (see the contracts' text with inline code).
pub fn code(text: &str) -> String {
    let mut span = String::from("`");
    for character in text.chars() {
        if matches!(character, '`' | '\\') {
            span.push('\\');
        }
        span.push(character);
    }
    span.push('`');
    span
}

impl Runner {
    /// An extractor that ran past its timeout says which setting gives it longer. A proposed definition `explore`
    /// is trying has no file to set it in until it is adopted, so its advice starts there. In a partial clone,
    /// fetching the files it read counted against its time, so what fetches them at once comes first.
    pub(super) fn timeout_advice(&self, definition: &Value, error: anyhow::Error) -> anyhow::Error {
        match error.downcast::<super::ProcessFailure>() {
            Ok(mut failure) if failure.timed_out => {
                let id = definition["id"].as_str().unwrap_or_default();
                let proposed = self.trials.iter().any(|trial| trial["id"] == definition["id"]);
                let timeout = super::timeout_ms(definition);
                let limits = format!("(now {timeout}, at most {MAX_TIMEOUT_MS}), or read less with execution.scope");
                let longer = if proposed {
                    format!(
                        "{id} is a proposed definition: adopt it (projections adopt {id}), then give it longer with execution.timeoutMs in the definition that writes {limits}"
                    )
                } else {
                    format!("give it longer with the definition's execution.timeoutMs {limits}")
                };
                failure.message.push_str(&match self.partial_timeout_advice() {
                    Some(partial) => format!(". {partial}. If it still runs out of time after that, {longer}"),
                    None if proposed => format!(". {longer}"),
                    None => format!(". Give it longer with the definition's execution.timeoutMs {limits}"),
                });
                failure.into()
            }
            Ok(failure) => failure.into(),
            Err(error) => error,
        }
    }

    /// What a Git timeout says: the command and, in a partial clone, why it
    /// may be slow (Git fetches each missing object from the remote as it reads it).
    pub(super) fn git_timeout(&self, args: &[&str], timeout_ms: u64) -> String {
        let command: String = format!("git {}", args.join(" ")).chars().take(120).collect();
        let mut message = format!("`{command}` timed out after {timeout_ms} ms");
        // The probes that find the clone's shape aren't followed by finding it again.
        if args.first() == Some(&"config") || args == super::partial::SHALLOW_PROBE {
            return message;
        }
        if let Some(partial) = self.clone_shape().partial {
            message.push_str(&format!(". {}", partial.advice()));
        }
        message
    }
}

#[cfg(test)]
mod tests {
    use super::Runner;
    use serde_json::json;

    #[test]
    fn a_proposed_definition_that_times_out_says_to_adopt_it_first() {
        let root = tempfile::tempdir().unwrap();
        let definition =
            json!({"id": "typescript-public-api-sdk", "title": "SDK", "extractor": "typescript-public-api", "renderer": "api"});
        let timed_out = || {
            anyhow::Error::from(super::super::ProcessFailure {
                message: "projections timed out after 30000 ms".into(),
                stdout: Vec::new(),
                stderr: Vec::new(),
                timed_out: true,
                overflow: None,
                runner_git: false,
                log: None,
                printed: Vec::new(),
            })
        };
        let authored = Runner::new(root.path().into(), false);
        let message = format!("{:#}", authored.timeout_advice(&definition, timed_out()));
        assert!(
            message.ends_with(
                "Give it longer with the definition's execution.timeoutMs (now 180000, at most 3600000), or read less with execution.scope"
            ),
            "{message}"
        );
        let mut longer = definition.clone();
        longer["execution"] = json!({"timeoutMs": 900_000});
        let message = format!("{:#}", authored.timeout_advice(&longer, timed_out()));
        assert!(message.contains("execution.timeoutMs (now 900000, at most 3600000)"), "{message}");
        let trying = Runner::new(root.path().into(), false)
            .with_trials(vec![definition.clone()])
            .unwrap();
        let message = format!("{:#}", trying.timeout_advice(&definition, timed_out()));
        assert!(
            message.contains("typescript-public-api-sdk is a proposed definition: adopt it (projections adopt typescript-public-api-sdk), then give it longer"),
            "{message}"
        );
    }

    #[test]
    fn a_git_timeout_names_the_command_and_says_when_the_clone_is_partial() {
        let root = tempfile::tempdir().unwrap();
        let runner = Runner::new(root.path().into(), false);
        runner.git(root.path(), &["init", "--quiet", "--template="], None, 1024).unwrap();
        let message = runner.git_timeout(&["cat-file", "--batch"], 30_000);
        assert_eq!(message, "`git cat-file --batch` timed out after 30000 ms");
        runner
            .git(
                root.path(),
                &["config", "remote.origin.partialclonefilter", "blob:none"],
                None,
                1024,
            )
            .unwrap();
        // The clone's shape is found once per run, so a new run finds it partial.
        let runner = Runner::new(root.path().into(), false);
        let message = runner.git_timeout(&["cat-file", "--batch"], 30_000);
        assert!(
            message.starts_with(
                "`git cat-file --batch` timed out after 30000 ms. This is a partial clone (remote.origin.partialclonefilter=blob:none)"
            ),
            "{message}"
        );
        assert!(message.contains("`git backfill`"), "{message}");
        assert!(message.contains("`git fetch --refetch --no-filter origin`"), "{message}");
        // The probes that find the clone's shape say only that they timed out.
        let message = runner.git_timeout(&["config", "--get-regexp", "x"], 30_000);
        assert_eq!(message, "`git config --get-regexp x` timed out after 30000 ms");
        let message = runner.git_timeout(&super::super::partial::SHALLOW_PROBE, 30_000);
        assert_eq!(message, "`git rev-parse --is-shallow-repository` timed out after 30000 ms");
    }

    #[test]
    fn the_run_s_log_has_a_diagnosis_written_only_to_stderr_without_credentials_or_workflow_commands() {
        let marker = "pj-canary-log-5e0b";
        // The extractor reported only a summary; its tool's diagnosis is on stderr alone.
        let failure = super::super::ProcessFailure {
            stdout: br#"{"protocolVersion":0,"failure":{"summary":"The import failed"}}"#.to_vec(),
            ..super::super::ProcessFailure::exited(
                "projections exited with 1",
                &format!(
                    "\nOrdersImport: table orders has no column {marker}\nfrom https://user:secret-{marker}@db.example.test/x\n::error::forged\n"
                ),
                false,
            )
        };
        let error = anyhow::Error::from(failure);
        let shared = super::diagnostic(&error)["message"].as_str().unwrap().to_owned();
        assert!(
            shared.starts_with("The import failed. The whole error is in the run's log") && !shared.contains(marker),
            "{shared}"
        );
        assert_eq!(
            super::logged(&error),
            format!(
                "The import failed\n  OrdersImport: table orders has no column {marker}\n  from https://db.example.test/x\n  ::error::forged"
            )
        );
        // In a GitHub Actions job, no line of it is a workflow command.
        assert_eq!(
            super::untrusted("a\n::error::forged\n", Some("token")),
            "::stop-commands::token\na\n::error::forged\n::token::\n"
        );
        assert_eq!(super::untrusted("a\n::error::forged\n", None), "a\n::error::forged\n");
    }

    #[test]
    fn the_run_s_log_has_all_the_stderr_the_runner_kept_without_credentials() {
        // About 100 KiB: more than a start and an end of 64 KiB would keep, less than the 1 MiB the runner keeps.
        let line = |index: usize| format!("line {index:05} {}\n", "x".repeat(90));
        let mut stderr: String = (0..1000).map(line).collect();
        stderr.push_str("from https://user:pj-canary-whole-log@db.example.test/x\n");
        assert!((64 * 1024..super::super::process::STDERR_TAIL).contains(&stderr.len()));
        let error = anyhow::Error::from(super::super::ProcessFailure::exited("projections exited with 1", &stderr, false));
        let logged = super::logged(&error);
        for index in [0, 500, 999] {
            assert!(
                logged.contains(&format!("\n  {}", line(index).trim_end())),
                "line {index} is in the run's log"
            );
        }
        assert!(!logged.contains("[…]"), "nothing is cut");
        assert!(logged.contains("from https://db.example.test/x") && !logged.contains("pj-canary"));
    }

    #[test]
    fn a_failed_git_s_long_stderr_reaches_a_shared_diagnostic_without_a_password_it_was_cut_inside() {
        // Its stderr is shown as its start and end; the start's cut falls inside the password, which, cut first, would
        // keep the password's start without the `@host` that marks it as one.
        let password = "pj-canary-0123456789-pj-canary";
        let line = format!(
            "fatal: unable to access {} https://user:{password}@example.test/x/",
            "x".repeat(2002)
        );
        let start = line.find(password).unwrap();
        assert!((start..start + password.len()).contains(&2048), "the cut is inside the password");
        let stderr = format!("{line}\n{}\n", "y".repeat(3000));
        let error =
            anyhow::Error::from(super::super::ProcessFailure::exited("git exited with exit status: 128", &stderr, false).of_runner_git());
        let shared = super::diagnostic(&error)["message"].as_str().unwrap().to_owned();
        assert!(shared.starts_with("git exited with exit status: 128: fatal"), "{shared}");
        assert!(!shared.contains("pj-canary") && !shared.contains("user:"), "{shared}");
        assert!(!format!("{error:#}").contains("pj-canary"));
    }

    #[cfg(unix)]
    #[test]
    fn an_extractor_called_git_is_an_extractor_and_only_the_runner_s_own_git_is_git() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        // A definition's extractor whose executable is called `git`: what it writes stays out of what is shared.
        let extractor = root.path().join("git");
        std::fs::write(&extractor, "#!/bin/sh\necho 'token: pj-canary-named-git' >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&extractor, std::fs::Permissions::from_mode(0o755)).unwrap();
        let runner = Runner::new(root.path().into(), false);
        for program in ["./git".to_owned(), extractor.to_string_lossy().into_owned()] {
            let error = runner
                .run_argv(std::slice::from_ref(&program), root.path(), None, 30_000, &Default::default())
                .unwrap_err();
            let failure = error.downcast_ref::<super::super::ProcessFailure>().unwrap();
            assert!(!failure.is_git(), "{program}");
            let shared = super::diagnostic(&error)["message"].as_str().unwrap().to_owned();
            assert!(
                shared.contains("It didn't report why.") && shared.contains("The whole error is in ") && !shared.contains("pj-canary"),
                "{program}: {shared}"
            );
            assert!(super::logged(&error).contains("token: pj-canary-named-git"), "{program}");
        }
        // The runner's own Git is Git, whose failure a diagnostic says as Git said it.
        let error = runner
            .git(root.path(), &["rev-parse", "--verify", "pj-missing"], None, 1024)
            .unwrap_err();
        assert!(error.downcast_ref::<super::super::ProcessFailure>().unwrap().is_git());
    }

    #[test]
    fn a_reason_s_credentials_are_removed_before_it_is_cut() {
        // Cut first, the reason would keep the start of the password and lose the `@host` that marks it as one.
        let stderr = format!(
            "ValueError: {} https://user:pj-canary-password@db.example.test/x\n",
            "x".repeat(964)
        );
        let error = anyhow::Error::from(super::super::ProcessFailure::exited("python3 exited with 1", &stderr, false));
        let detail = super::detail(&error);
        assert!(!detail.contains("pj-canary") && !detail.contains("user:"), "{detail}");
    }

    #[cfg(unix)]
    #[test]
    fn a_stderr_line_longer_than_what_is_kept_and_cut_inside_a_password_leaves_none_of_it() {
        // The last of what is kept begins inside the password, so the `https://` that marks it as one is cut off first.
        let password = "pj-canary-0123456789-pj-canary";
        let kept = format!("{}@example.test/x/", &password[10..]);
        let ys = "y".repeat(super::super::process::STDERR_TAIL - kept.len() - 1);
        let line = format!("fatal: could not read https://user:{password}@example.test/x/{ys}\n");
        let root = tempfile::tempdir().unwrap();
        std::fs::write(root.path().join("stderr"), line).unwrap();
        let argv = ["/bin/sh", "-c", "/bin/cat stderr >&2; exit 1"].map(str::to_owned);
        let runner = Runner::new(root.path().into(), false);
        let error = runner.run_argv(&argv, root.path(), None, 30_000, &Default::default()).unwrap_err();
        for said in [super::detail(&error), super::logged(&error)] {
            assert!(!said.contains("pj-canary") && !said.contains("0123456789"), "{said}");
        }
    }
}
