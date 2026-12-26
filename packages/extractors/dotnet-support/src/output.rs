//! What a failed `dotnet build`, `restore` or `publish` said, errors first, and without a feed's credentials.
//!
//! MSBuild writes errors and warnings as they happen and a large project's
//! analyzers can write thousands of warnings after its first error, so the end
//! of its output, which a failure otherwise keeps, can hold only warnings.

use projections_extractor_sdk::Failure;
use std::collections::HashSet;

/// Bytes of the rewritten output at most: inside the 3 KiB a failure shows, so
/// it is shown whole rather than cut to its end.
const BUDGET: usize = 2800;
/// Of [`BUDGET`], the bytes the error lines may take; the tail gets the rest.
const ERRORS: usize = 2000;
/// Bytes kept of one very long line.
const LINE: usize = 600;

/// Everything a failed `dotnet` command in `error`'s chain said, its stdout then
/// its stderr, rather than the end of it its message keeps, which can start past
/// its first error: for telling why it failed. `error`'s message when the command
/// said nothing or none failed.
pub fn said_in_full(error: &anyhow::Error) -> String {
    match error.downcast_ref::<Failure>() {
        Some(failure) if !failure.stdout.is_empty() || !failure.stderr.is_empty() => format!(
            "{}\n{}",
            String::from_utf8_lossy(&failure.stdout),
            String::from_utf8_lossy(&failure.stderr)
        ),
        _ => format!("{error:#}"),
    }
}

/// Rewrites the output of the failed `dotnet` command in `error`'s chain to
/// [`errors_first`], when it reported any error lines.
pub fn abridged(mut error: anyhow::Error) -> anyhow::Error {
    if let Some(failure) = error.downcast_mut::<Failure>() {
        let output = format!(
            "{}\n{}",
            String::from_utf8_lossy(&failure.stdout),
            String::from_utf8_lossy(&failure.stderr)
        );
        if let Some(shown) = errors_first(&output) {
            failure.stdout = Vec::new();
            failure.stderr = shown.into_bytes();
        }
    }
    error
}

/// `output`'s distinct error lines (`error CS0103: …`, `error NETSDK1147: …`,
/// `error NU1301: …`, MSBuild's `error : …`) first, then how many errors,
/// warnings and other lines were left out, then its last lines; `None` when it
/// reported no error.
pub(crate) fn errors_first(output: &str) -> Option<String> {
    let mut seen = HashSet::new();
    // MSBuild repeats each error and warning in its summary.
    let lines: Vec<&str> = output
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.trim().is_empty() && seen.insert(line.trim()))
        .collect();
    let errors: Vec<usize> = (0..lines.len()).filter(|index| kind(lines[*index]) == Kind::Error).collect();
    if errors.is_empty() {
        return None;
    }
    let mut shown = HashSet::new();
    let mut head: Vec<String> = Vec::new();
    let mut used = 0;
    for index in &errors {
        let line = cut(without_credentials(lines[*index].trim()));
        if !head.is_empty() && used + line.len() + 1 > ERRORS {
            break;
        }
        used += line.len() + 1;
        head.push(line);
        shown.insert(*index);
    }
    let mut tail = Vec::new();
    for index in (0..lines.len()).rev() {
        if shown.contains(&index) {
            continue;
        }
        let line = cut(without_credentials(lines[index].trim()));
        if used + line.len() + 1 > BUDGET - 100 {
            break;
        }
        used += line.len() + 1;
        tail.push(line);
        shown.insert(index);
    }
    tail.reverse();
    let omitted = |wanted: Kind| {
        (0..lines.len())
            .filter(|index| !shown.contains(index) && kind(lines[*index]) == wanted)
            .count()
    };
    let counts: Vec<String> = [
        (omitted(Kind::Error), "more error", "more errors"),
        (omitted(Kind::Warning), "warning", "warnings"),
        (omitted(Kind::Other), "other line", "other lines"),
    ]
    .into_iter()
    .filter(|(count, ..)| *count > 0)
    .map(|(count, one, many)| format!("{count} {}", if count == 1 { one } else { many }))
    .collect();
    let mut text = head.join("\n");
    text.push('\n');
    if let Some((last, rest)) = counts.split_last() {
        let counted = if rest.is_empty() {
            last.clone()
        } else {
            format!("{} and {last}", rest.join(", "))
        };
        text.push_str(&format!("[{counted} omitted]\n"));
    }
    for line in tail {
        text.push_str(&line);
        text.push('\n');
    }
    Some(text)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Kind {
    Error,
    Warning,
    Other,
}

/// Whether a line reports an error, a warning or neither, by the first marker it has.
pub(crate) fn kind(line: &str) -> Kind {
    match (marker(line, "error"), marker(line, "warning")) {
        (Some(error), Some(warning)) if warning < error => Kind::Warning,
        (Some(_), _) => Kind::Error,
        (None, Some(_)) => Kind::Warning,
        (None, None) => Kind::Other,
    }
}

/// Where `word` marks a diagnostic in `line`: at its start or after a `:`, then
/// an optional code (`CS0103`, `NU1301`, `MSB4018`, or an application's own, such as `MissingVersion` or `ERR_CONFIG`:
/// a capital, then letters, digits and underscores) and a `:`.
pub(crate) fn marker(line: &str, word: &str) -> Option<usize> {
    let mut from = 0;
    while let Some(found) = line[from..].find(word) {
        let at = from + found;
        from = at + word.len();
        let before = line[..at].trim_end();
        if !(before.is_empty() || before.ends_with(':')) {
            continue;
        }
        let rest = line[from..].trim_start();
        let length = rest
            .find(|character: char| !(character.is_ascii_alphanumeric() || character == '_'))
            .unwrap_or(rest.len());
        let code = &rest[..length];
        let coded = code.is_empty() || code.starts_with(|character: char| character.is_ascii_uppercase());
        if coded && rest[length..].trim_start().starts_with(':') {
            return Some(at);
        }
    }
    None
}

/// A line cut to [`LINE`] bytes, at a character boundary.
fn cut(mut line: String) -> String {
    if line.len() > LINE {
        let mut end = LINE;
        while !line.is_char_boundary(end) {
            end -= 1;
        }
        line.truncate(end);
    }
    line
}

/// `text` without the credentials of any URL in it (`https://user:token@host/…`).
pub fn without_credentials(text: &str) -> String {
    let mut text = text.to_owned();
    let mut from = 0;
    while let Some(found) = text[from..].find("://") {
        let host = from + found + 3;
        let end = text[host..]
            .find(|character: char| character == '/' || character.is_whitespace())
            .map_or(text.len(), |end| host + end);
        if let Some(at) = text[host..end].rfind('@') {
            text.replace_range(host..host + at + 1, "");
        }
        from = host;
    }
    text
}

#[cfg(test)]
mod tests {
    use super::{Kind, errors_first, kind};

    #[test]
    fn lines_are_errors_warnings_or_neither() {
        assert_eq!(
            kind("/r/A.cs(3,9): error CS0103: The name 'x' does not exist [/r/A.csproj]"),
            Kind::Error
        );
        assert_eq!(kind("/r/A.csproj : error NU1301: Unable to load the service index"), Kind::Error);
        assert_eq!(kind("/sdk/NuGet.targets(198,5): error : Could not find file 'x'."), Kind::Error);
        assert_eq!(kind("MSBUILD : error MSB1009: Project file does not exist."), Kind::Error);
        assert_eq!(
            kind("error NETSDK1147: To build this project, the following workloads must be installed"),
            Kind::Error
        );
        assert_eq!(
            kind("/r/A.cs(9,5): warning CA1822: Member 'Run' does not access instance data; an error: maybe"),
            Kind::Warning
        );
        assert_eq!(kind("Build FAILED."), Kind::Other);
        assert_eq!(kind("/r/errors/A.cs is fine"), Kind::Other);
    }

    #[test]
    fn credentials_are_left_out_before_a_long_line_is_cut() {
        let token = "t".repeat(700);
        let line = format!(
            "/r/A.csproj : error NU1301: Unable to load the service index for source https://build:{token}@feed.test/v3/index.json."
        );
        let shown = errors_first(&line).unwrap();
        assert!(!shown.contains("ttt") && !shown.contains("build:"), "{shown}");
        assert!(shown.contains("https://feed.test/v3/index.json."), "{shown}");
    }
}
