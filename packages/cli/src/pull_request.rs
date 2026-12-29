use crate::{
    artifact, network,
    runtime::{DefinitionSource, Runner},
};
use anyhow::{Context, Result, bail, ensure};
use regex::Regex;
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

mod definitions;

/// The length of a commit ID in a SHA-256 repository (a SHA-1 one has 40 characters).
const SHA256_HEX_LENGTH: usize = 64;

/// How long one `gh` or `git fetch` of a pull request's acquisition may run.
const ACQUISITION_TIMEOUT_MS: u64 = 30_000;

/// How long a pull request's whole acquisition (its metadata and its commits) may take.
const ACQUISITION_DEADLINE: Duration = Duration::from_secs(60);

/// How often the cache monitor measures the cache while Git fetches into it.
const MONITOR_INTERVAL: Duration = Duration::from_millis(100);

/// The most bytes a pull request's cache may hold.
const MAX_CACHE_BYTES: u64 = 256 * 1024 * 1024;

/// The most bytes a pull request's cache may hold, in MiB, as its failure says it.
const MAX_CACHE_MIB: u64 = MAX_CACHE_BYTES / (1024 * 1024);

/// The most files and directories a pull request's cache may hold.
const MAX_CACHE_ENTRIES: usize = 50_000;

/// The most bytes `gh` may write for a pull request's metadata.
const MAX_METADATA_BYTES: usize = 1024 * 1024;

/// The bound a pull request's acquisition passed, which stopped it.
#[derive(Debug)]
enum Bound {
    /// Its cache took more than [`MAX_CACHE_BYTES`].
    Bytes,
    /// Its cache held more than [`MAX_CACHE_ENTRIES`] files and directories.
    Entries,
    /// It took longer than [`ACQUISITION_DEADLINE`].
    Deadline,
    /// Its cache held something other than a file or directory, or couldn't be measured: why.
    Unsafe(String),
}

/// Why `projections pr` stopped acquiring a pull request itself, at a bound it enforces on what it fetches (its
/// cache's size, its deadline): never Git or an extractor failing, though the Git it stopped fails as cancelled.
#[derive(Debug)]
pub struct AcquisitionStopped {
    number: u64,
    base: String,
    /// The projections `projections pr` compares, as `projections compare` selects them: `-p <id>`, or `--all`.
    selection: String,
    bound: Bound,
}

impl AcquisitionStopped {
    /// What to do instead: for a pull request too large or too slow to fetch, compare it in a clone.
    pub fn hint(&self) -> String {
        let why = match self.bound {
            Bound::Bytes | Bound::Entries => {
                "projections pr fetches a pull request's base and head commits, with their history, into a bounded cache, and this one doesn't fit."
            }
            Bound::Deadline => {
                "projections pr fetches a pull request's base and head commits, with their history, in a bounded time, and this one took longer."
            }
            Bound::Unsafe(_) => {
                return "The fetch left something in the pull request's cache that Git never writes, so nothing it fetched was used."
                    .to_owned();
            }
        };
        format!(
            "{why} Compare it in a clone of the repository instead: git fetch origin {base} pull/{number}/head:refs/remotes/origin/pr/{number}, then projections compare {base}...origin/pr/{number} {selection} (without --trust, as projections pr runs).",
            number = self.number,
            base = self.base,
            selection = self.selection
        )
    }
}

impl std::fmt::Display for AcquisitionStopped {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "Stopped fetching pull request #{}: ", self.number)?;
        match &self.bound {
            Bound::Bytes => write!(
                formatter,
                "its commits and their history take more than the {MAX_CACHE_MIB} MiB its cache may hold"
            ),
            Bound::Entries => write!(
                formatter,
                "its cache holds more than the {MAX_CACHE_ENTRIES} files and directories it may"
            ),
            Bound::Deadline => write!(
                formatter,
                "it took longer than the {} s it may take",
                ACQUISITION_DEADLINE.as_secs()
            ),
            Bound::Unsafe(why) => formatter.write_str(why),
        }
    }
}

impl std::error::Error for AcquisitionStopped {}

pub fn review(repository: &str, number: u64, host: &str, cache: Option<&Path>, ids: &[String], cancel: Arc<AtomicBool>) -> Result<Value> {
    ensure!(
        Regex::new(r"^[a-zA-Z0-9][a-zA-Z0-9-]{0,99}/[a-zA-Z0-9._-]{1,100}$")?.is_match(repository)
            && ![".", ".."].contains(&repository.split('/').nth(1).unwrap_or(""))
            && number > 0
            && number <= 9_007_199_254_740_991,
        "PR requires owner/name and positive number"
    );
    ensure!(
        host.len() <= 253 && Regex::new(r"^[a-zA-Z0-9]+(?:[.-][a-zA-Z0-9]+)+$")?.is_match(host),
        "Invalid GitHub host"
    );
    let parent = match cache {
        Some(cache) => cache_parent(cache)?,
        None => projections_extractor_sdk::canonical(&std::env::temp_dir())?,
    };
    let temporary = tempfile::Builder::new().prefix("projections-pr-").tempdir_in(&parent)?;
    // Rooted at the pull request's own cache, not the directory beside it, which holds other files (the temporary
    // directory): what the runner starts without trust is never found inside its root.
    let mut acquisition = Runner::new(temporary.path().to_owned(), false);
    acquisition.cancel = cancel;
    let mut environment = github_environment(&acquisition, &[])?;
    for (key, value) in [
        ("GIT_CONFIG_NOSYSTEM", "1"),
        ("GIT_CONFIG_GLOBAL", "/dev/null"),
        ("GIT_TERMINAL_PROMPT", "0"),
        ("GIT_NO_REPLACE_OBJECTS", "1"),
    ] {
        environment.insert(key.into(), value.into());
    }
    // The acquisition's time limit covers reading the metadata too.
    let start = std::time::Instant::now();
    let endpoint = format!("repos/{repository}/pulls/{number}");
    let permit = network::allow(
        &acquisition,
        network::Basis::Command("pr"),
        format!("reading pull request #{number} of {repository} from {host} with gh"),
    )?;
    let metadata = artifact::parse(&gh(
        &acquisition,
        &permit,
        &["api", "--hostname", host, &endpoint],
        temporary.path(),
        &environment,
    )?)?;
    let expected = format!("https://{host}/{repository}/pull/{number}");
    ensure!(
        metadata["html_url"].as_str().is_some_and(|url| url.eq_ignore_ascii_case(&expected))
            && metadata["base"]["repo"]["full_name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case(repository)),
        "PR metadata differs from requested target"
    );
    let base = metadata["base"]["sha"].as_str().context("Missing base SHA")?;
    let head = metadata["head"]["sha"].as_str().context("Missing head SHA")?;
    let sha = Regex::new(r"^(?:[a-f0-9]{40}|[a-f0-9]{64})$")?;
    // Both commits are in the repository's object format, which the cache takes.
    ensure!(
        sha.is_match(base) && sha.is_match(head) && base.len() == head.len(),
        "PR requires immutable commits"
    );
    ensure!(
        metadata["base"]["repo"]["id"].as_u64().is_some() && metadata["head"]["repo"]["id"].as_u64().is_some(),
        "PR requires immutable repository identities"
    );
    // A SHA-256 repository's commit IDs are 64 characters; fetching them into a SHA-1 cache fails.
    let object_format = if base.len() == SHA256_HEX_LENGTH { "sha256" } else { "sha1" };
    // Initialize before monitoring: `git init` briefly creates a probe symlink to test
    // filesystem support, which the cache monitor would otherwise reject as unsafe.
    Runner::new(temporary.path().to_owned(), false).git_text(
        temporary.path(),
        &[
            "init",
            "--bare",
            "--template=",
            "--quiet",
            &format!("--object-format={object_format}"),
            temporary.path().to_str().context("NonUTF8 cache")?,
        ],
    )?;
    let selection = match ids {
        [id] => format!("-p {id}"),
        _ => "--all".to_owned(),
    };
    let stopped = |bound: Bound| AcquisitionStopped {
        number,
        base: base.to_owned(),
        selection: selection.clone(),
        bound,
    };
    if let Some(bound) = over_bounds(temporary.path())? {
        return Err(stopped(bound).into());
    }
    let active = Arc::new(AtomicBool::new(true));
    let monitor_active = active.clone();
    let cancel = acquisition.cancel.clone();
    let reason = Arc::new(Mutex::new(None::<Bound>));
    let monitor_reason = reason.clone();
    let monitored = temporary.path().to_owned();
    let monitor = thread::spawn(move || {
        while monitor_active.load(Ordering::SeqCst) {
            let failure = if start.elapsed() > ACQUISITION_DEADLINE {
                Some(Bound::Deadline)
            } else {
                over_bounds(&monitored).unwrap_or_else(|error| Some(Bound::Unsafe(format!("its cache couldn't be measured: {error:#}"))))
            };
            if let Some(failure) = failure {
                *monitor_reason.lock().expect("PR monitor lock") = Some(failure);
                cancel.store(true, Ordering::SeqCst);
                break;
            }
            thread::sleep(MONITOR_INTERVAL);
        }
    });
    let result = (|| -> Result<Value> {
        let mut runner = Runner::new(temporary.path().to_owned(), false);
        runner.cancel = acquisition.cancel.clone();
        let remote = format!("https://{host}/{repository}.git");
        let base_ref = format!("{base}:refs/projections/base");
        let head_ref = format!("{head}:refs/projections/head");
        let permit = network::allow(
            &acquisition,
            network::Basis::Command("pr"),
            format!("fetching pull request #{number}'s base and head commits from {remote}"),
        )?;
        network::git_fetch(
            &acquisition,
            &permit,
            &[
                "--no-pager",
                "--git-dir",
                temporary.path().to_str().unwrap(),
                "-c",
                "core.hooksPath=/dev/null",
                "-c",
                "credential.helper=",
                "-c",
                "credential.helper=!gh auth git-credential",
                "-c",
                "protocol.file.allow=never",
                "-c",
                "protocol.ext.allow=never",
                "-c",
                "fetch.fsckObjects=true",
            ],
            &[
                "--no-tags",
                "--no-recurse-submodules",
                "--no-write-fetch-head",
                "--no-auto-maintenance",
                &remote,
                &base_ref,
                &head_ref,
            ],
            temporary.path(),
            &environment,
            ACQUISITION_TIMEOUT_MS,
        )?;
        if let Some(bound) = over_bounds(temporary.path())? {
            return Err(stopped(bound).into());
        }
        ensure!(
            runner.resolve(temporary.path(), "refs/projections/base")? == base
                && runner.resolve(temporary.path(), "refs/projections/head")? == head,
            "Fetched PR commits differ from immutable metadata"
        );
        let merge_base = runner.git_text(temporary.path(), &["merge-base", base, head])?;
        ensure!(sha.is_match(&merge_base), "Invalid merge base");
        active.store(false, Ordering::SeqCst);
        runner.undefined_note = Some(definitions::COMMITTED_ONLY.to_owned());
        let comparisons = runner.compare_all(&merge_base, head, ids, DefinitionSource::Base)?;
        ensure!(
            !ids.is_empty() || comparisons["results"].as_array().is_some_and(|results| !results.is_empty()),
            "{}",
            definitions::nothing_to_compare(&runner, &merge_base, head)
        );
        // Projections whose definition or component code the PR changes are
        // called out; the comparison still uses the reviewed base definition.
        let changed: Vec<Value> = comparisons["results"]
            .as_array()
            .context("Invalid comparison batch")?
            .iter()
            .filter(|item| item["notices"].as_array().is_some_and(|notices| !notices.is_empty()))
            .map(|item| json!({"id": item["id"], "notices": item["notices"]}))
            .collect();
        let review = json!({"format":"projections.pull-request","version":0,"repository":repository,"number":number,"url":expected,
            "base":base,"head":head,"mergeBase":merge_base,"fork":metadata["base"]["repo"]["id"]!=metadata["head"]["repo"]["id"],
            "execution":"untrusted","definition":"base","changedProjections":changed,"comparisons":comparisons});
        Ok(review)
    })();
    active.store(false, Ordering::SeqCst);
    monitor.join().map_err(|_| anyhow::anyhow!("PR cache monitor panicked"))?;
    if let Err(cleanup) = temporary.close() {
        return Err(anyhow::anyhow!(
            "PR cache cleanup failed: {cleanup}; acquisition result: {}",
            result
                .as_ref()
                .err()
                .map(|error| format!("{error:#}"))
                .unwrap_or_else(|| "completed".into())
        ));
    }
    // The monitor stopped the acquisition: that is the failure, not the Git it cancelled, which only failed for it.
    if let Some(reason) = reason.lock().expect("PR monitor lock").take() {
        return Err(match result {
            Err(error) if !crate::runtime::cancelled(&error) => error.context(stopped(reason)),
            _ => stopped(reason).into(),
        });
    }
    result
}

/// The variables the GitHub CLI and Git need to reach GitHub as the person: their home, `gh`'s configuration and
/// tokens, and proxies.
const GITHUB_VARIABLES: [&str; 9] = [
    "HOME",
    "GH_CONFIG_DIR",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
    "HTTPS_PROXY",
    "HTTP_PROXY",
    "NO_PROXY",
];

/// The runner's environment with [`GITHUB_VARIABLES`], `extra` variables passed through, and Git's installation.
pub(crate) fn github_environment(runner: &Runner, extra: &[&str]) -> Result<BTreeMap<String, String>> {
    let mut environment = runner.environment(&[])?;
    for name in GITHUB_VARIABLES.iter().chain(extra) {
        if let Ok(value) = std::env::var(name) {
            environment.insert((*name).into(), value);
        }
    }
    Runner::add_git_installation(&mut environment);
    Ok(environment)
}

/// Runs the GitHub CLI with `arguments` in `root` under `permit`: its stdout, which may be at most 1 MiB.
pub(crate) fn gh(
    runner: &Runner,
    permit: &network::Permit,
    arguments: &[&str],
    root: &Path,
    environment: &BTreeMap<String, String>,
) -> Result<String> {
    let program = network::gh_program(environment);
    let output = network::gh(runner, permit, &program, arguments, root, environment, ACQUISITION_TIMEOUT_MS)?;
    ensure!(
        output.len() <= MAX_METADATA_BYTES,
        "gh wrote more than the {} KiB a pull request's metadata may take",
        MAX_METADATA_BYTES / 1024
    );
    Ok(output)
}

/// The directory `--cache` names, which must exist: the review's disposable cache goes inside it and is deleted
/// afterwards, so nothing creates or removes the directory itself.
fn cache_parent(cache: &Path) -> Result<PathBuf> {
    match fs::metadata(cache) {
        Ok(metadata) if metadata.is_dir() => Ok(projections_extractor_sdk::canonical(cache)?),
        Ok(_) => bail!(
            "--cache {} isn't a directory: it names an existing directory to hold the pull request's disposable cache",
            cache.display()
        ),
        Err(error) if error.kind() == ErrorKind::NotFound => bail!(
            "--cache {} doesn't exist: it names an existing directory to hold the pull request's disposable cache, so create it first, or leave --cache out to use the system's temporary directory",
            cache.display()
        ),
        Err(error) => Err(error).with_context(|| format!("--cache {} can't be read", cache.display())),
    }
}

/// The bound the cache at `root` passes, holding more than it may ([`MAX_CACHE_BYTES`], [`MAX_CACHE_ENTRIES`]) or
/// anything but files and directories; `None` when it is within its bounds.
fn over_bounds(root: &Path) -> Result<Option<Bound>> {
    fn visit(root: &Path, count: &mut usize, bytes: &mut u64) -> Result<Option<Bound>> {
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            *count += 1;
            if *count > MAX_CACHE_ENTRIES {
                return Ok(Some(Bound::Entries));
            }
            let metadata = match fs::symlink_metadata(entry.path()) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
                Err(error) => return Err(error.into()),
            };
            if metadata.is_symlink() || !(metadata.is_dir() || metadata.is_file()) {
                return Ok(Some(Bound::Unsafe(format!(
                    "its cache holds {} ({:?}), which is neither a file nor a directory",
                    entry.path().display(),
                    metadata.file_type()
                ))));
            }
            *bytes += metadata.len();
            if *bytes > MAX_CACHE_BYTES {
                return Ok(Some(Bound::Bytes));
            }
            if metadata.is_dir()
                && let Some(bound) = visit(&entry.path(), count, bytes)?
            {
                return Ok(Some(bound));
            }
        }
        Ok(None)
    }
    visit(root, &mut 0, &mut 0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_cache_that_isnt_an_existing_directory_names_the_flag_and_the_path() {
        let root = tempfile::tempdir().unwrap();
        let missing = root.path().join("missing");
        let review = |cache: &Path| {
            format!(
                "{:#}",
                review("example/tiny", 42, "github.com", Some(cache), &[], Arc::new(AtomicBool::new(false))).unwrap_err()
            )
        };
        let error = review(&missing);
        assert!(
            error.starts_with(&format!("--cache {} doesn't exist: ", missing.display())),
            "{error}"
        );
        assert!(error.contains("create it first"), "{error}");
        assert!(!missing.exists(), "--cache never creates the directory");
        let file = root.path().join("file");
        fs::write(&file, "").unwrap();
        let error = review(&file);
        assert!(
            error.starts_with(&format!("--cache {} isn't a directory: ", file.display())),
            "{error}"
        );
    }
}
