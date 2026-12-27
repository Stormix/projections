use crate::contract::{MAX_ERROR_BYTES, messages};
use crate::publish::{Target, publish};
use crate::say::say;
use crate::{Context, Diagnostic, Failed, Summaries, failure_report, take_warnings};
use anyhow::Result;
use serde_json::Value;
use std::io::Write;
use std::process::ExitCode;

/// Runs an extractor process: reads the request on stdin, calls `collect` and
/// publishes its extraction to the file the request names in `result` (else
/// stdout), or its failure report there and the error on stderr with a nonzero
/// exit. Stdout is then free for any output; write diagnostics to stderr, the
/// run's log, with `eprintln!`.
///
/// ```no_run
/// use projections_extractor_sdk::{Context, extraction, key, read_source, relationship};
/// use serde_json::json;
///
/// fn main() -> std::process::ExitCode {
///     projections_extractor_sdk::run("flags", |cx: &Context| {
///         let mut entities = vec![];
///         let mut relationships = vec![];
///         for file in cx.files()?.iter().filter(|file| file.ends_with("flags.txt")) {
///             let owner = format!("file:{file}");
///             entities.push(json!({"id": owner, "kind": "file", "label": file}));
///             for flag in read_source(cx.root(), file)?.lines().filter(|line| !line.is_empty()) {
///                 let id = key(&["flag", flag]);
///                 entities.push(json!({"id": id, "kind": "flag", "label": flag}));
///                 relationships.push(relationship("declares", &owner, &id));
///             }
///         }
///         Ok(extraction("graph/v0", entities, relationships, None))
///     })
/// }
/// ```
///
/// A failure's summary is only the SDK's words unless you report it with [`crate::fail`]
/// ([`Summaries::Sdk`]); [`run_with`] can share the error's messages instead.
pub fn run(extractor: &str, collect: impl FnOnce(&Context) -> Result<Value>) -> ExitCode {
    run_with(Summaries::Sdk, extractor, collect)
}

/// [`run`], its failure's summary as `summaries` says: [`Summaries::Messages`] designates the error's messages for
/// output, and you then keep them free of tool output and secrets.
pub fn run_with(summaries: Summaries, extractor: &str, collect: impl FnOnce(&Context) -> Result<Value>) -> ExitCode {
    serve_with(summaries, Context::read(extractor), collect)
}

/// [`run`] for a context the caller prepared, for example with its helper
/// directory.
pub fn serve(context: Result<Context>, collect: impl FnOnce(&Context) -> Result<Value>) -> ExitCode {
    serve_with(Summaries::Sdk, context, collect)
}

/// [`serve`], its failure's summary as `summaries` says ([`run_with`]).
pub fn serve_with(summaries: Summaries, context: Result<Context>, collect: impl FnOnce(&Context) -> Result<Value>) -> ExitCode {
    let (result, diagnostics, warnings, target) = match context {
        Ok(cx) => {
            let target = Target::of(cx.request());
            let result = collect(&cx)
                .and_then(|value| with_warnings(&cx, cx.finish(value)?))
                .and_then(|extraction| within(target.as_ref(), extraction));
            (result, cx.diagnostics(), cx.warnings(), target)
        }
        Err(error) => (Err(error), String::new(), Vec::new(), crate::publish::remembered()),
    };
    let mut stderr = std::io::stderr().lock();
    let mut stdout = std::io::stdout().lock();
    let code = match result {
        Ok(extraction) => match publish(target.as_ref(), extraction.as_bytes(), &mut stdout) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                let _ = writeln!(stderr, "The extraction could not be published: {error}");
                ExitCode::FAILURE
            }
        },
        Err(error) => {
            // Every failure is published where the runner reads it: the one the extractor said ([`crate::fail`]), else
            // its own error without what a tool wrote, so the runner never has to pick a line of stderr.
            let failed = Failed::summarized(&error, summaries);
            let report = format!("{}\n", failure_report(&failed, &warnings));
            if let Err(unpublished) = publish(target.as_ref(), report.as_bytes(), &mut stdout) {
                let _ = writeln!(stderr, "The failure report could not be published: {unpublished}");
            }
            // All of it, a tool's output included, goes to stderr, the run's log; the failure comes first, since runners
            // show the beginning of stderr.
            // An error that says nothing leaves its summary there, so the log the summary points to is never empty.
            let said = format!("{error:#}");
            let said = if said.trim().is_empty() { failed.summary.clone() } else { said };
            let _ = writeln!(stderr, "{}", bounded(&said, MAX_ERROR_BYTES));
            ExitCode::FAILURE
        }
    };
    let _ = stderr.write_all(diagnostics.as_bytes());
    code
}

/// `extraction`, when it is no larger than the runner reads (`target`'s bound); else the failure saying so, in the
/// shared words.
fn within(target: Option<&Target>, extraction: String) -> Result<String> {
    match target {
        Some(target) if extraction.len() as u64 > target.max_bytes => Err(crate::fail(
            say(
                messages::RESULT_TOO_LARGE,
                &[
                    ("bytes", &extraction.len().to_string()),
                    ("maxBytes", &target.max_bytes.to_string()),
                ],
            ),
            None,
        )),
        _ => Ok(extraction),
    }
}

/// `extraction` as JSON with the warnings reported while extracting it, its own (a helper's, say) first.
fn with_warnings(cx: &Context, mut extraction: Value) -> Result<String> {
    if let Some(object) = extraction.as_object_mut() {
        for warning in take_warnings(object) {
            cx.warn(warning);
        }
        let warnings = cx.warnings();
        if !warnings.is_empty() {
            object.insert("warnings".to_owned(), warnings.iter().map(Diagnostic::json).collect());
        }
    }
    Ok(serde_json::to_string(&extraction)?)
}

/// `text` without credentials ([`crate::redaction::without_credentials`]), cut at `maximum` bytes with a marker: removed
/// from the whole of it first, since a cut can keep a URL's password and drop the `@host` that marks it as one.
fn bounded(text: &str, maximum: usize) -> String {
    let text = crate::redaction::without_credentials(text);
    if text.len() <= maximum {
        return text.into_owned();
    }
    let mut end = maximum;
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n[truncated]\n", &text[..end])
}

#[cfg(test)]
mod tests {
    #[test]
    fn an_error_s_credentials_are_removed_before_it_is_cut() {
        let text = format!("{} https://user:pj-canary-password@example.test/x", "x".repeat(990));
        let written = super::bounded(&text, 1024);
        assert!(!written.contains("pj-canary") && !written.contains("user:"), "{written}");
    }

    #[test]
    fn a_failed_tool_s_credentials_are_removed_before_what_it_said_is_cut() {
        // One line, longer than what a failure keeps of it, whose cut falls inside a URL's password: cut first, the
        // error would keep the end of the password without the `https://` that marks it as one.
        let url = "https://user:pj-canary-0123456789-pj-canary@example.test/x";
        let line = format!("{url}{}", "y".repeat(3 * 1024 - url.len() + 28));
        let failure = crate::Failure {
            message: "tool exited with exit code 1".into(),
            stdout: vec![],
            stderr: line.into_bytes(),
        };
        let error = anyhow::Error::new(failure).context("Extractor tool tool failed");
        let written = super::bounded(&format!("{error:#}"), super::MAX_ERROR_BYTES);
        assert!(
            !written.contains("canary") && written.contains("https://example.test/x"),
            "{written}"
        );
    }
}
