//! Why a process failed, in one line someone can act on: the failure the extractor reported itself, else the line of
//! its stderr that names the error, then what the runner knows about the run that the extractor doesn't.

/// Why a process failed, by the first of these that it gives:
///
/// 1. the failure it reported itself ([`structured`]): an extractor knows which of its tool's diagnostics is the cause;
/// 2. for one stopped at its timeout, the runner's message, which says how long it had and how to give it longer;
/// 3. the line of its stderr that says so ([`reported`]), never the bare last line when one names a file, nor a line
///    announcing a part it read apart (`projections_extractor_sdk::apart`), which is progress;
/// 4. how it exited.
pub fn process_reason(failure: &super::ProcessFailure) -> String {
    if let Some(failed) = structured(failure) {
        return failed.to_string();
    }
    if failure.timed_out() {
        return failure.message().to_owned();
    }
    reported(&projections_extractor_sdk::apart::without_announcements(&failure.stderr())).unwrap_or_else(|| failure.message().to_owned())
}

/// The failure an extractor reported on stdout, in the protocol's failure report (an SDK's `fail`), when it did.
pub fn structured(failure: &super::ProcessFailure) -> Option<projections_extractor_sdk::Failed> {
    projections_extractor_sdk::read_failure_report(&failure.stdout).map(|(failed, _)| failed)
}

/// The failure an extractor reported itself, when `error` is a process that did, with what the runner knows about the
/// run ([`Circumstance`]).
pub fn reported_failure(error: &anyhow::Error) -> Option<String> {
    let failed = error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .find(|failure| !failure.is_git())
        .and_then(structured)?;
    Some(with_circumstances(error, failed.to_string()))
}

/// What the runner knows about a failed run that the extractor can't: what the revision borrowed (the working tree's
/// installed packages, for a commit whose lockfiles differ). Added to an extraction's error as context, and said after
/// its reason rather than before it.
#[derive(Debug)]
pub struct Circumstance(pub String);

impl std::fmt::Display for Circumstance {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str(&self.0)
    }
}

impl std::error::Error for Circumstance {}

/// `error` with `circumstance` when it is an extractor that ran and failed (not one that timed out or couldn't start, or
/// whose toolchain is older than the project requires ([`toolchain_shortfall`]), which what it borrowed doesn't explain).
pub(super) fn with_circumstance(circumstance: Option<&str>, error: anyhow::Error) -> anyhow::Error {
    let ran_and_failed = error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .any(|failure| !failure.timed_out() && !failure.is_git());
    match circumstance {
        Some(circumstance) if ran_and_failed && !toolchain_shortfall(&error) => error.context(Circumstance(circumstance.to_owned())),
        _ => error,
    }
}

/// Whether `error` is an extractor that failed because the toolchain it ran is older than the project requires: a Go
/// built-in that says so, or Go's own `go.mod requires go >= …` in what any extractor reported or wrote. Its own advice
/// (install that toolchain, or let Go switch to it) is what to do, not anything about the packages it borrowed.
fn toolchain_shortfall(error: &anyhow::Error) -> bool {
    use projections_extractor_catalog::candidacy::go_toolchain;
    error
        .chain()
        .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
        .filter(|failure| !failure.is_git())
        .any(|failure| {
            structured(failure).is_some_and(|failed| {
                failed.summary == go_toolchain::NEWER_GO_NEEDED || go_toolchain::reported(&failed.to_string()).is_some()
            }) || go_toolchain::reported(&failure.stderr()).is_some()
        })
}

/// `reason`, then the [`Circumstance`] of `error`, if it has one.
pub fn with_circumstances(error: &anyhow::Error, reason: String) -> String {
    match error.downcast_ref::<Circumstance>() {
        Some(circumstance) => {
            let stop = if reason.ends_with(['.', '!', '?']) { "" } else { "." };
            format!("{reason}{stop} {circumstance}")
        }
        None => reason,
    }
}

/// The line of a failed process's stderr that says what went wrong: an
/// extractor's own report (the SDK writes `Extractor <id>: …` first; when it
/// reports a tool that failed, with what the tool said first, and that is a
/// warning or the like, the tool's first located error line ([`located_line`])
/// or its last error line instead), the
/// first `Error:`-style line (Node's `Error: Cannot find module …` after its
/// source location and excerpt), else the first line naming a file and line
/// with a message, a Python traceback's last line, or a Rust
/// panic's message. Locations (`path:line[:column]`, stack frames), source
/// excerpts with their carets and blank lines never are; otherwise the first
/// line left.
pub fn reported(stderr: &str) -> Option<String> {
    let lines: Vec<&str> = stderr.lines().map(str::trim).collect();
    if let Some(message) = panic_message(&lines) {
        return Some(message);
    }
    let mut candidates: Vec<(usize, &str)> = vec![];
    for (index, line) in lines.iter().enumerate() {
        if is_caret(line) {
            // The source excerpt the caret points into.
            if candidates.last().is_some_and(|(at, _)| *at + 1 == index) {
                candidates.pop();
            }
            continue;
        }
        if !line.is_empty() && !is_location(line) && !is_noise(line) {
            candidates.push((index, line));
        }
    }
    let candidates: Vec<&str> = candidates.into_iter().map(|(_, line)| line).collect();
    if lines.contains(&"Traceback (most recent call last):") {
        // A traceback's frames and excerpts come first; the exception is last.
        return candidates
            .iter()
            .rev()
            .find(|line| is_error(line))
            .or(candidates.last())
            .map(|line| (*line).to_owned());
    }
    let first = candidates.first()?;
    if first.starts_with("Extractor ") {
        // A tool's long output keeps only its end, where the tool says why it failed (the SDK's `Failure`): the first
        // line there naming a file, else its last error line, else its last line.
        if let Some(context) = first.strip_suffix("[earlier output omitted]") {
            let tail = &candidates[1..];
            if let Some(line) = tail
                .iter()
                .find(|line| located_line(line))
                .or_else(|| tail.iter().rev().find(|line| is_error(line)))
                .or(tail.last())
            {
                return Some(format!("{context}{line}"));
            }
        }
        return Some(tool_failure(first, &candidates[1..]).unwrap_or_else(|| (*first).to_owned()));
    }
    let chosen = candidates
        .iter()
        .find(|line| is_error(line))
        .or_else(|| candidates.iter().find(|line| located_line(line)))
        .unwrap_or(first);
    Some((*chosen).to_owned())
}

/// A line naming where an error is, a file and line, then saying what: `src/a.ts:924: TS2353: …`,
/// `src/a.ts:3:5 - error TS2304: …` or `App.cs(12,7): error CS0103: …`. A bare location (`/app/x.js:3:9`), a stack
/// frame and a warning (`settings.py:105: UserWarning: …`, `App.cs(4,1): warning CS0168: …`) never are: the first
/// such line is where a compiler's errors start, where the last line is often the end of a nested explanation.
pub fn located_line(line: &str) -> bool {
    static LOCATED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        // A path may hold brackets, parentheses and spaces (`src/[id]/page.tsx`, `app/(shop)/my page.tsx`).
        regex::Regex::new(
            r"^(?:[A-Za-z]:)?[\w./\\@~+\-\[\]()][\w./\\@~+\-\[\]() ]*\.\w+(?::\d+(?::\d+)?|\(\d+(?:,\s*\d+)*\))(?::|\s+-)?\s+(\S.*)$",
        )
        .expect("a valid pattern")
    });
    // The severity that follows the location, not a word in its path or message (`src/warning.ts`).
    static WARNING: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(r"^(?:(?i:warning)\b|\w*Warning:)").expect("a valid pattern"));
    // A stack frame names a location too, but where the error passed through, not what it is.
    if line.starts_with("at ") {
        return false;
    }
    LOCATED
        .captures(line)
        .and_then(|captures| captures.get(1))
        .is_some_and(|said| !WARNING.is_match(said.as_str()))
}

/// The SDK's report `first` of a tool that failed (`Extractor <id>: … exited with exit status: 1: ` and the first
/// line the tool said, if it said anything on it), naming why: when the tool's first line doesn't (a warning it
/// printed before failing, as Django's `UserWarning: SECRET_KEY …` before an `ImportError`), the first line it said
/// after it (`rest`) that names a file ([`located_line`]), else its last error line, else its first and last lines.
/// `None` when `first` reports no tool that failed, or the tool's first line is an error or names a file.
fn tool_failure(first: &str, rest: &[&str]) -> Option<String> {
    static EXITED: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"exited with (?:exit )?(?:status|code):? -?[0-9]+:(?: |$)").expect("a valid pattern")
    });
    let at = EXITED.find(first)?.end();
    let (context, said) = (first[..at].trim_end(), first[at..].trim());
    let names = |line: &str| is_error(line) || error_line(line);
    if names(said) || located_line(said) {
        return None;
    }
    if let Some(error) = rest
        .iter()
        .find(|line| located_line(line))
        .or_else(|| rest.iter().rev().find(|line| names(line)))
    {
        return Some(format!("{context} {error}"));
    }
    let last = rest.last()?;
    Some(if said.is_empty() {
        format!("{context} {last}")
    } else {
        format!("{context} {said} … {last}")
    })
}

/// An error line: `error: …`, a compiler's or MSBuild's `error CS0246: …` (after a location, as in
/// `App.csproj : error NETSDK1147: …`), `Error: …`, `System.IO.IOException: …`, `error[E0425]: …` or `fatal: …`.
pub fn error_line(line: &str) -> bool {
    static ERROR: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(r"(?:^|[\s:)])error(?:\s+[A-Z]+[0-9]+)?\s?:|^error\[|^(?:Uncaught\s+)?[\w.$]*(?:Error|Exception):|^fatal:")
            .expect("a valid pattern")
    });
    ERROR.is_match(line)
}

/// A Rust panic's message: `thread 'main' panicked at src/main.rs:3:5:` then the
/// message on the next line, or `panicked at 'message', src/main.rs:3:5` before Rust 1.73.
fn panic_message(lines: &[&str]) -> Option<String> {
    let index = lines
        .iter()
        .position(|line| line.starts_with("thread '") && line.contains("' panicked at "))?;
    let after = lines[index].split_once("' panicked at ")?.1;
    if let Some(rest) = after.strip_prefix('\'') {
        return rest.rsplit_once("', ").map(|(message, _)| message.to_owned());
    }
    lines[index + 1..]
        .iter()
        .find(|line| !line.is_empty())
        .filter(|line| !is_noise(line))
        .map(|line| (*line).to_owned())
}

/// Only a source location: `node:internal/modules/cjs/loader:1607`,
/// `/app/x.js:3:9`, a stack frame (`at f (x.js:1:2)`) or a traceback's
/// `File "x.py", line 3, in f`.
fn is_location(line: &str) -> bool {
    if line.starts_with("at ") || (line.starts_with("File \"") && line.contains("\", line ")) {
        return true;
    }
    let line = line.trim_start_matches('(').trim_end_matches(')');
    if line.contains(char::is_whitespace) {
        return false;
    }
    let mut parts = line.rsplitn(3, ':');
    let last = parts.next().unwrap_or_default();
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    match (parts.next(), parts.next()) {
        (Some(middle), Some(path)) if digits(middle) => digits(last) && !path.is_empty(),
        (Some(_), _) => digits(last),
        _ => false,
    }
}

/// A caret line under a source excerpt: `^`, `^^^^` or `~~~^~~~`.
fn is_caret(line: &str) -> bool {
    line.contains('^') && line.chars().all(|character| matches!(character, '^' | '~' | ' '))
}

/// Advice and headings that never say what went wrong.
fn is_noise(line: &str) -> bool {
    ["note: run with `RUST_BACKTRACE", "stack backtrace:", "Require stack:", "Node.js v"]
        .iter()
        .any(|prefix| line.starts_with(prefix))
        || (line.starts_with("- ") && is_location(&line[2..].replace(' ', "")))
}

/// An `Error:`-style line: `Error: …`, `TypeError: …`, `ModuleNotFoundError: …`,
/// `error[E0425]: …`, `Uncaught Exception: …` or `fatal: …`.
fn is_error(line: &str) -> bool {
    let line = line.strip_prefix("Uncaught ").unwrap_or(line);
    let Some((head, _)) = line.split_once(':') else {
        return false;
    };
    if head.is_empty() || head.contains(char::is_whitespace) {
        return false;
    }
    let head = head.to_ascii_lowercase();
    head.ends_with("error") || head.ends_with("exception") || head.starts_with("error[") || head == "fatal"
}

#[cfg(test)]
mod tests {
    use super::reported;

    #[test]
    fn node_reports_the_error_after_its_location_and_source_excerpt() {
        let stderr = "node:internal/modules/cjs/loader:1607
  throw err;
  ^

Error: Cannot find module '/repo/tools/missing-extractor.js'
    at Module._resolveFilename (node:internal/modules/cjs/loader:1604:15)
    at Module._load (node:internal/modules/cjs/loader:1346:5) {
  code: 'MODULE_NOT_FOUND',
  requireStack: []
}

Node.js v26.12.1
";
        assert_eq!(
            reported(stderr).unwrap(),
            "Error: Cannot find module '/repo/tools/missing-extractor.js'"
        );
        let thrown = "/repo/extract.mjs:3
JSON.parse(input).nope.deeper
                       ^

TypeError: Cannot read properties of undefined (reading 'deeper')
    at file:///repo/extract.mjs:3:24
";
        assert_eq!(
            reported(thrown).unwrap(),
            "TypeError: Cannot read properties of undefined (reading 'deeper')"
        );
    }

    #[test]
    fn a_python_traceback_reports_its_last_line() {
        let stderr = "Traceback (most recent call last):
  File \"/repo/tools/extract-flags.py\", line 4, in <module>
    import yaml
    ^^^^^^^^^^^
  File \"/usr/lib/python3/importlib/__init__.py\", line 90, in import_module
    return _bootstrap._gcd_import(name[level:], package, level)
ModuleNotFoundError: No module named 'yaml'
";
        assert_eq!(reported(stderr).unwrap(), "ModuleNotFoundError: No module named 'yaml'");
        let chained = "Traceback (most recent call last):
  File \"x.py\", line 1, in <module>
KeyError: 'a'

During handling of the above exception, another exception occurred:

Traceback (most recent call last):
  File \"x.py\", line 3, in <module>
ValueError: bad flag
";
        assert_eq!(reported(chained).unwrap(), "ValueError: bad flag");
    }

    #[test]
    fn a_rust_panic_reports_its_message() {
        let stderr = "thread 'main' panicked at src/main.rs:12:5:
called `Option::unwrap()` on a `None` value
note: run with `RUST_BACKTRACE=1` environment variable to display a backtrace
";
        assert_eq!(reported(stderr).unwrap(), "called `Option::unwrap()` on a `None` value");
        let older = "thread 'main' panicked at 'no flags file', src/main.rs:12:5\nnote: run with `RUST_BACKTRACE=1`\n";
        assert_eq!(reported(older).unwrap(), "no flags file");
    }

    #[test]
    fn a_tool_output_cut_to_its_end_reports_the_tools_last_error() {
        let warnings: String = (0..40).map(|index| format!("warning: unused variable `v{index}`\n")).collect();
        let stderr = format!(
            "Extractor swift-public-api: Extractor tool swift failed: swift exited with exit status: 1: [earlier output omitted]\n{warnings}error: the last line\n"
        );
        assert_eq!(
            reported(&stderr).unwrap(),
            "Extractor swift-public-api: Extractor tool swift failed: swift exited with exit status: 1: error: the last line"
        );
    }

    #[test]
    fn a_nested_diagnostic_is_reported_by_the_first_line_naming_a_file_not_its_last() {
        // vite's sweep (trials#307): the end of a nested TypeScript diagnostic came last, naming no file.
        let stderr = "Extractor typescript-public-api: node exited with exit status: 1: [earlier output omitted]
… are incompatible.
    Type 'string | null | undefined' is not assignable to type 'string'.
packages/vite/src/node/plugins/importAnalysisBuild.ts:924: TS2353: Object literal may only specify known properties
packages/vite/src/node/server/transformRequest.ts:378: TS2345: Argument of type 'SourceMap' is not assignable
  Types of property 'sources' are incompatible.
        Type 'null' is not assignable to type 'string'.
";
        assert_eq!(
            reported(stderr).unwrap(),
            "Extractor typescript-public-api: node exited with exit status: 1: packages/vite/src/node/plugins/importAnalysisBuild.ts:924: TS2353: Object literal may only specify known properties"
        );
        // A custom extractor's own stderr: the first located error, never a warning, a bare location or its last line.
        let custom = "/app/settings.py:105: UserWarning: SECRET_KEY not configured
src/App.cs(4,1): warning CS0168: The variable 'x' is declared but never used
src/App.cs(12,7): error CS0103: The name 'Strings' does not exist in the current context
Build FAILED.";
        assert_eq!(
            reported(custom).unwrap(),
            "src/App.cs(12,7): error CS0103: The name 'Strings' does not exist in the current context"
        );
        let located = "Loading
lib/a.go:3:9: undefined: missing
done";
        assert_eq!(reported(located).unwrap(), "lib/a.go:3:9: undefined: missing");
        assert!(!super::located_line("/app/x.js:3:9"));
        // A warning is told by the severity after its location, not by a word in its path or message.
        assert!(super::located_line("src/warning.ts:3: TS2304: Cannot find name 'warning'."));
        assert!(super::located_line("src/[id]/page.tsx:3: TS2304: Cannot find name 'x'."));
        assert!(super::located_line(
            "app/(shop)/my page.tsx:4:2 - error TS2322: Type 'string' is not assignable."
        ));
        assert!(super::located_line(
            "src/App.cs(12,7): error CS0103: The name 'Strings' does not exist"
        ));
        assert!(!super::located_line("at render (src/app.js:1:2) in the loop"));
        assert_eq!(
            super::reported("Building pages\nsrc/[id]/page.tsx:3: TS2304: Cannot find name 'x'.\nDone").unwrap(),
            "src/[id]/page.tsx:3: TS2304: Cannot find name 'x'."
        );
        assert!(!super::located_line(
            "src/a.ts(3,5): warning TS6133: 'x' is declared but never read."
        ));
        assert!(!super::located_line("/app/settings.py:105: DeprecationWarning: old"));
    }

    #[test]
    fn an_extractors_failure_report_is_its_reason_with_what_the_runner_knows() {
        let report = br#"{"protocolVersion":0,"failure":{"summary":"TypeScript reported 2 errors in the sources the public API reads","first":{"message":"Object literal may only specify known properties","path":"src/build.ts","line":924,"code":"TS2353"}}}"#;
        let failure = super::super::ProcessFailure {
            message: "Extractor typescript-public-api exited with exit status: 1".into(),
            stdout: report.to_vec(),
            stderr: b"Extractor typescript-public-api: TypeScript reported 2 errors\nType 'null' is not assignable to type 'string'.\n"
                .to_vec(),
            timed_out: false,
            overflow: None,
            runner_git: false,
            log: None,
            printed: Vec::new(),
        };
        let error = super::with_circumstance(
            Some("This commit's lockfiles differ from the working tree's (package-lock.json), and it used the working tree's packages."),
            anyhow::Error::from(failure),
        );
        // Shared, the reason leaves out the tool's message, and ends with where the whole error is.
        assert_eq!(
            super::super::diagnostic(&error)["message"],
            format!(
                "TypeScript reported 2 errors in the sources the public API reads. First: src/build.ts:924 TS2353. This commit's lockfiles differ from the working tree's (package-lock.json), and it used the working tree's packages. {}",
                super::super::shared::tests::pointer_here()
            )
        );
        assert_eq!(
            super::super::detail(&error),
            "TypeScript reported 2 errors in the sources the public API reads. First: src/build.ts:924 TS2353: Object literal may only specify known properties. This commit's lockfiles differ from the working tree's (package-lock.json), and it used the working tree's packages."
        );
        // A timeout isn't explained by what the run borrowed.
        let timed_out = super::with_circumstance(
            Some("borrowed"),
            anyhow::Error::from(super::super::ProcessFailure::timeout("projections")),
        );
        assert!(!format!("{timed_out:#}").contains("borrowed"));
    }

    #[test]
    fn a_toolchain_older_than_the_project_requires_isnt_blamed_on_the_borrowed_lockfiles() {
        let borrowed = "This commit's lockfiles differ from the working tree's (go.sum), and it used the working tree's packages: declare prepare steps in .github/projections/environment.json so a workspace installs its own.";
        let failed = |report: &str, stderr: &str| super::super::ProcessFailure {
            message: "Extractor go-public-api exited with exit status: 1".into(),
            stdout: report.as_bytes().to_vec(),
            stderr: stderr.as_bytes().to_vec(),
            timed_out: false,
            overflow: None,
            runner_git: false,
            log: None,
            printed: Vec::new(),
        };
        let go = "go: go.mod requires go >= 1.27.5 (running go 1.27.4; GOTOOLCHAIN=local)";
        // The Go built-ins' own diagnosis is the whole reason.
        let advice = projections_extractor_catalog::candidacy::go_toolchain::advice("1.27.5", "1.27.4");
        let report = serde_json::json!({"protocolVersion": 0, "failure": {
            "summary": projections_extractor_catalog::candidacy::go_toolchain::NEWER_GO_NEEDED, "first": {"message": advice}}});
        let error = super::with_circumstance(Some(borrowed), anyhow::Error::from(failed(&report.to_string(), go)));
        let reason = super::reported_failure(&error).unwrap();
        assert!(reason.starts_with("The module needs a newer Go than the one that ran"), "{reason}");
        assert!(
            reason.contains("install Go 1.27.5") && reason.contains("GOTOOLCHAIN=auto"),
            "{reason}"
        );
        assert!(!reason.contains("lockfiles"), "{reason}");
        // So is Go's own error, as an extractor built on the Go SDK reports it.
        let report = serde_json::json!({"protocolVersion": 0, "failure": {"summary": "go list failed", "first": {"message": go}}});
        let error = super::with_circumstance(Some(borrowed), anyhow::Error::from(failed(&report.to_string(), go)));
        assert_eq!(super::reported_failure(&error).unwrap(), format!("go list failed. First: {go}"));
        // Any other failure still says what it borrowed.
        let report = r#"{"protocolVersion":0,"failure":{"summary":"go list failed","first":{"message":"go: missing go.sum entry"}}}"#;
        let error = super::with_circumstance(Some(borrowed), anyhow::Error::from(failed(report, "")));
        assert!(super::reported_failure(&error).unwrap().ends_with(borrowed));
    }

    #[test]
    fn a_tool_that_warned_before_failing_is_reported_by_its_error() {
        let sdk = "Extractor django-schema: Extractor tool python3 failed: python3 exited with exit status: 1: /app/saleor/settings.py:105: UserWarning: SECRET_KEY not configured, using a random temporary key.
  warnings.warn(
ImportError: cannot import name 'Foo' from 'saleor.core'
";
        assert_eq!(
            reported(sdk).unwrap(),
            "Extractor django-schema: Extractor tool python3 failed: python3 exited with exit status: 1: ImportError: cannot import name 'Foo' from 'saleor.core'"
        );
        // Without an error line, its first and last lines.
        let plain = "Extractor x: Extractor tool t failed: t exited with exit status: 2: Loading settings
Could not reach the database";
        assert_eq!(
            reported(plain).unwrap(),
            "Extractor x: Extractor tool t failed: t exited with exit status: 2: Loading settings … Could not reach the database"
        );
        // A compiler's error between a warning and the tool's last words, and a first line the tool left blank.
        let build =
            "Extractor x: Extractor tool dotnet failed: dotnet exited with exit status: 1: warning NU1903: Package has a vulnerability
/src/App.csproj : error NU1301: Unable to load the service index
Build FAILED.";
        assert_eq!(
            reported(build).unwrap(),
            "Extractor x: Extractor tool dotnet failed: dotnet exited with exit status: 1: /src/App.csproj : error NU1301: Unable to load the service index"
        );
        let blank = "Extractor x: Extractor tool t failed: t exited with exit status: 1:   \nError: missing config";
        assert_eq!(
            reported(blank).unwrap(),
            "Extractor x: Extractor tool t failed: t exited with exit status: 1: Error: missing config"
        );
        // A tool whose first line is the error keeps it.
        let first = "Extractor x: Extractor tool t failed: t exited with exit status: 1: Error: missing config\nlater: note";
        assert_eq!(
            reported(first).unwrap(),
            "Extractor x: Extractor tool t failed: t exited with exit status: 1: Error: missing config"
        );
    }

    #[test]
    fn an_extractors_own_report_and_plain_lines_stay_first() {
        let sdk = "Extractor prisma-schema: Invalid Prisma schema at schema.prisma:89: unclosed model Broken
error: could not compile `helper`
";
        assert_eq!(
            reported(sdk).unwrap(),
            "Extractor prisma-schema: Invalid Prisma schema at schema.prisma:89: unclosed model Broken"
        );
        assert_eq!(
            reported("Waiting for the lock\nfatal: not a git repository\n").unwrap(),
            "fatal: not a git repository"
        );
        assert_eq!(
            reported("\nDeliberate extractor failure\n").unwrap(),
            "Deliberate extractor failure"
        );
        assert_eq!(
            reported("error[E0425]: cannot find value `x`\n --> src/lib.rs:3:5\n").unwrap(),
            "error[E0425]: cannot find value `x`"
        );
        assert_eq!(reported("\n  \n"), None);
        assert_eq!(reported("src/main.rs:3:5\n"), None);
    }
}
