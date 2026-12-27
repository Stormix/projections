//! The Rust SDK's conformance driver (docs/contracts/extractors.md#conformance): reads one case, `{"family", "case"}`,
//! on stdin and writes `{"value"}` or `{"error"}` on stdout. A protocol case runs as an extractor does, through
//! [`serve`] in a process of its own with the request on stdin, so its extraction, failure report and exit are the entry
//! point's.

use anyhow::{Context as _, Result, bail, ensure};
use projections_extractor_sdk::pipeline::{self, Plain};

/// A composition case's state: the names of the stages that ran.
type Stage = pipeline::Stage<Plain<Vec<String>>>;
/// How many characters of what a failed tool wrote a failures case's `quote` keeps.
const QUOTED_CHARS: usize = 60;
type Pipeline = pipeline::Pipeline<Plain<Vec<String>>>;
use projections_extractor_sdk::{Context, Diagnostic, Summaries, contract, fail, schema, serve, serve_with, testing};
use serde_json::{Map, Value, json};
use std::cell::RefCell;
use std::io::{Read, Write};
use std::process::{Command, ExitCode, Stdio};
use std::rc::Rc;

#[path = "conformance/native.rs"]
mod native;
use native::native;

const CASE: &str = "PROJECTIONS_CONFORMANCE_CASE";

#[path = "conformance/result.rs"]
mod result;

fn main() -> ExitCode {
    if std::env::args().any(|argument| argument == "--failure") {
        let case: Value = serde_json::from_str(&std::env::var(CASE).unwrap_or_default()).unwrap_or_default();
        let summaries = match case["summaries"].as_str() {
            Some("messages") => Summaries::Messages,
            _ => Summaries::Sdk,
        };
        return serve_with(summaries, Context::read("conformance"), |cx| failing(cx, &case));
    }
    if std::env::args().any(|argument| argument == "--result") {
        return result::extractor(CASE);
    }
    if std::env::args().any(|argument| argument == "--extract") {
        let case: Value = serde_json::from_str(&std::env::var(CASE).unwrap_or_default()).unwrap_or_default();
        return serve(Context::read("conformance"), |cx| extract(cx, &case));
    }
    let mut input = String::new();
    let answer = match std::io::stdin()
        .read_to_string(&mut input)
        .map_err(anyhow::Error::from)
        .and_then(|_| answer(&input))
    {
        Ok(value) => json!({"value": value}),
        Err(error) => json!({"error": format!("{error:#}")}),
    };
    let _ = std::io::stdout().write_all(answer.to_string().as_bytes());
    ExitCode::SUCCESS
}

fn answer(input: &str) -> Result<Value> {
    let given: Value = serde_json::from_str(input)?;
    let case = &given["case"];
    match given["family"].as_str().unwrap_or_default() {
        "protocol" | "scope-globs" => protocol(case),
        "round-trip" => round_trip(case),
        "failures" => failures(case),
        "result" => result::answer(case, CASE),
        "composition" => composition(case),
        "preservation" => preservation(case),
        "contract" => contract_value(case["name"].as_str().unwrap_or_default()),
        "tokens" => tokens(case),
        family => bail!("this driver has no family {family}"),
    }
}

/// A protocol case, run as an extractor runs: its stdout's value, its failure report, or its error.
fn protocol(case: &Value) -> Result<Value> {
    let input = match case.get("stdinText").and_then(Value::as_str) {
        Some(text) => text.to_owned(),
        None => case["stdin"].to_string(),
    };
    let mut child = Command::new(std::env::current_exe()?)
        .arg("--extract")
        .env(CASE, case.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child.stdin.take().context("no stdin")?.write_all(input.as_bytes())?;
    let output = child.wait_with_output()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    // A failure report comes with exit status 1; anything else that writes exits with 0.
    let expected = if case.get("fail").is_some() { 1 } else { 0 };
    if output.status.code() == Some(expected) && !stdout.is_empty() {
        return Ok(serde_json::from_str(&stdout)?);
    }
    let stderr = String::from_utf8_lossy(&output.stderr);
    // An error the SDK met is a failure report with status 1, its summary only the SDK's words: its message is the
    // first line of stderr, the run's log.
    if output.status.code() == Some(1)
        && serde_json::from_str::<Value>(&stdout).is_ok_and(|report| report["failure"]["summary"].is_string())
    {
        bail!("{}", stderr.lines().next().unwrap_or_default());
    }
    // Otherwise an error is its message only from an extractor that failed and wrote nothing: one that also wrote, or
    // exited 0, broke the protocol, and the case says so.
    if output.status.success() || !stdout.is_empty() {
        bail!("the extractor exited with {}, stdout {stdout:?}: {stderr}", output.status);
    }
    bail!("{}", stderr.lines().next().unwrap_or("the extractor failed without a message"))
}

/// What the extractor does with a protocol case: answer its accessors, its checks, or report its warnings and fail or
/// write its extraction.
fn extract(cx: &Context, case: &Value) -> Result<Value> {
    if let Some(accessors) = case["accessors"].as_array() {
        let mut values = Map::new();
        for name in accessors.iter().filter_map(Value::as_str) {
            values.insert(name.to_owned(), accessor(cx, name)?);
        }
        return Ok(Value::Object(values));
    }
    let mut checked = vec![];
    for check in case["checks"].as_array().map(Vec::as_slice).unwrap_or_default() {
        let argument = check[1].as_str().unwrap_or_default();
        checked.push(Value::Bool(match check[0].as_str().unwrap_or_default() {
            "subjectExists" => cx.subject_exists(argument)?,
            "subjectMatches" => cx.subject_matches(argument, cx.files()?)?,
            other => bail!("no check {other}"),
        }));
    }
    for warning in case["warnings"].as_array().map(Vec::as_slice).unwrap_or_default() {
        cx.warn(diagnostic(warning)?);
    }
    if let Some(failure) = case["fail"].as_array() {
        let summary = failure[0].as_str().unwrap_or_default();
        return Err(fail(summary, failure.get(1).map(diagnostic).transpose()?));
    }
    match case.get("result") {
        Some(result) => extraction(cx, result),
        None => Ok(Value::Array(checked)),
    }
}

/// A case's warning or first error: a message, or a diagnostic's fields, as the SDK reads one.
fn diagnostic(given: &Value) -> Result<Diagnostic> {
    match given.as_str() {
        Some(message) => Ok(Diagnostic::new(message)),
        None => Diagnostic::from_json(given).context("not a diagnostic: it has no message"),
    }
}

/// An accessor by its TypeScript name.
fn accessor(cx: &Context, name: &str) -> Result<Value> {
    let path = |path: &std::path::Path| Value::from(path.to_string_lossy().into_owned());
    Ok(match name {
        "project" => Value::from(cx.project()),
        "repositoryRoot" => cx.repository_root().map(path).context(no_root())?,
        "root" => cx.directory().map(path).context(no_root())?,
        "checkout" => cx.checkout().map(|checkout| path(&checkout)).unwrap_or(Value::Null),
        "cacheDirectory" => cx.cache_directory().map(|directory| path(&directory)).unwrap_or(Value::Null),
        // The Rust SDK has no accessor for the projection's ID, which isn't a shared concept: the request holds it.
        "id" => cx.request()["projection"]["id"].clone(),
        "definition" => cx.definition().clone(),
        "inputs" => cx.definition().get("inputs").cloned().unwrap_or_else(|| json!({})),
        "trusted" => Value::from(cx.trusted()),
        other => bail!("no accessor {other}"),
    })
}

fn no_root() -> &'static str {
    "This request has no repository.root, so the extractor can't read the examined revision"
}

/// The extraction a case's result describes, built as a Rust extractor builds one and normalized as the SDK
/// normalizes an extraction it holds.
fn extraction(cx: &Context, result: &Value) -> Result<Value> {
    let mut fields = native(cx, result.clone())?.as_object().cloned().unwrap_or_default();
    let schema = fields.remove("schema").and_then(|schema| schema.as_str().map(str::to_owned));
    let items = |fields: &mut Map<String, Value>, name: &str| -> Vec<Value> {
        match fields.remove(name) {
            Some(Value::Object(keyed)) => keyed
                .into_iter()
                .map(|(id, mut item)| {
                    item["id"] = Value::from(id);
                    item
                })
                .collect(),
            Some(Value::Array(listed)) => listed,
            _ => vec![],
        }
    };
    let entities = items(&mut fields, "entities");
    let relationships = items(&mut fields, "relationships");
    let mut value =
        projections_extractor_sdk::extraction(schema.as_deref().unwrap_or(contract::DEFAULT_SCHEMA), entities, relationships, None);
    // A field the case leaves unset (null) is one a Rust extractor doesn't write.
    for (name, field) in fields.into_iter().filter(|(_, field)| !field.is_null()) {
        value[name] = field;
    }
    Ok(value)
}

/// A request or an extraction, decoded into the SDK's `schema` types and encoded again.
fn round_trip(case: &Value) -> Result<Value> {
    Ok(match case["message"].as_str() {
        Some("request") => serde_json::to_value(serde_json::from_value::<schema::Request>(case["value"].clone())?)?,
        _ => serde_json::to_value(serde_json::from_value::<schema::Extraction>(case["value"].clone())?)?,
    })
}

/// A failures case, run as an extractor runs, through [`serve`]: its failure report and exit status.
fn failures(case: &Value) -> Result<Value> {
    ensure!(
        !case["wrap"]
            .as_array()
            .into_iter()
            .flatten()
            .any(|wrap| wrap.get("aggregate").is_some()),
        "Rust has no error that holds several"
    );
    let mut child = Command::new(std::env::current_exe()?)
        .arg("--failure")
        .env(CASE, case.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()?;
    child
        .stdin
        .take()
        .context("no stdin")?
        .write_all(case["stdin"].to_string().as_bytes())?;
    let output = child.wait_with_output()?;
    let report: Value = serde_json::from_slice(&output.stdout).context("the extractor wrote no failure report")?;
    Ok(json!({"exit": output.status.code(), "report": report, "stderr": String::from_utf8_lossy(&output.stderr)}))
}

/// A failures case's extractor: it warns, then fails as it says, or with its error, each message the context of the next.
fn failing(cx: &Context, case: &Value) -> Result<Value> {
    for warning in case["warnings"].as_array().into_iter().flatten() {
        cx.warn(diagnostic(warning)?);
    }
    if let Some(given) = case["fail"].as_array() {
        let first = given.get(1).map(diagnostic).transpose()?;
        return Err(fail(given[0].as_str().unwrap_or_default(), first));
    }
    if case["tools"].is_array() {
        return Err(wrapped(cx, case)?);
    }
    let messages: Vec<&str> = case["raise"].as_array().into_iter().flatten().filter_map(Value::as_str).collect();
    let (innermost, outer) = messages.split_last().context("a failures case raises at least one message")?;
    Err(outer
        .iter()
        .rev()
        .fold(anyhow::anyhow!("{innermost}"), |error, message| error.context(message.to_string())))
}

/// The error a failures case's tool ends with, run as an extractor runs one ([`Context::tool`]): with only the
/// environment it's given and no trust check, given its `purpose` when it has one.
fn tool_error(cx: &Context, tool: &Value) -> Result<anyhow::Error> {
    let argv: Vec<String> = match tool.get("command") {
        Some(command) => serde_json::from_value(command.clone())?,
        // Rust runs no command line itself, nor an argument list through a shell: `sh -c` runs one.
        None => vec![
            "sh".into(),
            "-c".into(),
            tool["shell"].as_str().context("a tool has a command or a shell")?.into(),
        ],
    };
    let (program, args) = argv.split_first().context("a tool has a program")?;
    let mut command = cx.tool(program).args(args.iter().cloned()).dir(".").env_clear().skip_trust_check();
    if let Some(purpose) = tool["purpose"].as_str() {
        command = command.purpose(purpose);
    }
    if let Some(bytes) = tool["maxStdout"].as_u64() {
        command = command.max_stdout(usize::try_from(bytes)?);
    }
    match command.run_reporting() {
        Ok(_) => bail!("the tool {tool} succeeded"),
        Err(error) => Ok(error),
    }
}

/// A failures case's tool's error, through each of its `wrap` in turn: a message that repeats or embeds it writes it
/// whole (`{:#}`), its chain included.
fn wrapped(cx: &Context, case: &Value) -> Result<anyhow::Error> {
    let tools = case["tools"].as_array().context("a case with tools")?;
    let mut error = tool_error(cx, tools.first().context("a case with a tool")?)?;
    for wrap in case["wrap"].as_array().into_iter().flatten() {
        error = if let Some(words) = wrap["cause"].as_str() {
            error.context(words.to_owned())
        } else if let Some(words) = wrap["dashed"].as_str() {
            let said = error.to_string();
            error.context(format!("{words} - {said}"))
        } else if wrap["same"].as_bool() == Some(true) {
            let said = error.to_string();
            error.context(said)
        } else if let Some(words) = wrap["repeat"].as_str() {
            let said = format!("{error:#}");
            error.context(format!("{words}: {said}"))
        } else if let Some(words) = wrap["embed"].as_str() {
            let said = format!("{error:#}");
            error.context(format!("{words} ({said})"))
        } else if let Some(words) = wrap["quote"].as_str() {
            let wrote = error
                .chain()
                .find_map(|cause| cause.downcast_ref::<projections_extractor_sdk::Failure>())
                .map(|failure| {
                    String::from_utf8_lossy(&failure.stderr)
                        .chars()
                        .take(QUOTED_CHARS)
                        .collect::<String>()
                })
                .context("a quoted tool failed")?;
            error.context(format!("{words}: {wrote}"))
        } else if let Some(name) = wrap["stage"].as_str() {
            let held = Rc::new(RefCell::new(Some(error)));
            let raising = Rc::clone(&held);
            let pipeline = Pipeline::from(vec![Stage::new(name, move |_: &mut Vec<String>| {
                Err(raising.borrow_mut().take().context("the stage ran twice")?)
            })]);
            match pipeline.run(&mut Vec::new()) {
                Ok(()) => bail!("the stage {name} didn't fail"),
                Err(failed) => failed,
            }
        } else {
            bail!("no wrap {wrap}");
        };
    }
    Ok(error)
}

/// A composition case: its stages composed as the case says, then checked, or run (each stage records its name, and
/// one named `fails` fails), with the names in order.
fn composition(case: &Value) -> Result<Value> {
    let stage = |name: &str| -> Stage {
        let named = name.to_owned();
        Stage::new(name, move |ran: &mut Vec<String>| {
            ensure!(named != "fails", "the stage `fails` ran");
            ran.push(named.clone());
            Ok(())
        })
    };
    let names = |value: &Value| -> Vec<String> { serde_json::from_value(value.clone()).unwrap_or_default() };
    let mut pipeline = Pipeline::from(names(&case["stages"]).iter().map(|name| stage(name)).collect::<Vec<_>>());
    for operation in case["operations"].as_array().into_iter().flatten() {
        let name = operation[1].as_str().unwrap_or_default();
        pipeline = match operation[0].as_str().unwrap_or_default() {
            "before" => pipeline.before(name, names(&operation[2]).iter().map(|name| stage(name))),
            "after" => pipeline.after(name, names(&operation[2]).iter().map(|name| stage(name))),
            "replace" => pipeline.replace(name, stage(operation[2].as_str().unwrap_or_default())),
            "without" => pipeline.without(name),
            other => bail!("no operation {other}"),
        };
    }
    if case["run"].as_bool().unwrap_or_default() {
        let mut ran = Vec::new();
        pipeline.run(&mut ran)?;
        return Ok(Value::from(ran));
    }
    pipeline.check()?;
    Ok(Value::from(pipeline.names()))
}

/// A preservation case: the harness over the built-in's extraction and the extension's (`again` the second time).
fn preservation(case: &Value) -> Result<Value> {
    let mut runs = 0;
    let composition = testing::compose(
        || Ok(case["builtIn"].clone()),
        || {
            runs += 1;
            Ok(match case.get("again") {
                Some(again) if runs > 1 => again.clone(),
                _ => case["extended"].clone(),
            })
        },
    )?;
    Ok(json!({"added": composition.added}))
}

/// A contract constant by its name in the contract: the value this SDK uses.
fn contract_value(name: &str) -> Result<Value> {
    Ok(match name {
        "protocolVersion" => Value::from(contract::PROTOCOL_VERSION),
        "defaultSchema" => Value::from(contract::DEFAULT_SCHEMA),
        "maxWarnings" => Value::from(contract::MAX_WARNINGS),
        "maxBasisParts" => Value::from(contract::MAX_BASIS_PARTS),
        "maxBasisPartBytes" => Value::from(contract::MAX_BASIS_PART_BYTES),
        "maxRequestBytes" => Value::from(contract::MAX_REQUEST_BYTES),
        "defaultStdout" => Value::from(contract::DEFAULT_STDOUT),
        "maxStdout" => Value::from(contract::MAX_STDOUT),
        "maxStderr" => Value::from(contract::MAX_STDERR),
        "maxErrorBytes" => Value::from(contract::MAX_ERROR_BYTES),
        other => bail!("this SDK has no constant {other}"),
    })
}

fn tokens(case: &Value) -> Result<Value> {
    let text = case["text"].as_str().unwrap_or_default();
    let version = case["estimator"].as_str().unwrap_or_default();
    let estimate = projections_extractor_sdk::estimate_tokens(text, version, case["family"].as_str())?;
    let expected = json!({
        "estimate": estimate.estimate,
        "low": estimate.low,
        "high": estimate.high,
        "estimator": estimate.estimator,
        "family": estimate.family,
    });
    Ok(json!({"expected": expected}))
}
