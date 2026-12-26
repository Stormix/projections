//! The built-in's failures, as it reports them ([`fail`]): a summary in its own words of what went wrong and what to do,
//! shared where others read it, and the error itself as the first error's message, which stays in the run's log
//! (.decisions/0034-failure-summaries-are-the-sdks-words.md).

use projections_extractor_sdk::{Diagnostic, Failed, fail};

/// `error` reported as failing for `summary`, its own text the first error's message, at `path` when it names one. An
/// error that already reports a failure is kept, so the more precise summary wins.
pub(crate) fn failing(summary: &str, path: Option<&str>, error: anyhow::Error) -> anyhow::Error {
    // A failure added as context is found by the error, not by its chain.
    if error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>()) {
        return error;
    }
    let mut first = Diagnostic::new(format!("{error:#}"));
    if let Some(path) = path {
        first = first.at(path, None);
    }
    fail(summary, Some(first))
}

/// `error`, a failure to list what the server offers, reported as failing for `summary`, with the line of the server's
/// stderr that says why (`said`, [`server_said`]) after its own text: a server that exits before it answers (a module
/// its build didn't write, say) says why only there.
pub(crate) fn failing_said(summary: &str, error: anyhow::Error, said: Option<&str>) -> anyhow::Error {
    let reported = error.downcast_ref::<Failed>().is_some() || error.chain().any(|cause| cause.is::<Failed>());
    match said {
        Some(said) if !reported => failing(summary, None, anyhow::anyhow!("{error:#}; its stderr says: {said}")),
        _ => failing(summary, None, error),
    }
}

/// The most characters of the server's stderr line a failure quotes.
const MOST_SAID: usize = 500;

/// A line that starts an error: `Error: …`, Node's `Error [ERR_MODULE_NOT_FOUND]: …`, `TypeError: …`,
/// `ModuleNotFoundError: …`, `error: …`, `error[E0425]: …`, `fatal: …` or `panic: …`.
static ERROR_LINE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
    regex::Regex::new(r"^(?:Uncaught\s+)?(?:[\w.$]*(?:Error|Exception)(?:\s*\[[^\]]*\])?|(?i:error|fatal|panic)(?:\[[^\]]*\])?):\s")
        .expect("a valid pattern")
});

/// A line that is only where code is (`node:internal/modules/esm/resolve:241`), a stack frame (`at main (x.js:3:9)`,
/// `File "x.py", line 1, in <module>`), or the closing of an error's properties.
fn place_only(line: &str) -> bool {
    static PLACE: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"^\S+:\d+(?::\d+)?$").expect("a valid pattern"));
    line.starts_with("at ") || line.starts_with("File \"") || line == "}" || PLACE.is_match(line)
}

/// The line of a server's `stderr` that says why it stopped, trimmed, its credentials removed and each of the host's
/// `directories` replaced by its project-relative path ([`crate::relative_text`]), then cut to [`MOST_SAID`] characters
/// (in that order: a cut could keep a URL's password without the `@host` that marks it as one, or part of a host
/// directory): its first error line ([`ERROR_LINE`]; a Python traceback's last one, since its frames come first), else the
/// last line it wrote that isn't only a place in code or Node's version. `None` when it wrote nothing else.
pub(crate) fn server_said(stderr: &str, directories: &[(String, String)]) -> Option<String> {
    let lines: Vec<&str> = stderr
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !place_only(line) && !line.starts_with("Node.js v"))
        .collect();
    let mut errors = lines.iter().filter(|line| ERROR_LINE.is_match(line));
    // A Python traceback's frames come first, its exception last.
    let traceback = stderr.contains("Traceback (most recent call last):");
    let error = if traceback { errors.next_back() } else { errors.next() };
    let line = projections_extractor_sdk::redaction::without_credentials(error.or(lines.last())?);
    // Paths relative to the project before the cut, which could otherwise keep part of a host directory.
    let line = crate::relative_text(&line, directories);
    Some(match line.char_indices().nth(MOST_SAID) {
        Some((at, _)) => format!("{}…", &line[..at]),
        None => line,
    })
}

#[cfg(test)]
mod tests {
    use super::server_said;

    #[test]
    fn the_server_s_stderr_says_why_in_its_error_line() {
        let node = "node:internal/modules/esm/resolve:241\n    throw new ERR_MODULE_NOT_FOUND(\n          ^\n\nError [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/dist/stdio.js' imported from /repo/bin/mcp.js\n    at finalizeResolution (node:internal/modules/esm/resolve:241:11) {\n  code: 'ERR_MODULE_NOT_FOUND'\n}\n\nNode.js v26.15.1\n";
        assert_eq!(
            server_said(node, &[]).as_deref(),
            Some("Error [ERR_MODULE_NOT_FOUND]: Cannot find module '/repo/dist/stdio.js' imported from /repo/bin/mcp.js")
        );
        let python = "Traceback (most recent call last):\n  File \"server.py\", line 1, in <module>\n    import notes\nModuleNotFoundError: No module named 'notes'\n";
        assert_eq!(
            server_said(python, &[]).as_deref(),
            Some("ModuleNotFoundError: No module named 'notes'")
        );
        assert_eq!(
            server_said("starting\nlistening on stdio\n", &[]).as_deref(),
            Some("listening on stdio")
        );
        assert_eq!(server_said("\n  \n", &[]), None);
        let long = format!("Error: {}", "x".repeat(600));
        assert_eq!(server_said(&long, &[]).map(|said| said.chars().count()), Some(501));
        // Credentials are removed before the cut, which could otherwise keep a password without its `@host`.
        let url = format!("Error: {} https://user:s3cr3tpassword@example.com/x", "x".repeat(470));
        assert!(!server_said(&url, &[]).unwrap().contains("s3cr3t"));
        // A host directory is made relative before the cut, whatever its length.
        let host = format!("/{}/checkout", "h".repeat(600));
        let said = server_said(
            &format!("Error: Cannot find module '{host}/dist/stdio.js'"),
            &[(host.clone(), String::new())],
        );
        assert_eq!(said.as_deref(), Some("Error: Cannot find module 'dist/stdio.js'"));
    }
}
