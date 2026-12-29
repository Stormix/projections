//! How a script's failure is reported: the extractor protocol's failure, its first diagnostic at the script's line and
//! column, with a code that tells the kinds apart.

use projections_extractor_sdk::{Diagnostic, fail};
use starlark::ErrorKind;
use starlark::codemap::FileSpan;

/// What kind of failure a script had, its diagnostic's `code`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Code {
    /// It doesn't parse.
    Syntax,
    /// It loads a module that isn't bundled, or a version of one this CLI doesn't have.
    Load,
    /// It fails while it runs: a missing key, a wrong type, a `fail()`.
    Runtime,
    /// It ran past its execution budget or call depth.
    Limit,
    /// Its pipeline isn't one: no `pipeline` function, or a stage name the pipeline doesn't have, or has twice.
    Pipeline,
}

impl Code {
    /// The diagnostic's `code`.
    pub fn as_str(self) -> &'static str {
        match self {
            Code::Syntax => "script/syntax",
            Code::Load => "script/load",
            Code::Runtime => "script/runtime",
            Code::Limit => "script/limit",
            Code::Pipeline => "script/pipeline",
        }
    }

    /// The failure's summary, in the SDK's words (decision 0034), naming the script and, when it was running one, the
    /// stage.
    fn summary(self, path: &str, stage: Option<&str>) -> String {
        let what = match self {
            Code::Syntax => "doesn't parse".to_owned(),
            Code::Load => "loads a module this CLI doesn't bundle".to_owned(),
            Code::Limit => "ran past its limits".to_owned(),
            Code::Pipeline => "doesn't compose a pipeline".to_owned(),
            Code::Runtime => match stage {
                Some(stage) => format!("failed in its stage {stage}"),
                None => "failed while building its pipeline".to_owned(),
            },
        };
        format!("The extractor script {path} {what}: fix it where the first diagnostic says")
    }
}

/// The extraction's failure for the script error `error`, in the script at `path`, while running `stage` if it was in
/// one. `code` is the kind it is, unless it's a parse error or a limit, which say so themselves.
pub fn failure(error: &starlark::Error, path: &str, stage: Option<&str>, code: Code) -> anyhow::Error {
    let code = kind_of(error, code);
    let mut diagnostic = Diagnostic::new(error.without_diagnostic().to_string());
    if let Some(span) = location(error, path) {
        let at = span.resolve_span().begin;
        diagnostic = diagnostic.at(path, Some(at.line as u64 + 1)).column(at.column as u64 + 1);
    } else {
        diagnostic = diagnostic.at(path, None);
    }
    diagnostic.code = Some(code.as_str().to_owned());
    fail(code.summary(path, stage), Some(diagnostic))
}

/// The extraction's failure for a problem the host finds itself, located at `span` in the script at `path` if it has
/// one.
pub fn located(message: impl Into<String>, path: &str, span: Option<&FileSpan>, code: Code) -> anyhow::Error {
    let mut diagnostic = Diagnostic::new(message);
    match span.filter(|span| span.filename() == path) {
        Some(span) => {
            let at = span.resolve_span().begin;
            diagnostic = diagnostic.at(path, Some(at.line as u64 + 1)).column(at.column as u64 + 1);
        }
        None => diagnostic = diagnostic.at(path, None),
    }
    diagnostic.code = Some(code.as_str().to_owned());
    fail(code.summary(path, None), Some(diagnostic))
}

/// `code`, unless `error` says it's a syntax error or a limit.
fn kind_of(error: &starlark::Error, code: Code) -> Code {
    match error.kind() {
        ErrorKind::Parser(_) => Code::Syntax,
        ErrorKind::StackOverflow(_) => Code::Limit,
        _ if is_limit(error) => Code::Limit,
        _ => code,
    }
}

/// Whether `error` is the evaluator's execution budget or heap limit running out, which it reports as other errors.
fn is_limit(error: &starlark::Error) -> bool {
    let message = error.without_diagnostic().to_string();
    message.contains("ticks has been exceeded") || message.contains("Heap memory limit")
}

/// Where in the script at `path` `error` happened: its own span when that's in the script, else the innermost call in
/// the script that led to it (an error in a bundled module's function is the script's call to it).
fn location<'e>(error: &'e starlark::Error, path: &str) -> Option<&'e FileSpan> {
    error.span().filter(|span| span.filename() == path).or_else(|| {
        error
            .call_stack()
            .frames
            .iter()
            .rev()
            .filter_map(|frame| frame.location.as_ref())
            .find(|span| span.filename() == path)
    })
}
