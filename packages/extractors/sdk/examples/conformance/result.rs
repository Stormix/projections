//! The result family (`.decisions/0070-extractor-result-file.md`): an extractor that prints around publishing its
//! extraction to the file the request names, run as a process of its own through [`serve`].

use anyhow::{Context as _, Result, ensure};
use projections_extractor_sdk::{Context, fail, serve};
use serde_json::{Value, json};
use std::io::Write;
use std::process::{Command, ExitCode, Stdio};

/// A result case, run as an extractor runs, through [`serve`]: its exit status and what it wrote to stdout. The runner
/// reads its result. `variable` hands the case to the extractor.
pub(crate) fn answer(case: &Value, variable: &str) -> Result<Value> {
    let mut child = Command::new(std::env::current_exe()?)
        .arg("--result")
        .env(variable, case.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()?;
    child
        .stdin
        .take()
        .context("no stdin")?
        .write_all(case["stdin"].to_string().as_bytes())?;
    let output = child.wait_with_output()?;
    Ok(json!({"exit": output.status.code(), "stdout": String::from_utf8_lossy(&output.stdout)}))
}

/// The case `variable` holds, run as this process: once [`serve`] has published, it prints again.
pub(crate) fn extractor(variable: &str) -> ExitCode {
    let case: Value = serde_json::from_str(&std::env::var(variable).unwrap_or_default()).unwrap_or_default();
    let code = serve(Context::read("conformance"), |_| publishing(&case));
    if let Some(after) = case["print"]["after"].as_str() {
        println!("{after}");
    }
    code
}

/// The case's extractor: it prints, runs its child, whose stdout is the extractor's, then fails as it says or returns
/// its extraction for [`serve`] to publish.
fn publishing(case: &Value) -> Result<Value> {
    if let Some(before) = case["print"]["before"].as_str() {
        println!("{before}");
    }
    if let Some(command) = case["child"]["command"].as_array() {
        let argv: Vec<&str> = command.iter().filter_map(Value::as_str).collect();
        let (program, arguments) = argv.split_first().context("a child has a program")?;
        ensure!(Command::new(program).args(arguments).status()?.success(), "the child failed");
    }
    if let Some(summary) = case["fail"].as_str() {
        return Err(fail(summary, None));
    }
    Ok(json!({"protocolVersion": 0, "schema": "graph/v0", "entities": case["entities"], "relationships": []}))
}
