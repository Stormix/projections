//! The one gate every network access the CLI starts itself goes through ([no surprise network
//! use](../../../docs/design/proposals/network.md), [0040](../../../.decisions/0040-no-surprise-network-use.md)).
//!
//! An access is allowed only on a [`Basis`]: it is the purpose of a command that is remote by name (`projections pr`,
//! the Pull request… choice), the person turned remote use on by name, or it is a partial clone's own fetch. [`allow`]
//! checks the basis against the runner's [`Policy`], refuses everything when it is offline, says what it is about to
//! do on stderr, and returns a [`Permit`]. The helpers here ([`gh`], [`git_fetch`], [`fetch_into`]) are the only way
//! to build the commands that reach the network, and the process runner refuses those commands ([`refused`]) without a
//! permit, which only this module makes, so a call site that bypasses the gate fails when it runs. `npm run
//! check:network` (`tools/scripts/check-network.mjs`) fails review sooner: it rejects the literals `"gh"` and `"fetch"`
//! anywhere else in the CLI.
//!
//! Repository code and the ecosystem tools it runs (extractors, prepare steps, renderer builds) aren't started through
//! here: `--trust` lets them run, and they declare their network use instead.

use std::{
    collections::BTreeMap,
    fmt,
    path::Path,
    sync::atomic::{AtomicBool, Ordering},
};

use anyhow::{Result, bail};

use crate::runtime::Runner;

/// The GitHub CLI, unless `PROJECTIONS_GH` names another executable (tests do).
pub const GH: &str = "gh";

/// The variable that names another `gh` executable.
pub const GH_OVERRIDE: &str = "PROJECTIONS_GH";

/// The Git subcommands that reach a remote. Git reads the remotes a partial clone lacks files from on its own, which
/// isn't a command of these ([`Basis::PartialClone`]).
const REMOTE_SUBCOMMANDS: [&str; 5] = ["fetch", "clone", "pull", "push", "ls-remote"];

/// Git's global options that take a separate value, which come before its subcommand.
const GIT_VALUE_OPTIONS: [&str; 9] = [
    "-c",
    "-C",
    "--config-env",
    "--git-dir",
    "--work-tree",
    "--namespace",
    "--exec-path",
    "--super-prefix",
    "--attr-source",
];

/// The variable that turns every gated access off, as `--offline` does, when it is set to anything but empty, `0`,
/// `false`, `no` or `off`.
pub const OFFLINE_VARIABLE: &str = "PROJECTIONS_OFFLINE";

/// Whether `--offline` was passed to this process.
static OFFLINE_FLAG: AtomicBool = AtomicBool::new(false);

/// Whether `--ci`'s deprecation has been said in this process.
static CI_DEPRECATION_SAID: AtomicBool = AtomicBool::new(false);

/// What the person allowed: set by the command line, the user configuration and hosts' settings.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Policy {
    /// Projections may go online for what it can't compute on this machine: `--remote`, or the user configuration's
    /// `remote`.
    pub remote: bool,
    /// Every gated access is refused: the user configuration's `"network": "off"`. `--offline` and
    /// [`OFFLINE_VARIABLE`] turn it on for every runner ([`offline`]).
    pub offline: bool,
}

/// Turns every gated access in this process off: `--offline`.
pub fn set_offline(offline: bool) {
    OFFLINE_FLAG.store(offline, Ordering::SeqCst);
}

/// Whether this process is offline: `--offline`, or [`OFFLINE_VARIABLE`].
pub fn offline() -> bool {
    OFFLINE_FLAG.load(Ordering::SeqCst) || std::env::var(OFFLINE_VARIABLE).is_ok_and(|value| truthy(&value))
}

/// Whether a switch variable's `value` turns it on.
pub(crate) fn truthy(value: &str) -> bool {
    !matches!(value.trim().to_ascii_lowercase().as_str(), "" | "0" | "false" | "no" | "off")
}

/// Says once that `--ci` (or the user configuration's `ci`, `source`) is deprecated for `--remote`.
pub fn ci_deprecated(source: &str) {
    if !CI_DEPRECATION_SAID.swap(true, Ordering::SeqCst) {
        eprintln!(
            "projections: warning: {source} is deprecated and will be removed in a later minor release: use {}",
            if source == "--ci" {
                "--remote"
            } else {
                "the configuration's \"remote\""
            }
        );
    }
}

/// Why an access may happen.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Basis {
    /// It is the purpose of a command that is remote by name, which this names: `projections pr`, say.
    Command(&'static str),
    /// The person turned remote use on by name.
    Remote,
    /// A partial clone fetches the files it lacks whatever Projections does; Projections only batches those fetches.
    PartialClone,
}

/// What [`allow`] gave: the only way to start a command that reaches the network.
#[derive(Debug)]
pub struct Permit(());

/// Why the gate refuses an access.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refusal {
    /// The process or the runner is offline ([`offline`], [`Policy::offline`]).
    Offline,
    /// Only remote use allows it, which is off.
    NotRemote,
}

impl Refusal {
    /// Why, naming the switch.
    pub fn reason(self) -> &'static str {
        match self {
            Self::Offline => "it needs the network, which --offline turns off",
            Self::NotRemote => "it needs the network, which only --remote turns on",
        }
    }
}

/// An access the gate refused, and why.
#[derive(Debug)]
pub struct Refused {
    /// What the access was for, as it would have been announced.
    pub what: String,
    pub refusal: Refusal,
}

impl fmt::Display for Refused {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "Not {}: {}", self.what, self.refusal.reason())
    }
}

impl std::error::Error for Refused {}

/// Allows the access `what` describes ("downloading run 4242's projections artifact from owner/repo with gh") on
/// `basis`, saying so on stderr first, or refuses it when `runner`'s policy doesn't allow it.
pub fn allow(runner: &Runner, basis: Basis, what: impl fmt::Display) -> Result<Permit> {
    let what = what.to_string();
    if let Some(refusal) = refusal(runner, basis) {
        return Err(Refused { what, refusal }.into());
    }
    eprintln!("projections: {what}");
    Ok(Permit(()))
}

/// Why [`allow`] would refuse an access on `basis` for `runner`, saying nothing, or `None` when it would allow it.
pub fn refusal(runner: &Runner, basis: Basis) -> Option<Refusal> {
    let mut policy = runner.network();
    policy.offline |= offline();
    check(policy, basis)
}

/// Why `policy` refuses an access on `basis`, if it does.
fn check(policy: Policy, basis: Basis) -> Option<Refusal> {
    match basis {
        _ if policy.offline => Some(Refusal::Offline),
        Basis::Remote if !policy.remote => Some(Refusal::NotRemote),
        _ => None,
    }
}

/// The variables the runner's own Git runs with for `runner`'s network use: offline, `GIT_NO_LAZY_FETCH`, so Git
/// doesn't fetch the files a partial clone lacks either.
pub(crate) fn git_variables(runner: &Runner) -> Vec<(String, String)> {
    match refusal(runner, Basis::PartialClone) {
        Some(_) => vec![("GIT_NO_LAZY_FETCH".to_owned(), "1".to_owned())],
        None => Vec::new(),
    }
}

/// The `gh` executable `environment` names: [`GH_OVERRIDE`]'s, else [`GH`].
pub fn gh_program(environment: &BTreeMap<String, String>) -> String {
    environment.get(GH_OVERRIDE).cloned().unwrap_or_else(|| GH.to_owned())
}

/// Runs `program` (the GitHub CLI, [`gh_program`]) with `arguments` in `cwd`, under `permit`: its stdout.
pub fn gh(
    runner: &Runner,
    permit: &Permit,
    program: &str,
    arguments: &[&str],
    cwd: &Path,
    environment: &BTreeMap<String, String>,
    timeout_ms: u64,
) -> Result<String> {
    let mut argv = vec![program.to_owned()];
    argv.extend(arguments.iter().map(|argument| (*argument).to_owned()));
    Ok(runner.run_permitted(permit, &argv, cwd, None, timeout_ms, environment)?.stdout)
}

/// Runs `git <options> fetch <arguments>` in `cwd` with exactly `environment`, under `permit`: as the person, for a
/// fetch from their remote or a pull request's repository.
pub fn git_fetch(
    runner: &Runner,
    permit: &Permit,
    options: &[&str],
    arguments: &[&str],
    cwd: &Path,
    environment: &BTreeMap<String, String>,
    timeout_ms: u64,
) -> Result<String> {
    let argv: Vec<String> = std::iter::once("git")
        .chain(options.iter().copied())
        .chain(std::iter::once("fetch"))
        .chain(arguments.iter().copied())
        .map(str::to_owned)
        .collect();
    Ok(runner.run_permitted(permit, &argv, cwd, None, timeout_ms, environment)?.stdout)
}

/// Runs `git <options> fetch <arguments>` in the repository at `root` as the runner runs Git (its configuration
/// ignored), under `permit`, with `input` on stdin: a partial clone's batched fetch.
pub fn fetch_into(
    runner: &Runner,
    permit: &Permit,
    root: &Path,
    options: &[&str],
    arguments: &[&str],
    input: Option<&[u8]>,
    timeout_ms: u64,
) -> Result<Vec<u8>> {
    let args: Vec<&str> = options
        .iter()
        .copied()
        .chain(std::iter::once("fetch"))
        .chain(arguments.iter().copied())
        .collect();
    runner.git_permitted(permit, root, &args, input, timeout_ms)
}

/// Why `argv` may run only with a [`Permit`]: it starts the GitHub CLI (or `override_gh`, the executable
/// [`GH_OVERRIDE`] names), or a Git command that reaches a remote. `None` when it may run without one.
pub fn refused(argv: &[String], override_gh: Option<&str>) -> Option<String> {
    let program = argv.first()?;
    let name = Path::new(program).file_stem().and_then(|stem| stem.to_str()).unwrap_or(program);
    if name.eq_ignore_ascii_case(GH) || override_gh.is_some_and(|other| other == program) {
        return Some(format!("{program} reaches GitHub"));
    }
    if !name.eq_ignore_ascii_case("git") {
        return None;
    }
    let mut rest = argv[1..].iter();
    while let Some(argument) = rest.next() {
        if GIT_VALUE_OPTIONS.contains(&argument.as_str()) {
            rest.next();
        } else if !argument.starts_with('-') {
            return REMOTE_SUBCOMMANDS
                .contains(&argument.as_str())
                .then(|| format!("git {argument} reaches a remote"));
        }
    }
    None
}

/// Fails when `argv` may run only with a permit and `permit` is none ([`refused`]).
pub(crate) fn ensure_permitted(argv: &[String], permit: Option<&Permit>, environment: &BTreeMap<String, String>) -> Result<()> {
    if permit.is_some() {
        return Ok(());
    }
    if let Some(why) = refused(argv, environment.get(GH_OVERRIDE).map(String::as_str)) {
        bail!(
            "Refused to start {}: {why}, and only the CLI's network gate (crate::network) may start it",
            argv[0]
        );
    }
    Ok(())
}

pub mod declared;
mod remote;
pub use remote::{Remote, gh_signed_in};

#[cfg(test)]
mod tests;
