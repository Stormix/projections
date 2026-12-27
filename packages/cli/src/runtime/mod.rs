//! The runner: finds projection definitions at revisions, extracts them
//! where it is cheapest and still trustworthy, and compares the results.

mod apart;
mod batch;
mod batch_renderer;
mod borrowing;
mod build_outputs;
mod cache_key;
mod cache_scope;
mod capture;
mod compare;
mod components;
mod configuration;
mod constants;
mod container;
mod definitions;
mod diagnostics;
mod document;
mod entries;
mod environment;
mod evidence_files;
mod executables;
mod extract;
mod extractor_output;
mod failure_log;
mod fallback;
mod files_access;
mod freshness;
mod identity;
mod in_place;
mod install;
mod install_report;
pub(crate) mod lending;
pub mod limits;
mod listing;
mod not_installed;
mod output;
mod own_files;
mod partial;
mod placement;
mod portable;
pub(crate) mod process;
mod reasons;
mod remedies;
mod result_file;
mod revision;
pub mod scope;
mod shared;
pub mod sizes;
mod stale_outputs;
mod supplied;
mod temporary;
mod unbuilt;
mod unprepared;
mod verify;

pub use batch::{DefinitionChoice, FoundRules, batch_document};
pub use build_outputs::matching as build_output_files;
pub use capture::UnmaterializablePaths;
pub use compare::{Compared, DefinitionSource, Sides, changed, parse_range, short};
pub use definitions::{InvalidDefinition, invalid_summary};
pub use diagnostics::{
    StartFailure, TrustRequired, WorkingTreeChanged, code, detail, diagnostic, diagnostic_code, logged, logged_diagnostic, write_untrusted,
};
pub(crate) use extract::MAX_TIMEOUT_MS;
pub use extract::{definition_scope, determinism, effective_scope, timeout_ms, timeout_text};
pub(crate) use install::{LOCKFILES as JAVASCRIPT_LOCKFILES, reads_node_packages};
pub(crate) use install_report::unavailable_for;
pub use install_report::{InstallFailure, install_notices};
pub use partial::{CloneShape, Partial};
pub use process::{ProcessFailure, which, which_in};
pub use reasons::{Circumstance, error_line, located_line, process_reason, reported_failure, with_circumstances};
pub use revision::read_regular;
pub use shared::{cancelled, shortened, with_log_file};
pub use supplied::{Accepted, Edited, INVALID_INPUT_STATUS, InvalidInput};
#[cfg(test)]
pub(crate) use temporary::WINDOWS_USER_FOLDERS;
/// Removes a directory tree, read-only directories (Go's module cache) included.
pub(crate) use temporary::remove as remove_tree;
pub(crate) use temporary::stand_in_for_user_folders;
pub use verify::{
    InvalidRules, RulesSource, UnreadableRules, Verify, canonical_inputs, may_hold_rules, record, rules_paths, test as test_rules, verify,
};

use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};

use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};

use crate::{artifact, extractors};

use revision::Revision;

/// The project's definition directories, relative to the repository's root.
fn definition_directories() -> [String; 2] {
    crate::project::directories()
}
/// The environment file's name in a definition directory, which is not a definition.
pub const ENVIRONMENT_FILE: &str = "environment.json";
const MAX_FILES: usize = 50_000;
const MAX_RULES_BYTES: usize = 64 * 1024 * 1024;
const MAX_RENDERER_BYTES: usize = 64 * 1024 * 1024;
/// A renderer bundle is a self-contained page and its manifest.
const RENDERER_FILES: [&str; 2] = ["index.html", "renderer.json"];
const MAX_BYTES: usize = 256 * 1024 * 1024;

/// The variables that say where Git's own programs and templates are. A Git
/// that ships inside an application, such as the GitHub Copilot app's, finds
/// its helpers only through them: without `GIT_EXEC_PATH`, a partial clone's
/// lazy fetch fails with "'remote-https' is not a git command". They are
/// passed to Git, never to an extractor's own environment.
pub const GIT_INSTALLATION: [&str; 2] = ["GIT_EXEC_PATH", "GIT_TEMPLATE_DIR"];

/// The variables every process the runner starts receives from this process, as
/// they are: the program search path, and on Windows the Windows directory.
const BASE: [&str; 2] = ["PATH", "SystemRoot"];

/// Windows' machine-wide locations and settings, which every process the runner
/// starts on Windows receives from this process, as it receives `SystemRoot`:
/// each is the same for every user of the machine and says nothing about any of
/// them (decision 0032, `.decisions/0032-extractors-get-the-machine.md`).
/// Windows toolchains read them from the environment rather than from the
/// system, and fail without them:
///
/// - `SystemDrive` and `windir` locate Windows itself, as `SystemRoot` does.
/// - `ProgramFiles`, `ProgramFiles(x86)` and `ProgramW6432` locate installed
///   programs: NuGet on .NET reads its machine-wide configuration under
///   `%ProgramFiles(x86)%` (else `%ProgramFiles%`) and fails every restore
///   without them, the .NET host finds its default installation under
///   `%ProgramFiles%`, and the SDK finds reference assemblies there.
/// - `CommonProgramFiles`, `CommonProgramFiles(x86)` and `CommonProgramW6432`
///   locate shared components; with `ProgramW6432` and the processor variables
///   they are the set Windows adjusts for a 32-bit process, which MSBuild
///   compares between its nodes.
/// - `ProgramData` and `ALLUSERSPROFILE` locate data shared by every user:
///   NuGet's machine-wide data, which falls back from one to the other.
/// - `PROCESSOR_ARCHITECTURE` and `PROCESSOR_ARCHITEW6432` name the machine's
///   architecture: MSBuild's default `ProcessorArchitecture` and the .NET SDK's
///   installers read them.
/// - `PATHEXT` lists the extensions a command on `PATH` may have, so `npm`
///   finds `npm.cmd`; `ComSpec` locates `cmd.exe`, which Node and npm run
///   scripts and `.cmd` programs with.
/// - `NUMBER_OF_PROCESSORS` and `OS` (`Windows_NT`) describe the machine: build
///   scripts read them to choose how many jobs to run and to tell Windows apart.
pub const WINDOWS_MACHINE: [&str; 16] = [
    "SystemDrive",
    "windir",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "ProgramW6432",
    "CommonProgramFiles",
    "CommonProgramFiles(x86)",
    "CommonProgramW6432",
    "ProgramData",
    "ALLUSERSPROFILE",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_ARCHITEW6432",
    "PATHEXT",
    "ComSpec",
    "NUMBER_OF_PROCESSORS",
    "OS",
];

/// The variables every process the runner starts receives from this process:
/// [`BASE`], and on Windows [`WINDOWS_MACHINE`].
fn machine() -> impl Iterator<Item = &'static str> {
    BASE.into_iter().chain(WINDOWS_MACHINE.into_iter().filter(|_| cfg!(windows)))
}

/// Whether `name` can name an environment variable a definition grants: a
/// letter or underscore, then letters, digits and underscores, optionally
/// followed by a parenthesized suffix as in Windows' `ProgramFiles(x86)`.
pub fn environment_name(name: &str) -> bool {
    static NAME: std::sync::LazyLock<regex::Regex> =
        std::sync::LazyLock::new(|| regex::Regex::new(ENVIRONMENT_NAME).expect("environment name pattern"));
    NAME.is_match(name)
}

/// The pattern of a grantable environment variable's name ([`environment_name`]),
/// as the definition and environment schemas write it.
pub const ENVIRONMENT_NAME: &str = r"^[A-Za-z_][A-Za-z0-9_]*(\([A-Za-z0-9_]+\))?$";

/// Receives progress events, such as prepare steps starting and finishing.
pub type Listener = Arc<dyn Fn(&Value) + Send + Sync>;

#[derive(Clone)]
pub struct Runner {
    pub repo: PathBuf,
    pub trust: bool,
    pub cancel: Arc<AtomicBool>,
    pub outputs: Arc<Mutex<Vec<Value>>>,
    current: Arc<Mutex<Value>>,
    isolation: Option<(String, String)>,
    executable: Option<PathBuf>,
    variables: Option<Arc<BTreeMap<String, String>>>,
    /// Trial definitions held in an explore session: defined at every
    /// revision whose own definitions don't use the same ID, and never written.
    trials: Arc<Vec<Value>>,
    /// Whether a commit that is `HEAD` may be extracted in place when only
    /// untracked files differ (`--in-place`).
    in_place_allowed: bool,
    /// The persistent extraction cache, when enabled.
    cache: Option<Arc<crate::extraction_cache::ExtractionCache>>,
    /// The per-user cache base, when not the default (tests).
    cache_base: Option<PathBuf>,
    /// How many extractions the cache supplied.
    cache_hits: Arc<std::sync::atomic::AtomicUsize>,
    /// CI artifacts that may supply extractions of commits.
    artifacts: Arc<crate::ci_artifacts::Artifacts>,
    /// The workspace strategy chosen on the command line (`--workspace`).
    workspace: Option<crate::workspaces::Strategy>,
    /// Receives progress events (prepare steps) instead of stderr.
    listener: Option<Listener>,
    /// The environment's toolchain identity, computed once.
    toolchain: Arc<std::sync::OnceLock<String>>,
    /// Hand extractors no generation store snapshot, so every generated
    /// value is generated again (`--regenerate`).
    regenerate: bool,
    /// The commits whose own Node packages couldn't be installed since they were last taken
    /// ([`Runner::take_install_failures`]), shared by every runner detached from this one.
    install_failures: Arc<Mutex<Vec<InstallFailure>>>,
    /// What kind of clone the repository is, found once ([`Runner::clone_shape`]).
    clone_shape: Arc<std::sync::OnceLock<CloneShape>>,
    /// What network use the person allowed ([`crate::network`]).
    network: crate::network::Policy,
    /// Where the command reads definitions, said after a projection it found defined nowhere it looked: `pr` reads
    /// only a pull request's commits, never a working tree.
    pub undefined_note: Option<String>,
}

/// How a runner chooses where extractions come from, set by command-line flags
/// and (for the Inspector) by the editor that starts `serve --stdio`.
#[derive(Clone, Debug, Default)]
pub struct ExecutionPolicy {
    /// Use the persistent extraction cache (commands do, unless `--no-cache`).
    pub cache: bool,
    /// Directories holding downloaded CI artifacts (`--artifact DIR`).
    pub artifacts: Vec<PathBuf>,
    /// Whether to go online for what can't be computed here (`--remote`): download the repository's own CI artifacts
    /// with `gh`, and install a commit's own Node packages.
    pub remote: crate::network::Remote,
    /// It serves a host (`serve`, `view`, `mcp`), whose remote use is [`crate::network::Remote::Auto`] unless chosen.
    pub hosting: bool,
    /// The workflow files whose runs' artifacts are the repository's own CI
    /// output (`--ci-workflow`), ahead of the configuration's `ciWorkflows`.
    pub ci_workflows: Vec<String>,
    /// Extract a `HEAD` commit in place despite untracked files (`--in-place`).
    pub in_place: bool,
    /// The workspace strategy (`--workspace`), ahead of configuration.
    pub workspace: Option<crate::workspaces::Strategy>,
    /// Generate every generated value again (`--regenerate`).
    pub regenerate: bool,
    /// Keeps workspaces, downloads and logs under another per-user cache base, as [`Runner::with_cache_base`] does: for
    /// tests, which never use the user's own.
    pub cache_base: Option<PathBuf>,
}

/// A definition prepared to extract revisions with ([`Runner::prepare`]).
pub struct Prepared {
    program: Revision,
    pub definition: Value,
    /// The definition's digest: its canonical form and every declared source.
    pub digest: String,
    /// The comparator file of the definition's custom comparator, if any.
    pub rules: Option<Vec<u8>>,
}

/// A materialized revision ([`Runner::captured`]).
pub struct Captured(Revision);

#[derive(Debug)]
pub struct ProcessOutput {
    pub stdout: String,
    pub stderr: String,
    /// What it wrote to stdout as only log, beside a result it published in a file ([`result_file`]): its start and
    /// end. `None` when stdout was its document.
    pub printed: Option<String>,
}

impl ProcessOutput {
    /// What the record keeps as its stderr: stderr, then what it printed to stdout as only log, as the run's log has
    /// them. Its stdout, recorded as it is, is its document.
    pub fn recorded_stderr(&self) -> String {
        recorded_stderr(&self.stderr, self.printed.as_deref().unwrap_or_default())
    }
}

/// `stderr`, then `printed`, what a process wrote to stdout as only log, after `[stdout]` when there is any.
pub(crate) fn recorded_stderr(stderr: &str, printed: &str) -> String {
    if printed.trim().is_empty() {
        stderr.to_owned()
    } else {
        format!("{stderr}\n[stdout]\n{printed}")
    }
}

impl Runner {
    pub fn new(repo: PathBuf, trust: bool) -> Self {
        Self {
            repo,
            trust,
            cancel: Arc::new(AtomicBool::new(false)),
            outputs: Arc::new(Mutex::new(Vec::new())),
            current: Arc::new(Mutex::new(Value::Null)),
            isolation: None,
            executable: None,
            variables: None,
            trials: Arc::new(Vec::new()),
            in_place_allowed: false,
            cache: None,
            cache_base: None,
            cache_hits: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            artifacts: Arc::new(crate::ci_artifacts::Artifacts::default()),
            workspace: None,
            listener: None,
            toolchain: Arc::new(std::sync::OnceLock::new()),
            regenerate: false,
            install_failures: Arc::new(Mutex::new(Vec::new())),
            clone_shape: Arc::new(std::sync::OnceLock::new()),
            network: crate::network::Policy::default(),
            undefined_note: None,
        }
    }

    /// What network use the person allowed ([`crate::network`]).
    pub fn network(&self) -> crate::network::Policy {
        self.network
    }

    /// Allows the network use `policy` allows.
    pub fn with_network(mut self, policy: crate::network::Policy) -> Self {
        self.network = policy;
        self
    }

    /// The commits whose own Node packages couldn't be installed since this was last called, each once, so the
    /// command that ran them can say why once ([`install_notices`]) rather than per extraction.
    pub fn take_install_failures(&self) -> Vec<InstallFailure> {
        std::mem::take(&mut *self.install_failures.lock().unwrap_or_else(|error| error.into_inner()))
    }

    /// What to say about the commits CI hasn't projected (with `--remote` or `--artifact`) that were extracted here
    /// instead since this was last called: each once, such as ``CI hasn't projected `files` at `abc1234`: run 7 is
    /// in_progress, so it may not be produced yet. It was extracted here instead.``
    pub fn take_ci_notices(&self) -> Vec<String> {
        self.artifacts.take_notices()
    }

    /// Hands extractors no snapshot of the generation store (`--regenerate`):
    /// every generated value is generated again. Results are still recorded,
    /// but a stored value keeps its place.
    pub fn with_regenerate(mut self, regenerate: bool) -> Self {
        self.regenerate = regenerate;
        self
    }

    /// Uses the workspace strategy `strategy` for toolchain extractions of
    /// commits that aren't checked out, ahead of the configured or automatic one.
    pub fn with_workspace(mut self, strategy: Option<crate::workspaces::Strategy>) -> Self {
        self.workspace = strategy;
        self
    }

    /// Sends progress events (prepare steps) to `listener` instead of stderr.
    pub fn with_listener(mut self, listener: Listener) -> Self {
        self.listener = Some(listener);
        self
    }

    /// Applies an execution policy: the cache when enabled (a cache that
    /// can't be opened is reported and skipped), CI artifacts and `--in-place`.
    pub fn with_policy(self, policy: &ExecutionPolicy) -> Self {
        let network = self.configured_network(policy.remote, policy.hosting);
        let mut workflows = policy.ci_workflows.clone();
        if workflows.is_empty()
            && let Ok(root) = self.repository_root()
            && let Ok(config) = crate::workspaces::config()
        {
            workflows = match crate::workspaces::setting(&config, &root, "ciWorkflows") {
                Some(Value::String(workflow)) => vec![workflow],
                Some(Value::Array(workflows)) => workflows
                    .iter()
                    .filter_map(|workflow| workflow.as_str().map(str::to_owned))
                    .collect(),
                _ => Vec::new(),
            };
        }
        let mut runner = self
            .with_regenerate(policy.regenerate)
            .with_in_place(policy.in_place)
            .with_workspace(policy.workspace)
            .with_ci_artifacts(policy.artifacts.clone(), network.remote, workflows);
        runner.network.offline |= network.offline;
        if let Some(base) = &policy.cache_base {
            runner = runner.with_cache_base(base);
        }
        if policy.cache {
            runner = runner.with_cache_if_possible();
        }
        runner
    }

    /// Uses the persistent extraction cache, as [`Runner::with_cache`] does, or,
    /// when it can't be opened, says so and runs without it.
    pub fn with_cache_if_possible(self) -> Self {
        match self.clone().with_cache() {
            Ok(cached) => cached,
            Err(error) => {
                eprintln!("projections: note: extractions are not cached: {error:#}");
                self
            }
        }
    }

    /// Uses the persistent extraction cache ([`crate::extraction_cache`]) for
    /// this repository. Commands enable it; `--no-cache` doesn't.
    pub fn with_cache(mut self) -> Result<Self> {
        let directory = self.common_directory()?;
        self.cache = Some(Arc::new(crate::extraction_cache::ExtractionCache::open(&directory)?));
        Ok(self)
    }

    /// Uses the persistent extraction cache under another cache base, for tests.
    pub fn with_cache_in(mut self, base: &Path) -> Result<Self> {
        let directory = self.common_directory()?;
        self.cache_base = Some(base.to_path_buf());
        self.cache = Some(Arc::new(crate::extraction_cache::ExtractionCache::open_in(base, &directory)?));
        Ok(self)
    }

    /// Keeps workspaces and downloads under another cache base, for tests.
    pub fn with_cache_base(mut self, base: &Path) -> Self {
        self.cache_base = Some(base.to_path_buf());
        self
    }

    /// The per-user cache base this runner uses.
    pub fn cache_base(&self) -> Result<PathBuf> {
        match &self.cache_base {
            Some(base) => Ok(base.clone()),
            None => crate::cache::base(),
        }
    }

    /// This runner without the persistent cache or CI artifacts: every
    /// extraction runs, as a rerun that measures determinism must.
    pub fn uncached(&self) -> Runner {
        let mut runner = self.clone();
        runner.cache = None;
        runner.artifacts = Arc::new(crate::ci_artifacts::Artifacts::default());
        runner
    }

    /// The persistent extraction cache this runner uses, if any.
    pub fn extraction_cache(&self) -> Option<&crate::extraction_cache::ExtractionCache> {
        self.cache.as_deref()
    }

    /// How many extractions the persistent cache has supplied.
    pub fn cache_hits(&self) -> usize {
        self.cache_hits.load(Ordering::SeqCst)
    }

    /// Reuses verified extractions from CI artifacts in `directories` and, when
    /// `download`, from the repository's own CI runs (`gh`).
    pub fn with_artifacts(self, directories: Vec<PathBuf>, download: bool) -> Self {
        self.with_ci_artifacts(directories, download, Vec::new())
    }

    /// As [`Self::with_artifacts`], accepting only runs of the workflow files
    /// `workflows` names (paths or file names); empty accepts the workflows
    /// that use the Projections Action on the default branch.
    pub fn with_ci_artifacts(mut self, directories: Vec<PathBuf>, download: bool, workflows: Vec<String>) -> Self {
        self.artifacts = Arc::new(crate::ci_artifacts::Artifacts::new(directories, download, workflows));
        // Downloading them is what remote use turns on.
        self.network.remote |= download;
        self
    }

    /// Lets a commit that is the checkout's `HEAD` be extracted in place when
    /// its tracked files are unmodified, even with untracked files present
    /// (such as CI's build output): `--in-place`.
    pub fn with_in_place(mut self, allowed: bool) -> Self {
        self.in_place_allowed = allowed;
        self
    }

    /// Adds trial definitions (each validated) that every revision defines
    /// unless its own definitions use the same ID: explore's candidates.
    pub fn with_trials(mut self, trials: Vec<Value>) -> Result<Self> {
        let trials = trials
            .iter()
            .map(|trial| {
                artifact::validate_definition(trial).with_context(|| {
                    format!(
                        "The trial definition {} is invalid",
                        trial["id"].as_str().unwrap_or("without an ID")
                    )
                })
            })
            .collect::<Result<Vec<_>>>()?;
        self.trials = Arc::new(trials);
        Ok(self)
    }

    /// This runner without trial definitions: only what the repository defines.
    pub fn without_trials(&self) -> Self {
        let mut runner = self.clone();
        runner.trials = Arc::new(Vec::new());
        runner
    }

    /// The trial definitions this runner adds.
    pub fn trials(&self) -> &[Value] {
        &self.trials
    }

    /// A runner like this one (repository, trust, cancellation, executable,
    /// trials) with its own revision state and no recorded output, for running
    /// extractions in parallel without sharing either.
    pub fn detached(&self) -> Runner {
        Runner {
            current: Arc::new(Mutex::new(Value::Null)),
            outputs: Arc::new(Mutex::new(Vec::new())),
            ..self.clone()
        }
    }

    /// Reads extractor environment variables other than `PATH`, `SystemRoot`
    /// and Windows' machine-wide ones ([`WINDOWS_MACHINE`]) from `variables`
    /// instead of this process, for embedders and tests that
    /// supply an extractor's environment explicitly. Absent names are unset.
    pub fn with_variables(mut self, variables: BTreeMap<String, String>) -> Self {
        self.variables = Some(Arc::new(variables));
        self
    }

    /// Runs built-in extractors with this Projections executable instead of the
    /// current one, for embedders and tests that link the runner.
    pub fn with_executable(mut self, executable: impl Into<PathBuf>) -> Self {
        self.executable = Some(executable.into());
        self
    }

    /// The executable whose extractor entrypoint runs the built-in extractors.
    pub fn executable(&self) -> Result<PathBuf> {
        match &self.executable {
            Some(executable) => Ok(executable.clone()),
            None => std::env::current_exe().context("Cannot locate the Projections executable"),
        }
    }

    /// A runner for the Git checkout enclosing `path` (a working tree's top level,
    /// found the way `git rev-parse --show-toplevel` does), so commands work from
    /// any subdirectory. A bare repository or a path Git doesn't recognize is used
    /// as given, and `repository_root` reports what is wrong with it.
    pub fn at_checkout(path: PathBuf, trust: bool) -> Self {
        let probe = Self::new(path.clone(), false);
        let root = projections_extractor_sdk::canonical(&path)
            .ok()
            .and_then(|start| {
                let bare = probe.git_text(&start, &["rev-parse", "--is-bare-repository"]).ok()?;
                (bare == "false")
                    .then(|| probe.git_text(&start, &["rev-parse", "--show-toplevel"]).ok())
                    .flatten()
            })
            .map_or(path, PathBuf::from);
        Self::new(root, trust)
    }

    pub fn set_container(&mut self, engine: &str, image: &str) -> Result<()> {
        ensure!(
            ["docker", "podman"].contains(&engine)
                && regex::Regex::new(r"^[a-zA-Z0-9][a-zA-Z0-9._:/-]*@sha256:[a-f0-9]{64}$")?.is_match(image),
            "Container requires docker/podman and immutable image@sha256"
        );
        self.isolation = Some((engine.into(), image.into()));
        Ok(())
    }

    /// Fails without --trust when `definition`'s extractor runs repository code, on `revisions`.
    fn require_trust(&self, definition: &Value, revisions: TrustRequired) -> Result<()> {
        if !self.trust && extractors::requires_trust(definition) {
            return Err(revisions.into());
        }
        crate::network::declared::require_named(definition)
    }

    pub fn check_cancelled(&self) -> Result<()> {
        ensure!(!self.cancel.load(Ordering::SeqCst), "{}", constants::CANCELLED);
        Ok(())
    }

    pub fn environment(&self, names: &[String]) -> Result<BTreeMap<String, String>> {
        let mut environment = BTreeMap::from([
            ("LANG".into(), "C.UTF-8".into()),
            ("LC_ALL".into(), "C.UTF-8".into()),
            ("TZ".into(), "UTC".into()),
        ]);
        let machine = machine().collect::<Vec<_>>();
        for name in machine.iter().copied().chain(names.iter().map(String::as_str)) {
            ensure!(environment_name(name), "Invalid environment name");
            let value = match &self.variables {
                Some(variables) if !machine.contains(&name) => variables.get(name).cloned(),
                _ => std::env::var(name).ok(),
            };
            if let Some(value) = value {
                environment.insert(name.into(), value);
            }
        }
        Ok(environment)
    }

    /// Adds this process's values of [`GIT_INSTALLATION`] to `environment`,
    /// for a process that runs Git. They come from this process, as `PATH`
    /// does, because they belong to the Git that `PATH` finds.
    pub fn add_git_installation(environment: &mut BTreeMap<String, String>) {
        for name in GIT_INSTALLATION {
            if let Ok(value) = std::env::var(name) {
                environment.insert(name.into(), value);
            }
        }
    }

    /// Records what a process wrote, for a job's report: its stderr, and the
    /// start of its stdout, which for an extractor is the extraction, as large
    /// as its definition allows, and kept in the document anyway.
    pub fn record_output(&self, reference: &str, stdout: &str, stderr: &str) {
        const KEPT: usize = 1024 * 1024;
        let stdout = if stdout.len() > KEPT {
            let mut end = KEPT;
            while !stdout.is_char_boundary(end) {
                end -= 1;
            }
            format!("{}\n[truncated]\n", &stdout[..end])
        } else {
            stdout.to_owned()
        };
        self.outputs
            .lock()
            .expect("output lock")
            .push(json!({"ref":reference,"stdout":stdout,"stderr":stderr}));
    }

    pub fn extractor_request(&self, definition: &Value, root: &Path) -> Value {
        let revision = self.current.lock().expect("revision lock").clone();
        let mut request = json!({"protocolVersion":0,"projection":{"id":definition["id"],"definition":definition},
            "repository":{"mode":"materialized","root":root,"revision":revision,"project":crate::project::prefix()},
            "capabilities":{"trusted":self.trust,"network":crate::network::declared::allowed(self, definition, self.isolation.is_some())}});
        // Extractors may resolve the project's installed dependencies in the user's
        // working checkout; materialized revisions omit ignored files.
        if let Ok(checkout) = projections_extractor_sdk::canonical(&self.repo) {
            request["repository"]["checkout"] = json!(checkout);
        }
        request
    }
}

/// The current time in UTC, to the second: `2026-01-31T12:00:00Z`.
pub fn utc_now() -> String {
    utc(std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_secs()) as i64)
}

/// A Unix time in UTC, to the second: `2026-01-31T12:00:00Z`.
pub fn utc(seconds: i64) -> String {
    let (days, time) = (seconds.div_euclid(86_400), seconds.rem_euclid(86_400));
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z",
        time / 3600,
        time % 3600 / 60,
        time % 60
    )
}

#[cfg(test)]
mod environment_tests {
    use super::{Runner, environment_name};

    #[test]
    fn a_definition_can_grant_windows_names_with_a_parenthesized_suffix() {
        for name in ["PATH", "_X", "ProgramFiles(x86)", "CommonProgramFiles(x86)", "A1"] {
            assert!(environment_name(name), "{name}");
        }
        for name in ["", "1A", "A-B", "(x86)", "A()", "A(x86", "A(x86)B", "A(x 86)", "A=B"] {
            assert!(!environment_name(name), "{name}");
        }
        let runner =
            Runner::new(std::env::temp_dir(), false).with_variables([("ToolFiles(x86)".to_owned(), r"C:\Tools (x86)".to_owned())].into());
        let granted = runner.environment(&["ToolFiles(x86)".to_owned()]).unwrap();
        assert_eq!(granted["ToolFiles(x86)"], r"C:\Tools (x86)");
        assert!(runner.environment(&["A-B".to_owned()]).is_err());
    }
}
