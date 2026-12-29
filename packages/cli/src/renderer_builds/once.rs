//! Building a renderer once, for a command that draws without the service (`image`, `--html`, `check`): its package's
//! `build.command` runs when its output isn't current, and the command waits for it. It keeps the per-user records the
//! service's builds keep (`record.rs`): a run claims the package's record before it writes, and only a run that
//! succeeds publishes what it built from, so a failed or interrupted build's output is never current, here or there.

use std::{
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    time::{Instant, SystemTime},
};

use serde_json::Value;

use super::{
    constants::{COMMAND_TIMEOUT, MAX_SCANNED_ENTRIES, ONCE_OUTPUT_BYTES, ONCE_REPORTED_LINES, RECORDS_DIRECTORY},
    next_id, plan_sources,
    process::program,
    record::{self, Record},
    renderer_plan,
    run::command_environment,
    sources::{Plan, Scan, bundle_scan, scan},
    writer_name,
};
use crate::supervision::Group;

/// The per-user directory of the builds' records, if there's a per-user cache.
fn records() -> Option<PathBuf> {
    crate::cache::base().ok().map(|base| base.join(RECORDS_DIRECTORY))
}

fn sources(root: &Path, definition: &Value, plan: &Plan) -> Scan {
    scan(
        root,
        &plan_sources(definition, plan),
        std::slice::from_ref(&plan.output),
        MAX_SCANNED_ENTRIES,
    )
}

/// The digest of a complete scan of the output's contents, if it has its `index.html`.
fn output_digest(root: &Path, plan: &Plan) -> Option<String> {
    modified(&root.join(&plan.output))?;
    Some(bundle_scan(root, std::slice::from_ref(&plan.output), MAX_SCANNED_ENTRIES))
        .filter(Scan::complete)
        .map(|scan| scan.digest)
}

/// Whether a renderer's output was built from its sources as they are: its last successful build's record says so and
/// the output is still the one it left, or, with no record, the output is there and no source is newer. A build that
/// started and didn't succeed leaves its output never current, and a scan that couldn't see every source never says so.
pub fn current(root: &Path, definition: &Value, plan: &Plan) -> bool {
    current_in(records().as_deref(), root, definition, plan)
}

fn current_in(records: Option<&Path>, root: &Path, definition: &Value, plan: &Plan) -> bool {
    let now = sources(root, definition, plan);
    if !now.complete() {
        return false;
    }
    match records.and_then(|records| record::read(records, &root.join(&plan.package))) {
        Some(Record::Built { sources, bundle }) => {
            sources == now.digest && output_digest(root, plan).is_some_and(|output| output == bundle)
        }
        Some(Record::Unfinished) => false,
        None => modified(&root.join(&plan.output)).is_some_and(|built| now.newest <= Some(built)),
    }
}

/// Builds a definition's custom renderer in the working tree at `root` with its package's `build.command`, unless its
/// output is current. Only a package that declares `build` builds; anything else is left as it is. It runs the team's
/// code, so the caller must have trust. An error says why it didn't build, with the start of the command's output.
pub fn build_once(root: &Path, definition: &Value) -> Result<(), String> {
    build_once_in(records().as_deref(), root, definition)
}

pub(super) fn build_once_in(records: Option<&Path>, root: &Path, definition: &Value) -> Result<(), String> {
    let Some(plan) = renderer_plan(root, definition).filter(|plan| plan.command.is_some()) else {
        return Ok(());
    };
    if current_in(records, root, definition, &plan) {
        return Ok(());
    }
    let inputs = sources(root, definition, &plan);
    let package = root.join(&plan.package);
    // The run is one of the package's writers until it ends, and claims its record before it writes: the record stays
    // unfinished unless it succeeds.
    let name = writer_name(next_id());
    let claimed = records
        .map(|records| -> std::io::Result<_> {
            let writer = record::writer(records, &package, &name)?;
            Ok((writer, record::claim(records, &package, &name)?))
        })
        .transpose()
        .map_err(|error| format!("Couldn't record that the renderer is building: {error}"))?;
    run(root, definition, &plan)?;
    if modified(&root.join(&plan.output)).is_none() {
        return Err(format!(
            "`{}` succeeded but wrote no {}/index.html: build.output names the directory it writes",
            plan.display("build"),
            plan.output
        ));
    }
    if let (Some(records), Some((writer, claim))) = (records, claimed)
        && inputs.complete()
        && let Some(output) = output_digest(root, &plan)
    {
        drop(writer);
        // A record that can't be saved stays unfinished: the next build runs again.
        let _ = record::publish(records, &package, &claim, &inputs.digest, &output);
    }
    Ok(())
}

fn run(root: &Path, definition: &Value, plan: &Plan) -> Result<(), String> {
    let argv = plan.command.as_deref().unwrap_or_default();
    let shown = plan.display("build");
    let directory = root.join(&plan.package);
    let environment = command_environment(definition);
    let path = environment
        .iter()
        .find(|(name, _)| name.eq_ignore_ascii_case("PATH"))
        .map(|(_, path)| std::ffi::OsString::from(path));
    let found = program(&argv[0], path.as_deref()).map_err(|error| format!("`{shown}` didn't start: {error}"))?;
    let batch = crate::runtime::batch_environment(&found, &environment, &[]);
    let mut command = Command::new(&found);
    command
        .args(&argv[1..])
        .current_dir(&directory)
        .env_clear()
        .envs(environment)
        .envs(batch)
        .envs(
            crate::network::declared::offline_in(root)
                .then(crate::network::declared::offline_variables)
                .into_iter()
                .flatten(),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut group = Group::new().map_err(|error| format!("`{shown}` didn't start: {error:#}"))?;
    group.prepare(&mut command);
    let mut child = command.spawn().map_err(|error| format!("`{shown}` didn't start: {error}"))?;
    group
        .adopt(&mut child)
        .map_err(|error| format!("`{shown}` didn't start: {error:#}"))?;
    let readers = [
        child.stdout.take().map(|out| Box::new(out) as Box<dyn Read + Send>),
        child.stderr.take().map(|err| Box::new(err) as Box<dyn Read + Send>),
    ];
    let threads: Vec<_> = readers
        .into_iter()
        .flatten()
        .map(|reader| std::thread::spawn(move || keep_start(reader)))
        .collect();
    let start = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(Some(status)),
            Ok(None) if start.elapsed() > COMMAND_TIMEOUT => break Ok(None),
            Ok(None) => std::thread::sleep(std::time::Duration::from_millis(50)),
            Err(error) => break Err(format!("`{shown}` failed: {error}")),
        }
    };
    // Whatever it left running would hold its output open and keep writing: the whole group is stopped before its
    // output is drained, whichever way it ended.
    let _ = group.stop(&mut child);
    let _ = group.drain();
    let _ = child.wait();
    let status = status?;
    let output: String = threads
        .into_iter()
        .filter_map(|thread| thread.join().ok())
        .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        .collect::<Vec<_>>()
        .join("\n");
    match status {
        Some(status) if status.success() => Ok(()),
        Some(status) => Err(format!(
            "`{shown}` exited with {}{}",
            status.code().map_or("a signal".to_owned(), |code| code.to_string()),
            excerpt(&output)
        )),
        None => Err(format!(
            "`{shown}` was stopped after {} seconds{}",
            COMMAND_TIMEOUT.as_secs(),
            excerpt(&output)
        )),
    }
}

fn modified(output: &Path) -> Option<SystemTime> {
    std::fs::metadata(output.join("index.html"))
        .and_then(|metadata| metadata.modified())
        .ok()
}

/// The start of what a pipe carries, read to its end so the command never waits on it.
fn keep_start(mut reader: Box<dyn Read + Send>) -> Vec<u8> {
    let mut kept = Vec::new();
    let mut buffer = [0; 8192];
    while let Ok(count) = reader.read(&mut buffer) {
        if count == 0 {
            break;
        }
        let room = ONCE_OUTPUT_BYTES.saturating_sub(kept.len()).min(count);
        kept.extend_from_slice(&buffer[..room]);
    }
    kept
}

/// The first lines of a command's output that say something, after a colon; empty when it said nothing.
fn excerpt(output: &str) -> String {
    let lines: Vec<&str> = output
        .lines()
        .map(str::trim_end)
        .filter(|line| !line.trim().is_empty())
        .take(ONCE_REPORTED_LINES)
        .collect();
    if lines.is_empty() {
        String::new()
    } else {
        format!(":\n{}", lines.join("\n"))
    }
}
