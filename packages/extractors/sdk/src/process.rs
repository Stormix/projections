//! Runs a tool as a child of the extractor process.
//!
//! The runner supervises the extractor's whole process tree (a process group on
//! Unix, a Job Object on Windows) and bounds it by the definition's
//! `execution.timeoutMs`, so tools stay in the extractor's group: the runner's
//! timeout and cancellation stop them with the extractor.

use anyhow::{Context, Result, anyhow, ensure};
use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;

pub(crate) mod ending;
mod lookup;
mod output_limit;

pub(crate) use lookup::Lookup;

pub use output_limit::TooMuchOutput;

/// Captured output of a completed tool process.
#[derive(Debug)]
pub struct Output {
    pub stdout: String,
    pub stderr: String,
}

pub use crate::contract::{DEFAULT_STDOUT, MAX_STDERR, MAX_STDOUT};

// The most a tool may write to stdout is the Engine's extraction limit.
const _: () = assert!(MAX_STDOUT == projections_engine::MAX_EXTRACTION_BYTES);

/// What precedes the kept end of a longer stderr.
const OMITTED: &str = "[earlier output omitted]\n";

/// A tool that failed, with what it wrote.
#[derive(Debug)]
pub struct Failure {
    pub message: String,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
}

/// How much of a failed tool's output its message keeps, in bytes: with the
/// extractor's context around it, it stays inside the 4,096 characters of an
/// extractor's stderr that the runner shows.
const SHOWN: usize = 3 * 1024;

impl Failure {
    /// What the tool said about its failure: the end of its stderr or, for a
    /// tool that reports errors on stdout as Maven and `dotnet restore` do, of
    /// its stdout. A tool says why it failed last, after its warnings. The
    /// credentials of its URLs are removed before it is cut, which could keep a
    /// password without the `scheme://` that marks it as one.
    pub fn said(&self) -> String {
        let stderr = String::from_utf8_lossy(&self.stderr);
        let said = if stderr.trim().is_empty() {
            String::from_utf8_lossy(&self.stdout)
        } else {
            stderr
        };
        let said = crate::redaction::without_credentials(said.trim_start_matches(['\n', '\r']));
        end(&said, SHOWN)
    }
}

/// The last `maximum` bytes of `text`, from the start of a line where one
/// begins within them, after a marker when anything was left out.
pub(crate) fn end(text: &str, maximum: usize) -> String {
    if text.len() <= maximum {
        return text.to_owned();
    }
    let mut start = text.len() - maximum;
    while !text.is_char_boundary(start) {
        start += 1;
    }
    let mut kept = &text[start..];
    if !text[..start].ends_with('\n')
        && let Some(newline) = kept.find('\n').filter(|newline| newline + 1 < kept.len())
    {
        kept = &kept[newline + 1..];
    }
    format!("{OMITTED}{kept}")
}

impl std::fmt::Display for Failure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "{}: {}", self.message, self.said())
    }
}

impl std::error::Error for Failure {}

/// A tool that couldn't start, as its argv names it: its error says which, never what it was given.
#[derive(Debug)]
pub(crate) struct NotStarted {
    tool: String,
    error: std::io::Error,
}

impl std::fmt::Display for NotStarted {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "Could not start {}", self.tool)
    }
}

impl std::error::Error for NotStarted {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(&self.error)
    }
}

/// A tool whose stdout isn't UTF-8.
#[derive(Debug)]
pub(crate) struct NotUtf8;

impl std::fmt::Display for NotUtf8 {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("Extractor tool stdout is not UTF-8")
    }
}

impl std::error::Error for NotUtf8 {}

/// What a summary says of `cause` when it is a tool's error from the SDK's runner ([`Failure`], [`TooMuchOutput`],
/// [`NotStarted`], [`NotUtf8`]): only the SDK's own words for which tool and how.
pub(crate) fn tool_said(cause: &(dyn std::error::Error + 'static)) -> Option<String> {
    if let Some(failure) = cause.downcast_ref::<Failure>() {
        return Some(failure.message.clone());
    }
    if let Some(over) = cause.downcast_ref::<TooMuchOutput>() {
        return Some(over.to_string());
    }
    if let Some(unstarted) = cause.downcast_ref::<NotStarted>() {
        return Some(unstarted.to_string());
    }
    cause.downcast_ref::<NotUtf8>().map(ToString::to_string)
}

/// Runs `argv` without a shell in `cwd` with exactly `environment`, writing
/// `stdin` to it. Stdout is bounded to [`MAX_STDOUT`]: exceeding it, a nonzero
/// exit or non-UTF-8 stdout fails. Only the last [`MAX_STDERR`] bytes of stderr
/// are kept, however much the tool writes.
pub fn spawn(argv: &[String], cwd: &Path, stdin: Option<&str>, environment: &BTreeMap<String, String>) -> Result<Output> {
    spawn_bounded(argv, cwd, stdin, environment, MAX_STDOUT)
}

/// [`spawn`] with stdout bounded to `limit` bytes (at most [`MAX_STDOUT`]). A
/// tool that writes more fails with [`TooMuchOutput`], saying how much it
/// wrote: the rest is read, but not kept, up to [`MAX_STDOUT`].
pub fn spawn_bounded(
    argv: &[String],
    cwd: &Path,
    stdin: Option<&str>,
    environment: &BTreeMap<String, String>,
    limit: usize,
) -> Result<Output> {
    let program = argv.first().map(String::as_str).unwrap_or_default();
    spawn_as(std::ffi::OsStr::new(program), argv, cwd, stdin, environment, limit)
}

/// [`spawn_bounded`], starting the file `program` for `argv`'s program, which is still the one a failure names.
fn spawn_as(
    program: &std::ffi::OsStr,
    argv: &[String],
    cwd: &Path,
    stdin: Option<&str>,
    environment: &BTreeMap<String, String>,
    limit: usize,
) -> Result<Output> {
    let limit = limit.min(MAX_STDOUT);
    ensure!(
        !argv.is_empty() && !argv[0].is_empty() && argv.iter().all(|part| !part.contains('\0')),
        "Extractor command must be a nonempty argv without NULs"
    );
    let mut child = Command::new(program)
        .args(&argv[1..])
        .current_dir(cwd)
        .env_clear()
        .envs(environment)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| NotStarted {
            tool: argv[0].clone(),
            error,
        })?;
    let mut input = child.stdin.take().context("Missing child stdin")?;
    let bytes = stdin.unwrap_or_default().as_bytes().to_vec();
    let writer = thread::spawn(move || input.write_all(&bytes));
    let stdout = child.stdout.take().context("Missing child stdout")?;
    // What the tool wrote, kept up to `limit`, and how much: counted past it up to the ceiling.
    let stdout = thread::spawn(move || -> (Vec<u8>, usize) {
        let mut output = Vec::new();
        let mut written = 0;
        let mut buffer = [0; 8192];
        let mut pipe = stdout;
        loop {
            match pipe.read(&mut buffer) {
                Ok(0) | Err(_) => return (output, written),
                Ok(count) => {
                    written += count;
                    if written > MAX_STDOUT {
                        return (output, written);
                    }
                    if written <= limit {
                        output.extend_from_slice(&buffer[..count]);
                    }
                }
            }
        }
    });
    let stderr = child.stderr.take().context("Missing child stderr")?;
    let stderr = thread::spawn(move || tail(stderr, MAX_STDERR));
    let (output, written) = stdout.join().map_err(|_| anyhow!("Output reader panicked"))?;
    if written > MAX_STDOUT {
        // The reader stopped early; stop the tool rather than wait on a full pipe.
        let _ = child.kill();
    }
    let diagnostic = stderr.join().map_err(|_| anyhow!("Diagnostic reader panicked"))?;
    let status = child.wait()?;
    let input = writer.join().map_err(|_| anyhow!("Input writer panicked"))?;
    if written > limit {
        return Err(TooMuchOutput {
            tool: argv[0].clone(),
            limit,
            written: (written <= MAX_STDOUT).then_some(written),
            extraction_limit: None,
        }
        .into());
    }
    let mut failure = None;
    if let Err(error) = input
        && error.kind() != std::io::ErrorKind::BrokenPipe
    {
        failure.get_or_insert(error.to_string());
    }
    if !status.success() {
        failure.get_or_insert(ending::ended(&argv[0], status));
    }
    if let Some(message) = failure {
        return Err(Failure {
            message,
            stdout: output,
            stderr: diagnostic,
        }
        .into());
    }
    let stderr = String::from_utf8_lossy(&diagnostic).into_owned();
    match String::from_utf8(output) {
        Ok(stdout) => Ok(Output { stdout, stderr }),
        Err(_) => Err(NotUtf8.into()),
    }
}

/// Runs `invocation` as a child process, bounded as it says, its program found as `lookup` finds it.
pub(crate) fn run_invocation(invocation: &crate::Invocation<'_>, lookup: &Lookup) -> Result<Output> {
    let crate::Invocation {
        argv,
        cwd,
        stdin,
        environment,
        max_stdout,
    } = invocation;
    let program = argv.first().map(String::as_str).unwrap_or_default();
    let found = lookup.find(program, cwd, environment).map_err(|error| NotStarted {
        tool: program.to_owned(),
        error,
    })?;
    let environment = with_overrides(environment, found.environment, cfg!(windows));
    spawn_as(found.program.as_os_str(), argv, cwd, *stdin, &environment, *max_stdout)
}

/// `environment` with `overrides` in place of the variables they name: on `windows`, whose variable names ignore case,
/// every spelling of one (`Path` for `PATH`) is dropped first, since a child takes the last spelling it is given and
/// would otherwise see the one replaced.
pub(crate) fn with_overrides(
    environment: &BTreeMap<String, String>,
    overrides: Vec<(String, String)>,
    windows: bool,
) -> BTreeMap<String, String> {
    let mut merged = environment.clone();
    for (name, value) in overrides {
        merged.retain(|existing, _| !(windows && existing.eq_ignore_ascii_case(&name)));
        merged.insert(name, value);
    }
    merged
}

/// `error` from running `tool`, in context. A tool that ran and failed said
/// why, or wrote more than the extraction may read ([`crate::TooMuchOutput`]
/// says which setting raises that); installing it is advice only for one that
/// didn't start.
pub fn tool_failure(tool: &str, error: anyhow::Error) -> anyhow::Error {
    let started = !error.chain().any(|cause| {
        cause
            .downcast_ref::<std::io::Error>()
            .is_some_and(|error| matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::PermissionDenied))
    });
    if started {
        error.context(format!("Extractor tool {tool} failed"))
    } else {
        error.context(format!(
            "Extractor tool {tool} failed; install the selected ecosystem's required tool explicitly"
        ))
    }
}

/// Everything `pipe` writes until it closes, keeping only the last `maximum` bytes, from a boundary ([`from_a_boundary`])
/// when the cut falls inside a line.
fn tail(mut pipe: impl Read, maximum: usize) -> Vec<u8> {
    let mut kept = Vec::new();
    // The last byte cut off, once anything is.
    let mut cut: Option<u8> = None;
    let mut buffer = [0; 8192];
    loop {
        match pipe.read(&mut buffer) {
            Ok(0) | Err(_) => break,
            Ok(count) => {
                kept.extend_from_slice(&buffer[..count]);
                if kept.len() > maximum {
                    cut = kept.drain(..kept.len() - maximum).next_back().or(cut);
                }
            }
        }
    }
    let Some(last) = cut else {
        return kept;
    };
    let mut marked = OMITTED.as_bytes().to_vec();
    marked.extend_from_slice(from_a_boundary(&kept, last == b'\n'));
    marked
}

/// `kept`, the end of a longer output: whole when it begins a line (`at_line_start`), else from the line after the
/// first newline in it or, when none follows, after its first whitespace, so it never begins inside a word whose start
/// was cut off, such as a URL's userinfo without the `scheme://` that marks it as one. With nothing after either (no
/// whitespace, or only a final newline), none of it is kept: all of it is that word.
fn from_a_boundary(kept: &[u8], at_line_start: bool) -> &[u8] {
    if at_line_start {
        return kept;
    }
    let after = |at: Option<usize>| at.filter(|at| at + 1 < kept.len()).map(|at| at + 1);
    let start = after(kept.iter().position(|byte| *byte == b'\n'))
        .or_else(|| after(kept.iter().position(u8::is_ascii_whitespace)))
        .unwrap_or(kept.len());
    &kept[start..]
}

#[cfg(test)]
mod tests {
    use super::Failure;

    #[test]
    fn a_long_stderr_keeps_its_end() {
        let written = format!("{}error: the last line\n", "warning: deprecated\n".repeat(20_000));
        let kept = String::from_utf8(super::tail(written.as_bytes(), super::MAX_STDERR)).unwrap();
        assert!(
            kept.starts_with(&format!("{}warning: deprecated\n", super::OMITTED)),
            "{}",
            &kept[..80]
        );
        assert!(kept.ends_with("error: the last line\n"));
        // The 64 KiB kept begin 5 bytes into a 20-byte line, whose other 15 bytes are left out.
        assert_eq!(kept.len(), super::OMITTED.len() + super::MAX_STDERR - 15);
        assert_eq!(super::tail(&b"short"[..], super::MAX_STDERR), b"short");
    }

    #[test]
    fn a_long_stderr_cut_inside_a_url_s_userinfo_keeps_none_of_it() {
        // One line longer than what is kept, whose cut falls inside a URL's password: kept from there, it would begin
        // with the end of the password and no `https://` to mark it as one.
        let url = "https://user:pj-canary-0123456789-pj-canary@example.test/x";
        let line = format!("{url}{} the end\n", "y".repeat(super::MAX_STDERR - url.len() + 20));
        let kept = String::from_utf8(super::tail(line.as_bytes(), super::MAX_STDERR)).unwrap();
        assert_eq!(kept, format!("{}the end\n", super::OMITTED));
        // With no whitespace after the cut, or only a final newline, all that is kept is the end of that word: none of it.
        let ys = "y".repeat(super::MAX_STDERR - url.len() + 20);
        for written in [format!("{url}{ys}"), format!("{url}{}\n", &ys[1..])] {
            assert_eq!(super::tail(written.as_bytes(), super::MAX_STDERR), super::OMITTED.as_bytes());
        }
        // A Windows line ending keeps only its last byte, none of the word.
        let written = format!("{url}{}\r\n", &ys[2..]);
        assert_eq!(
            super::tail(written.as_bytes(), super::MAX_STDERR),
            format!("{}\n", super::OMITTED).as_bytes()
        );
        // Cut where a line begins, the line is kept whole.
        let lines = format!("{}\n{}\n", "a".repeat(10), "b".repeat(super::MAX_STDERR - 1));
        let kept = String::from_utf8(super::tail(lines.as_bytes(), super::MAX_STDERR)).unwrap();
        assert_eq!(kept, format!("{}{}\n", super::OMITTED, "b".repeat(super::MAX_STDERR - 1)));
    }

    #[cfg(unix)]
    #[test]
    fn a_tool_that_writes_a_long_stderr_runs_to_the_end() {
        let script = "i=0; while [ $i -lt 4000 ]; do echo 'warning: a long line of build output'; i=$((i+1)); done >&2; echo done";
        let argv = ["/bin/sh", "-c", script].map(str::to_owned);
        let output = super::spawn(&argv, std::path::Path::new("/"), None, &Default::default()).unwrap();
        assert_eq!(output.stdout, "done\n");
        assert!(output.stderr.starts_with(super::OMITTED));
    }

    #[cfg(unix)]
    #[test]
    fn a_tool_over_its_output_limit_says_how_much_it_wrote_and_what_raises_the_limit() {
        let run = |script: &str, limit: usize| {
            let argv = ["/bin/sh", "-c", script].map(str::to_owned);
            super::spawn_bounded(&argv, std::path::Path::new("/"), None, &Default::default(), limit).unwrap_err()
        };
        // Counted to the end, though only the limit is kept, and reported whatever the exit status.
        let error = run("head -c 3000 /dev/zero; exit 3", 1024);
        let over = error.downcast_ref::<super::TooMuchOutput>().expect("an output limit error");
        assert_eq!((over.limit, over.written), (1024, Some(3000)));
        let message = error.to_string();
        assert!(
            message.starts_with("/bin/sh wrote 3000 bytes (2 KiB) to stdout, more than the extraction's limit of 1024 bytes (1 KiB)")
                && message.contains("set execution.maxOutputBytes to at least 3000 (it may be up to 134217728, 128 MiB)"),
            "{message}"
        );
        // Past the ceiling no setting helps: the tool is stopped and the projection must narrow.
        let error = run(&format!("head -c {} /dev/zero; exec sleep 30", super::MAX_STDOUT + 1), 1024);
        let over = error.downcast_ref::<super::TooMuchOutput>().unwrap();
        assert_eq!(over.written, None);
        assert!(
            error.to_string().contains("the most execution.maxOutputBytes may allow: narrow"),
            "{error}"
        );
        // Exactly the limit is fine.
        let argv = ["/bin/sh", "-c", "head -c 1024 /dev/zero"].map(str::to_owned);
        let output = super::spawn_bounded(&argv, std::path::Path::new("/"), None, &Default::default(), 1024).unwrap();
        assert_eq!(output.stdout.len(), 1024);
    }

    fn failure(stdout: &str, stderr: &str) -> String {
        Failure {
            message: "mvnw exited with exit code 1".into(),
            stdout: stdout.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
        }
        .to_string()
    }

    #[test]
    fn a_failure_says_what_the_tool_said_on_stderr_else_stdout() {
        assert_eq!(
            failure("progress\n", "error: no JDK\n"),
            "mvnw exited with exit code 1: error: no JDK\n"
        );
        // Maven and `dotnet restore` report errors on stdout.
        assert_eq!(
            failure("[ERROR] Failed to execute goal\n", " \n"),
            "mvnw exited with exit code 1: [ERROR] Failed to execute goal\n"
        );
        let long = format!(
            "{}App.csproj : error NU1301: Unable to load the service index\n",
            "  Determining projects to restore...\n".repeat(1_000)
        );
        let said = failure(&long, "");
        assert!(
            said.starts_with("mvnw exited with exit code 1: [earlier output omitted]\n  Determining"),
            "{said}"
        );
        assert!(said.ends_with("App.csproj : error NU1301: Unable to load the service index\n"));
        assert!(said.len() < 3200, "{said}");
    }

    #[test]
    fn the_end_of_a_long_text_starts_at_a_line() {
        assert_eq!(super::end("short", 10), "short");
        assert_eq!(super::end("one\ntwo\nthree\n", 8), "[earlier output omitted]\nthree\n");
        assert_eq!(super::end("one\ntwo\n", 4), "[earlier output omitted]\ntwo\n");
        // A last line longer than the limit is cut; a character never is.
        assert_eq!(super::end("ééé", 3), "[earlier output omitted]\né");
    }

    #[cfg(unix)]
    #[test]
    fn a_failure_after_a_long_stderr_shows_its_error() {
        let script = "i=0; while [ $i -lt 4000 ]; do echo 'warning: a long line of build output'; i=$((i+1)); done >&2; echo 'error: the last line' >&2; exit 1";
        let argv = ["/bin/sh", "-c", script].map(str::to_owned);
        let error = super::spawn(&argv, std::path::Path::new("/"), None, &Default::default()).unwrap_err();
        let error = error.context("Extractor tool /bin/sh failed");
        let shown = format!("{error:#}");
        assert!(
            shown.ends_with("warning: a long line of build output\nerror: the last line\n"),
            "{shown}"
        );
        // The runner shows the first 4,096 characters of an extractor's stderr, its error first.
        assert!(shown.chars().count() < 4096 - 512, "{}", shown.len());
    }

    #[cfg(unix)]
    #[test]
    fn a_tools_output_is_bounded_by_the_definitions_output_limit() {
        let context = |execution: serde_json::Value| {
            let request = serde_json::json!({
                "protocolVersion": 0,
                "projection": {"id": "t", "definition": {"id": "t", "extractor": "t", "execution": execution}},
                "repository": {"root": "/", "revision": {"kind": "working-tree", "ref": "working-tree", "commit": "0".repeat(40), "dirty": false}},
                "capabilities": {"trusted": true, "network": false}
            });
            crate::Context::new("t", request).unwrap()
        };
        assert_eq!(context(serde_json::json!({})).max_tool_output(), super::DEFAULT_STDOUT);
        assert_eq!(
            context(serde_json::json!({"maxOutputBytes": u64::MAX})).max_tool_output(),
            super::MAX_STDOUT
        );
        let cx = context(serde_json::json!({"maxOutputBytes": 1000}));
        let error = cx
            .tool("/bin/sh")
            .args(["-c", "head -c 2000 /dev/zero"])
            .dir("/")
            .skip_trust_check()
            .run()
            .unwrap_err();
        let shown = format!("{error:#}");
        // Too much output, not a missing tool.
        assert!(
            shown.starts_with("Extractor tool /bin/sh failed: /bin/sh wrote 2000 bytes")
                && shown.contains("limit of 1000 bytes")
                && shown.contains("set execution.maxOutputBytes to at least 2000"),
            "{shown}"
        );
        assert!(!shown.contains("install"), "{shown}");
    }

    #[cfg(unix)]
    #[test]
    fn diagnostics_keep_the_latest() {
        let request = serde_json::json!({
            "protocolVersion": 0,
            "projection": {"id": "t", "definition": {"id": "t", "extractor": "t"}},
            "repository": {"root": "/", "revision": {"kind": "working-tree", "ref": "working-tree", "commit": "0".repeat(40), "dirty": false}},
            "capabilities": {"trusted": true, "network": false}
        });
        let cx = crate::Context::new("t", request).unwrap();
        cx.diagnose("an early note");
        cx.tool("/bin/sh")
            .args([
                "-c",
                "i=0; while [ $i -lt 2000 ]; do echo 'warning: a long line of build output' >&2; i=$((i+1)); done",
            ])
            .dir("/")
            .env_clear()
            .skip_trust_check()
            .run_reporting()
            .unwrap();
        cx.diagnose("error: the last line");
        let diagnostics = cx.diagnostics();
        assert!(diagnostics.starts_with(super::OMITTED), "{}", &diagnostics[..80]);
        assert!(diagnostics.ends_with("warning: a long line of build output\nerror: the last line\n"));
        assert!(diagnostics.len() <= 32 * 1024 + super::OMITTED.len());
    }

    #[test]
    fn a_long_one_line_diagnostic_s_credentials_are_removed_before_it_is_cut() {
        // An absolute root on every platform (`/` isn't one on Windows); the test runs nothing in it.
        let root = tempfile::tempdir().unwrap();
        let request = serde_json::json!({
            "protocolVersion": 0,
            "projection": {"id": "t", "definition": {"id": "t", "extractor": "t"}},
            "repository": {"root": root.path(), "revision": {"kind": "working-tree", "ref": "working-tree", "commit": "0".repeat(40), "dirty": false}},
            "capabilities": {"trusted": true, "network": false}
        });
        let cx = crate::Context::new("t", request).unwrap();
        // One line longer than the diagnostics keep, whose cut falls inside a URL's password: cut first, they would
        // keep the end of the password without the `https://` that marks it as one.
        // Cut first, the 32 KiB kept would start with the password's last word; without its credentials, the line is
        // still one byte longer than that.
        let url = "https://user:pj-canary-0123456789-pj-canary-0123456789-pj-canary@example.test/x";
        let line = format!("{url}{}", "y".repeat(32 * 1024 - url.len() + 57));
        cx.diagnose(&line);
        let diagnostics = cx.diagnostics();
        assert!(diagnostics.starts_with(super::OMITTED), "{}", &diagnostics[..80]);
        assert!(!diagnostics.contains("canary"), "{}", &diagnostics[..80]);
    }
}
