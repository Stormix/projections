//! Running an environment's prepare steps: the records of past runs, the
//! hashes of the key files that decide whether a step is due, and the runs
//! themselves.

use super::Environment;
use crate::runtime::Runner;
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

/// How much of a step's output its log keeps.
const LOG_LIMIT: u64 = 4 * 1024 * 1024;
/// Variables every prepare step receives (when set), besides those it names:
/// package managers keep their global stores and configuration under the home
/// and cache directories, and reach registries through proxies.
const PREPARE_VARIABLES: [&str; 16] = [
    "HOME",
    "USER",
    "LOGNAME",
    "TMPDIR",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "SSL_CERT_FILE",
];

/// Where a directory's prepare runs are recorded: `prepare.json` and, unless
/// they are kept elsewhere, `logs/`.
#[derive(Clone, Debug)]
pub struct Records {
    pub directory: PathBuf,
    logs: PathBuf,
}

impl Records {
    pub fn new(directory: PathBuf) -> Self {
        let logs = directory.join("logs");
        Self { directory, logs }
    }

    /// Records in `directory` whose logs are kept in `logs`: a fresh copy's
    /// records are temporary, but the logs its failures name must outlive it.
    pub fn with_logs(directory: PathBuf, logs: PathBuf) -> Self {
        Self { directory, logs }
    }

    fn file(&self) -> PathBuf {
        self.directory.join("prepare.json")
    }

    /// The recorded runs: `{"steps": {ID: {"key", "status", "at", "durationMs", "log", "error"?}}}`.
    pub fn load(&self) -> Value {
        fs::read(self.file())
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .filter(|value| value["steps"].is_object())
            .unwrap_or_else(|| json!({"steps": {}}))
    }

    fn record(&self, id: &str, record: Value) -> Result<()> {
        let mut records = self.load();
        records["steps"][id] = record;
        self.save(&records)
    }

    /// Marks the recorded runs of `later` steps as due again after `earlier`, which is about to run and may undo what
    /// they did: until each runs again, it isn't current, even when this preparation stops before reaching it.
    fn due_after(&self, later: &[&str], earlier: &str) -> Result<()> {
        let mut records = self.load();
        let mut marked = false;
        for id in later {
            let record = &mut records["steps"][*id];
            if record.is_object() && record["after"].is_null() {
                record["after"] = json!(earlier);
                marked = true;
            }
        }
        if marked { self.save(&records) } else { Ok(()) }
    }

    /// Forgets every recorded run, so each step is due again: what they prepared was removed.
    pub fn forget(&self) -> Result<()> {
        self.save(&json!({"steps": {}}))
    }

    /// Where the runner records the installs of a commit's Node packages it made in this checkout, with the lockfile
    /// each used ([`crate::runtime::lending`]). Running any step forgets them: it may change what they installed.
    pub fn installs(&self) -> PathBuf {
        self.directory.join("installed.json")
    }

    fn save(&self, records: &Value) -> Result<()> {
        crate::cache::private_directory(&self.directory)?;
        let staged = self.directory.join(".prepare.json.staging");
        fs::write(&staged, crate::json_text::pretty(records)?)?;
        fs::rename(&staged, self.file())?;
        Ok(())
    }

    /// The log a step's latest run wrote.
    pub fn log(&self, id: &str) -> PathBuf {
        self.logs.join(format!("{id}.log"))
    }
}

/// What to prepare and how.
#[derive(Clone, Debug, Default)]
pub struct Options {
    /// Run every selected step even when its key is unchanged.
    pub force: bool,
    /// Only these steps (every step when empty).
    pub steps: Vec<String>,
}

/// The files of a checkout at `root` as Git lists them, with their blob IDs:
/// tracked and untracked, not ignored. A symbolic link's is that of its target path, as a commit stores it, not of
/// what it points to, so a clean checkout's keys are its commit's.
pub fn blobs(runner: &Runner, root: &Path, files: &[&String]) -> Result<Vec<(String, String)>> {
    let (links, regular): (Vec<&String>, Vec<&String>) = files
        .iter()
        .copied()
        .partition(|file| fs::symlink_metadata(root.join(file)).is_ok_and(|metadata| metadata.is_symlink()));
    let mut ids: BTreeMap<String, String> = contents(runner, root, &regular)?.into_iter().collect();
    for link in links {
        let target = fs::read_link(root.join(link))?;
        let target = target.to_str().context("Non-UTF8 symlink")?;
        let output = runner.git(root, &["hash-object", "--stdin"], Some(target.as_bytes()), 1024)?;
        ids.insert(link.clone(), std::str::from_utf8(&output)?.trim().to_owned());
    }
    Ok(files.iter().map(|file| ((*file).clone(), ids[*file].clone())).collect())
}

/// The blob IDs of what some files of the checkout at `root` hold, following symbolic links: what a run that reads
/// them reads, such as borrowed lockfiles, where [`blobs`] identifies them as a commit stores them.
pub fn contents(runner: &Runner, root: &Path, files: &[&String]) -> Result<Vec<(String, String)>> {
    if files.is_empty() {
        return Ok(Vec::new());
    }
    let input = files.iter().map(|file| file.as_str()).collect::<Vec<_>>().join("\n") + "\n";
    let output = runner.git(root, &["hash-object", "--stdin-paths"], Some(input.as_bytes()), 1024 * 1024)?;
    let ids: Vec<&str> = std::str::from_utf8(&output)?.lines().collect();
    ensure!(ids.len() == files.len(), "Incomplete Git blob IDs");
    Ok(files.iter().zip(ids).map(|(file, id)| ((*file).clone(), id.to_owned())).collect())
}

/// The files Git lists in the checkout at `root`: regular files and symbolic links, wherever a link points, as a
/// commit lists them.
pub fn files(runner: &Runner, root: &Path) -> Result<Vec<String>> {
    let listed = runner.git(
        root,
        &["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
        None,
        64 * 1024 * 1024,
    )?;
    let mut files: Vec<String> = std::str::from_utf8(&listed)?
        .split('\0')
        .filter(|name| {
            !name.is_empty()
                && !name.ends_with('/')
                && fs::symlink_metadata(root.join(name)).is_ok_and(|metadata| metadata.is_file() || metadata.is_symlink())
        })
        .map(str::to_owned)
        .collect();
    files.sort();
    files.dedup();
    Ok(files)
}

/// Finds the Git blob IDs of some of a revision's files: `(path, blob)`.
pub type BlobIds<'a> = dyn Fn(&[&String]) -> Result<Vec<(String, String)>> + 'a;

/// Each step's key hash, given a revision's files and how to find the blob
/// IDs of some of them.
pub fn keys(environment: &Environment, files: &[String], blob_ids: &BlobIds<'_>) -> Result<BTreeMap<String, String>> {
    environment
        .prepare
        .iter()
        .map(|step| {
            let matched = step.matches(files)?;
            Ok((step.id.clone(), step.key_hash(&blob_ids(&matched)?)))
        })
        .collect()
}

/// Each step's key hash in the checkout at `root`, as its files are now.
pub fn checkout_keys(runner: &Runner, root: &Path, environment: &Environment) -> Result<BTreeMap<String, String>> {
    let files = files(runner, root)?;
    keys(environment, &files, &|matched| blobs(runner, root, matched))
}

/// Whether a step's `last` recorded run is current for its `key`: it succeeded with that key, and no earlier step has
/// run since, which may have undone it ([`Records::due_after`]).
pub fn current(last: &Value, key: &str) -> bool {
    last["status"] == "succeeded" && last["key"] == key && last["after"].is_null()
}

/// Each step's state, given its current key hashes: `current` (its last run
/// succeeded with the same key), `stale` (it ran with another key, or an
/// earlier step ran since or is due, which `after` names: what that step writes
/// may undo what this one did), `failed` or `never`, with its key and last run.
pub fn status(environment: &Environment, keys: &BTreeMap<String, String>, records: &Records) -> Result<Vec<Value>> {
    let recorded = records.load();
    let mut due: Option<&str> = None;
    Ok(environment
        .prepare
        .iter()
        .map(|step| {
            let last = &recorded["steps"][&step.id];
            let key = &keys[&step.id];
            let state = if last.is_null() {
                "never"
            } else if last["status"] != "succeeded" {
                "failed"
            } else if current(last, key) {
                "current"
            } else {
                "stale"
            };
            let mut value = json!({"id": step.id, "run": step.run, "directory": step.directory,
                "key": key, "state": state});
            if last["key"] == key.as_str() && last["after"].is_string() {
                value["after"] = last["after"].clone();
            }
            if let (Some(earlier), "current") = (due, state) {
                value["state"] = json!("stale");
                value["after"] = json!(earlier);
            }
            if !last.is_null() {
                value["last"] = last.clone();
            }
            if state != "current" {
                due = due.or(Some(step.id.as_str()));
            }
            value
        })
        .collect())
}

/// Runs the environment's prepare steps in the checkout at `root`, each only
/// when its key changed since its last successful run there, an earlier step
/// ran (what it wrote may undo what this one did, as a fresh install undoes a
/// later step's additions), or with `options.force`, recording each run in
/// `records`. `progress` receives
/// `{"step", "event": "start"|"skip"|"succeeded"|"failed", ...}`. Returns each
/// step's outcome: `{"id", "key", "status": "current"|"succeeded", "durationMs"?, "log"?}`.
/// A failed step stops the rest and fails, naming the step and its log.
#[allow(clippy::too_many_arguments)]
pub fn prepare(
    runner: &Runner,
    root: &Path,
    environment: &Environment,
    keys: &BTreeMap<String, String>,
    records: &Records,
    options: &Options,
    progress: &(dyn Fn(Value) + Sync),
) -> Result<Vec<Value>> {
    if !runner.trust {
        bail!(PrepareTrustRequired(environment.path.clone()));
    }
    for id in &options.steps {
        ensure!(
            environment.prepare.iter().any(|step| &step.id == id),
            "{} declares no prepare step {id}",
            environment.path
        );
    }
    let recorded = records.load();
    let mut outcomes = Vec::new();
    let mut ran: Option<&str> = None;
    for step in &environment.prepare {
        if !options.steps.is_empty() && !options.steps.contains(&step.id) {
            continue;
        }
        runner.check_cancelled()?;
        let key = &keys[&step.id];
        let last = &recorded["steps"][&step.id];
        if !options.force && ran.is_none() && current(last, key) {
            progress(json!({"step": step.id, "event": "skip", "reason": "its key files are unchanged"}));
            outcomes.push(json!({"id": step.id, "key": key, "status": "current"}));
            continue;
        }
        // Due only because an earlier step ran, now or in a preparation that stopped before this step: the start says so.
        let after = (last["status"] == "succeeded" && last["key"] == key.as_str())
            .then(|| ran.or(last["after"].as_str()))
            .flatten();
        ran = ran.or(Some(step.id.as_str()));
        let later: Vec<&str> = environment
            .prepare
            .iter()
            .skip_while(|other| other.id != step.id)
            .skip(1)
            .map(|other| other.id.as_str())
            .collect();
        records.due_after(&later, &step.id)?;
        crate::runtime::lending::forget_installs(records)?;
        let cwd = root.join(&step.directory);
        ensure!(
            cwd.is_dir(),
            "Prepare step {} names directory {}, which doesn't exist",
            step.id,
            step.directory
        );
        let mut names: Vec<String> = PREPARE_VARIABLES.iter().map(|name| (*name).to_owned()).collect();
        names.extend(step.environment.iter().cloned());
        let mut variables = runner.environment(&names)?;
        crate::network::declared::add_offline_variables(runner, &mut variables);
        let log = records.log(&step.id);
        crate::cache::private_directory(&records.directory)?;
        crate::cache::private_directory(log.parent().context("log directory")?)?;
        let mut start = json!({"step": step.id, "event": "start", "run": step.run, "log": log});
        if let Some(earlier) = after {
            start["after"] = json!(earlier);
        }
        progress(start);
        let started = Instant::now();
        let at = crate::runtime::utc_now();
        let outcome = runner.run_logged(
            &step.run,
            &cwd,
            root,
            &variables,
            Duration::from_millis(step.timeout_ms),
            &log,
            LOG_LIMIT,
        );
        let duration = started.elapsed().as_millis() as u64;
        let failure = match &outcome {
            Ok(status) if status.success() => None,
            Ok(status) => Some(format!("exited with {status}")),
            Err(error) => Some(format!("{error:#}")),
        };
        let mut record = json!({"key": key, "at": at, "durationMs": duration, "log": log,
            "status": if failure.is_none() { "succeeded" } else { "failed" }});
        if let Some(failure) = &failure {
            record["error"] = json!(failure);
        }
        records.record(&step.id, record)?;
        if let Some(failure) = failure {
            #[expect(
                clippy::disallowed_methods,
                reason = "the log only adds to a failure already reported; an unreadable log adds nothing"
            )]
            let mut said = fs::read(&log)
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
                .unwrap_or_default();
            if said.trim().is_empty() {
                // It never started (its program isn't on PATH, say), so it wrote nothing: the log says why instead.
                said = format!("{failure}\n");
                let _ = fs::write(&log, &said);
            }
            let failure = StepFailure {
                id: step.id.clone(),
                run: step.run.join(" "),
                failure,
                said: error_first(&said),
                log: log.clone(),
            };
            progress(json!({"step": step.id, "event": "failed", "error": failure.failure, "said": failure.said, "log": log}));
            return Err(failure.into());
        }
        progress(json!({"step": step.id, "event": "succeeded", "durationMs": duration}));
        outcomes.push(json!({"id": step.id, "key": key, "status": "succeeded",
            "durationMs": duration, "log": log}));
    }
    Ok(outcomes)
}

/// A prepare step that failed: which, how, what it said first about why, and its log.
#[derive(Debug)]
pub struct StepFailure {
    pub id: String,
    /// Its command, as one line.
    pub run: String,
    /// How it failed: `exited with exit status: 1`, a timeout, or why it couldn't start.
    pub failure: String,
    /// Its output's first error line and the lines after it ([`error_first`]).
    pub said: Vec<String>,
    pub log: PathBuf,
}

impl std::fmt::Display for StepFailure {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "Prepare step {} ({}) failed: {}. Its log is {}",
            self.id,
            self.run,
            self.failure,
            self.log.display()
        )?;
        if !self.said.is_empty() {
            write!(formatter, ":\n{}", self.said.join("\n"))?;
        }
        Ok(())
    }
}

impl std::error::Error for StepFailure {}

/// Lines of a failed step's output shown after its first error line, at most.
const CONTEXT_LINES: usize = 3;

/// What a failed step said about why, error first: its first error line (`npm error …`, Yarn's
/// `➤ YN0028: …`, `error …`, pnpm's `ERR_PNPM_…`, `fatal: …`) and the lines after it, skipping blank ones and npm's
/// empty `npm error` lines; or, when no line reads as an error, its last lines. Installs print progress first and the
/// cause later, then advice and a pointer to another log, so the first error is the one to show.
pub fn error_first(output: &str) -> Vec<String> {
    static ERROR: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        regex::Regex::new(
            r"(?i)^(?:npm (?:error|err!)\s|error\b|err_pnpm_|fatal:|uncaught\b)|^➤ YN0*[1-9][0-9]*:|\berror(?:\s+[A-Z]+[0-9]+)?\s?:",
        )
        .expect("a valid pattern")
    });
    static NOISE: std::sync::LazyLock<regex::Regex> = std::sync::LazyLock::new(|| {
        // npm's bare `npm error` lines, its error code (the message follows) and its pointer to its own debug log.
        regex::Regex::new(r"^npm (?:error|ERR!)(?:$|\s+code\s+\S+$|\s+A complete log of this run can be found in)")
            .expect("a valid pattern")
    });
    let mut lines: Vec<&str> = output
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !NOISE.is_match(line))
        .collect();
    lines.dedup();
    match lines.iter().position(|line| ERROR.is_match(line)) {
        Some(at) => lines[at..].iter().take(CONTEXT_LINES + 1).map(|line| (*line).to_owned()).collect(),
        None => lines[lines.len().saturating_sub(CONTEXT_LINES + 1)..]
            .iter()
            .map(|line| (*line).to_owned())
            .collect(),
    }
}

/// Preparing runs repository code, which needs explicit trust.
#[derive(Debug)]
pub struct PrepareTrustRequired(pub String);

impl std::fmt::Display for PrepareTrustRequired {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(
            formatter,
            "Preparing runs the prepare steps {} declares, which are repository code; review them and pass --trust",
            self.0
        )
    }
}

impl std::error::Error for PrepareTrustRequired {}
