//! Failures of .NET extraction's inputs, and the errors a failed `dotnet` command reported, read from all it said:
//! each `CODE: message`, without the paths MSBuild puts around it ([`reported_errors`]).

use projections_extractor_sdk::{Diagnostic, Failed, fail};
use std::collections::BTreeSet;

/// `error` reported as failing for `summary`, its own text the first error's message, at `path` when it names one. An
/// error that already reports a failure is kept, so the more precise summary wins
/// (.decisions/0034-failure-summaries-are-the-sdks-words.md).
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

/// The failure of `inputs.<name>` that isn't a nonempty string, for `error`.
pub(crate) fn invalid_input(name: &str, error: anyhow::Error) -> anyhow::Error {
    failing(&format!("inputs.{name} isn't a nonempty string: set it to one"), None, error)
}

/// One MSBuild error line, parsed: its code, if any, and its message.
#[derive(Debug, PartialEq, Eq)]
struct Error {
    code: Option<String>,
    message: String,
}

/// The distinct errors the failed `dotnet` command in `error`'s chain reported, in order, from all it said
/// ([`crate::said_in_full`]): each `CODE: message`, or its message when it has no code, without the paths MSBuild puts
/// around it or a URL's credentials. A warning is none, even one that quotes an error.
pub fn reported_errors(error: &anyhow::Error) -> Vec<String> {
    errors(&crate::said_in_full(error))
        .into_iter()
        .map(|error| match error.code {
            Some(code) => format!("{code}: {}", error.message),
            None => error.message,
        })
        .collect()
}

/// The distinct error lines of what a build said, parsed, in order.
fn errors(said: &str) -> Vec<Error> {
    let mut seen = BTreeSet::new();
    said.lines()
        .map(str::trim)
        // MSBuild repeats each error in its summary.
        .filter(|line| seen.insert(*line))
        .filter_map(parse)
        .collect()
}

/// An MSBuild error line, parsed; `None` for any other line, a warning that quotes an error (`warning : error: …`)
/// included: a line is what its first marker says it is ([`crate::output::kind`]). The project MSBuild names at its end
/// is no part of its message.
fn parse(line: &str) -> Option<Error> {
    if crate::output::kind(line) != crate::output::Kind::Error {
        return None;
    }
    let line = project_suffix(line).map_or(line, |(rest, _)| rest.trim_end());
    let at = crate::output::marker(line, "error")?;
    let rest = line[at + "error".len()..].trim_start();
    let (code, message) = rest.split_once(':')?;
    let code = code.trim();
    let message = message.trim();
    if message.is_empty() {
        return None;
    }
    Some(Error {
        code: (!code.is_empty()).then(|| code.to_owned()),
        message: crate::without_credentials(message),
    })
}

/// The project MSBuild names at the end of a line (`… [/w/src/App [test]/App.csproj]`), and the line before it: the
/// first ` [` opening an absolute path to a project or solution file that runs to the line's closing `]` without
/// closing a field before it (`] [` and another absolute path), so a bracketed path the message ends with
/// (`[/w/lib/A.dll]`) stays the message's, and brackets in the project's own path (`[/w/App [test]/App.csproj]`,
/// `[/w/App [/src/App.csproj]`, `[/w/Lib [test] [net8]/Lib.csproj]`) don't cut it short. A multi-targeted project's build context after it (`App.csproj::TargetFramework=net8.0`) isn't its path.
fn project_suffix(line: &str) -> Option<(&str, &str)> {
    let inner_end = line.strip_suffix(']')?.len();
    // The project's field opens at or after the last place a field closes and another absolute path opens (`] [/…`).
    let from = line[..inner_end]
        .rmatch_indices("] [")
        .find(|(end, _)| absolute(&line[end + 3..inner_end]))
        .map_or(0, |(end, _)| end + 1);
    line[from..].match_indices(" [").find_map(|(at, _)| {
        let at = from + at;
        let suffix = line.get(at + 2..inner_end)?;
        let project = suffix.split_once(BUILD_CONTEXT).map_or(suffix, |(project, _)| project);
        (absolute(project) && project_file(project)).then(|| (&line[..at], project))
    })
}

/// What separates a project's path from the global properties it was built with in MSBuild's suffix.
const BUILD_CONTEXT: &str = "::";

/// Whether `path` is absolute on any platform MSBuild runs on: `/…`, `\\server\…` or `C:\…`.
fn absolute(path: &str) -> bool {
    let bytes = path.as_bytes();
    path.starts_with('/')
        || path.starts_with(r"\\")
        || (bytes.len() > 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/'))
}

/// Whether `path` names a project (`.csproj`, `.vbproj`, `.fsproj`, `.proj`) or solution (`.sln`, `.slnx`, `.slnf`).
fn project_file(path: &str) -> bool {
    let path = path.to_ascii_lowercase();
    path.ends_with("proj") || [".sln", ".slnx", ".slnf"].iter().any(|extension| path.ends_with(extension))
}

#[cfg(test)]
mod tests {
    use super::{Error, errors, parse};

    #[test]
    fn msbuild_error_lines_are_parsed_and_warnings_and_repeats_left_out() {
        let said = "\
/w/checkout/src/Engine/namespaces/VariableProvider.cs(54,34): error CS0103: The name 'SessionStateStrings' does not exist in the current context [/w/checkout/src/Engine/Engine.csproj]
/w/checkout/src/Engine/Old.cs(3,1): warning CS0168: The variable 'x' is declared but never used [/w/checkout/src/Engine/Engine.csproj]
/w/checkout/src/Engine/namespaces/VariableProvider.cs(54,34): error CS0103: The name 'SessionStateStrings' does not exist in the current context [/w/checkout/src/Engine/Engine.csproj]
/w/checkout/src/App/App.csproj : error NU1301: Unable to load the service index for source https://user:secret@feed.example/v3/index.json.
error MSB1009: Project file does not exist.
";
        let found = errors(said);
        assert_eq!(found.len(), 3);
        assert_eq!(
            found[0],
            Error {
                code: Some("CS0103".into()),
                message: "The name 'SessionStateStrings' does not exist in the current context".into(),
            }
        );
        assert_eq!(found[1].code.as_deref(), Some("NU1301"));
        assert!(!found[1].message.contains("secret"), "{}", found[1].message);
        assert_eq!(
            found[2],
            Error {
                code: Some("MSB1009".into()),
                message: "Project file does not exist.".into(),
            }
        );
        assert_eq!(parse("Build FAILED."), None);
        assert_eq!(
            parse("App.csproj(8,5): warning : error: optional generator unavailable [App.csproj]"),
            None
        );
        // Brackets in the project's path or the message don't move the project suffix.
        let bracketed =
            parse("/w/src/App [test]/X.cs(1,2): error CS0103: The name 'a[0]' does not exist [/w/src/App [test]/App.csproj]").unwrap();
        assert_eq!(bracketed.message, "The name 'a[0]' does not exist");
        // A bracketed path the message ends with stays the message's.
        let referenced = parse("error MSB3245: Could not resolve the reference [/w/lib/A.dll] [/w/app/App.csproj]").unwrap();
        assert_eq!(referenced.message, "Could not resolve the reference [/w/lib/A.dll]");
        // A ` [` inside the project's path is the path's.
        let opened = parse("error MSB4018: Failed [/work/App [/src/App.csproj]").unwrap();
        assert_eq!(opened.message, "Failed");
        // Adjacent bracketed folders are the path's too.
        let adjacent = parse("error MSB4018: Failed [/w/Lib [test] [net8]/Lib.csproj]").unwrap();
        assert_eq!(adjacent.message, "Failed");
        // A multi-targeted dependency's suffix names it with the target framework it was built for.
        let targeted = parse(
            "Lib.cs(3,1): error CS0246: The type 'Gen' could not be found [/w/src/Dependency/Dependency.csproj::TargetFramework=net8.0]",
        )
        .unwrap();
        assert_eq!(targeted.message, "The type 'Gen' could not be found");
        // A tool, not a file, names the error as a file does.
        for (line, code) in [
            ("MSBUILD : error MSB1009: Project file does not exist.", "MSB1009"),
            ("CSC : error CS0006: Metadata file 'x.dll' could not be found", "CS0006"),
        ] {
            assert_eq!(parse(line).unwrap().code.as_deref(), Some(code), "{line}");
        }
    }
}
