//! Clones that lack some of their history: a partial clone (`git clone --filter`), whose Git fetches each file it
//! doesn't have from the remote as it is read, and a shallow one (`--depth`), whose history stops early. Found once per
//! run ([`Runner::clone_shape`]); what reading such a clone costs is said where it shows (a timeout, a failed fetch,
//! `doctor`, `explore`), and a partial clone's missing files are fetched in one batch before an extractor reads them
//! ([`Runner::prefetch`]).

use std::{collections::BTreeSet, path::Path};

use super::Runner;

/// The `git config` keys that make a clone partial: a promisor remote, the filter it was cloned with, and the
/// repository extension naming the remote.
const PARTIAL_CONFIG: &str = r"^(remote\..*\.(promisor|partialclonefilter)|extensions\.partialclone)$";

/// How long fetching a revision's missing files in one batch may take: one transfer, as a checkout's would be, and
/// apart from the extractor's own time.
const PREFETCH_TIMEOUT_MS: u64 = 600_000;

/// The most bytes `git rev-list` may list for one tree: an object ID and a newline for each of a very large tree's
/// files and directories.
const MAX_LISTING_BYTES: usize = 64 * 1024 * 1024;

/// What Git says when a file it lacks couldn't be fetched from the remote it was cloned from.
const LAZY_FETCH_FAILED: &str = "from promisor remote";

/// The `git` arguments that find the clone's shape. A timeout of either says only that it timed out
/// ([`Runner::git_timeout`]), rather than finding the shape again.
pub(super) const SHALLOW_PROBE: [&str; 2] = ["rev-parse", "--is-shallow-repository"];

/// What kind of clone a repository is.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CloneShape {
    /// Set when the clone is partial.
    pub partial: Option<Partial>,
    /// Whether the clone is shallow.
    pub shallow: bool,
}

/// A partial clone: the remote it fetches missing files from, and the setting that says it is partial.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Partial {
    /// The promisor remote, when the configuration names one.
    pub remote: Option<String>,
    /// The setting found, as `key=value`: `remote.origin.partialclonefilter=blob:none`.
    pub setting: String,
}

impl Partial {
    /// What fetches the files a partial clone lacks at once rather than one at a time as they're read.
    pub fn remedy(&self) -> String {
        let remote = self.remote.as_deref().unwrap_or("origin");
        format!(
            "fetch them all at once with `git backfill` (Git 2.49 or later) or `git fetch --refetch --no-filter {remote}`, or clone again without `--filter`"
        )
    }

    /// What reading this clone costs, and what to do about it: said where something read it slowly or failed to.
    pub fn advice(&self) -> String {
        format!(
            "This is a partial clone ({}), so Git fetches each file it doesn't have from the remote as it is read, one request at a time: {}",
            self.setting,
            self.remedy()
        )
    }

    /// What reading this clone offline costs: a file it lacks isn't fetched.
    fn offline_advice(&self) -> String {
        format!(
            "This is a partial clone ({}), and --offline turns off fetching the files it lacks, so a file this read may be missing here: run without --offline, or {}",
            self.setting,
            self.remedy()
        )
    }

    /// [`Partial::advice`] for an extractor that ran out of time: fetching counted against it.
    fn timeout_advice(&self) -> String {
        format!(
            "This is a partial clone ({}), so each file the extractor read that the clone doesn't have was fetched from the remote, one request at a time, within its time: {}",
            self.setting,
            self.remedy()
        )
    }
}

impl CloneShape {
    /// The shape `git config --get-regexp` reported in `config` ([`PARTIAL_CONFIG`]), and whether the clone is
    /// `shallow`. Git writes each key's section and name in lowercase, and a remote's name as it is.
    fn parse(config: &str, shallow: bool) -> Self {
        // Each setting found, ranked: the filter (0) says most about what is missing, so it is the setting named; the
        // extension (2) names the remote Git fetches from, so its remote is the one fetched from, else a promisor's (1).
        let mut found: Vec<(u8, String, &str)> = Vec::new();
        for line in config.lines() {
            let (key, value) = line.split_once(' ').unwrap_or((line, ""));
            let named = key.strip_prefix("remote.");
            let (rank, remote) = if key == "extensions.partialclone" {
                (2, value)
            } else if let Some(remote) = named.and_then(|key| key.strip_suffix(".promisor")) {
                if !truthy(value) {
                    continue;
                }
                (1, remote)
            } else if let Some(remote) = named.and_then(|key| key.strip_suffix(".partialclonefilter")) {
                (0, remote)
            } else {
                continue;
            };
            found.push((rank, format!("{key}={value}"), remote));
        }
        let setting = found.iter().min_by_key(|(rank, ..)| *rank).map(|(_, setting, _)| setting.clone());
        let remote = found
            .iter()
            .filter(|(.., remote)| !remote.is_empty())
            .max_by_key(|(rank, ..)| *rank)
            .map(|(.., remote)| (*remote).to_owned());
        let partial = setting.map(|setting| Partial {
            // A remote name that reads as an option is never passed to `git fetch`.
            remote: remote.filter(|remote| !remote.starts_with('-')),
            setting,
        });
        Self { partial, shallow }
    }

    /// What `doctor` says about the clone, when it lacks anything.
    pub fn findings(&self) -> Vec<String> {
        let mut findings = Vec::new();
        if let Some(partial) = &self.partial {
            findings.push(format!(
                "This is a partial clone ({}): Git fetches each file it doesn't have from the remote as it is read. Projections fetches the files an extractor reads from a commit in one batch first, but a tool that reads others still fetches them one at a time, which can run it out of time: {}",
                partial.setting,
                partial.remedy()
            ));
        }
        if self.shallow {
            findings.push(
                "This is a shallow clone (--depth), so its history stops early: explore can't sweep, nor compare reach, commits before it. Fetch the full history with `git fetch --unshallow`"
                    .to_owned(),
            );
        }
        findings
    }
}

/// Whether a Git boolean `value` is true.
fn truthy(value: &str) -> bool {
    ["true", "yes", "on", "1", ""].contains(&value.to_ascii_lowercase().as_str())
}

impl Runner {
    /// What kind of clone this runner's repository is, found once per run (two `git` commands) and shared by every
    /// runner cloned from this one. A repository Git can't read is taken as complete.
    pub fn clone_shape(&self) -> CloneShape {
        self.clone_shape
            .get_or_init(|| {
                #[expect(
                    clippy::disallowed_methods,
                    reason = "a probe whose failure means nothing is known about the clone, so nothing is said"
                )]
                let config = self
                    .git_text(&self.repo, &["config", "--get-regexp", PARTIAL_CONFIG])
                    .unwrap_or_default();
                let shallow = self.git_text(&self.repo, &SHALLOW_PROBE).is_ok_and(|shallow| shallow == "true");
                CloneShape::parse(&config, shallow)
            })
            .clone()
    }

    /// The advice for an extractor that ran out of time, said before how to give it longer: in a partial clone,
    /// fetching the files it read counted against its time.
    pub(super) fn partial_timeout_advice(&self) -> Option<String> {
        self.clone_shape().partial.map(|partial| partial.timeout_advice())
    }

    /// What the runner knows about an extractor's failure that it doesn't, run as `placement` says: that it needs a
    /// package built, else what the run borrowed ([`super::unbuilt::or_borrowed`]), and, in a partial clone, that Git
    /// couldn't fetch a file it read ([`Runner::lazy_fetch_failure`]).
    pub(super) fn circumstance(&self, placement: &super::placement::Placement, error: &anyhow::Error) -> Option<String> {
        let borrowed = super::unbuilt::or_borrowed(placement, error);
        let borrowed = borrowed.as_deref();
        let fetching = self.lazy_fetch_failure(error);
        match (borrowed, fetching) {
            (Some(borrowed), Some(fetching)) => Some(format!("{borrowed} {fetching}")),
            (borrowed, fetching) => borrowed.map(str::to_owned).or(fetching),
        }
    }

    /// What explains an extractor's failure in a partial clone: Git couldn't fetch a file it read from the remote.
    pub(super) fn lazy_fetch_failure(&self, error: &anyhow::Error) -> Option<String> {
        let said = |text: &str| {
            error
                .chain()
                .filter_map(|cause| cause.downcast_ref::<super::ProcessFailure>())
                .any(|failure| !failure.timed_out() && failure.stderr().contains(text))
        };
        let partial = self.clone_shape().partial?;
        // Offline, Git says only that an object it lacks isn't valid, whichever it is.
        let offline = crate::network::refusal(self, crate::network::Basis::PartialClone).is_some();
        if offline && said("") {
            Some(partial.offline_advice())
        } else if said(LAZY_FETCH_FAILED) {
            Some(partial.advice())
        } else {
            None
        }
    }

    /// In a partial clone, fetches the blobs among `wanted` that `tree` holds and the clone lacks, in one request, so
    /// reading them doesn't fetch each apart (and, for an extractor, doesn't spend its time doing so). Best effort:
    /// should listing or fetching fail, each is still fetched as it's read, as without this.
    pub(super) fn prefetch(&self, tree: &str, wanted: &BTreeSet<&str>) {
        let Some(remote) = self.clone_shape().partial.and_then(|partial| partial.remote) else {
            return;
        };
        if wanted.is_empty() {
            return;
        }
        let Ok(root) = self.repository_root() else {
            return;
        };
        let missing = self.missing(&root, tree, wanted);
        if missing.is_empty() {
            return;
        }
        let input: String = missing.iter().map(|object| format!("{object}\n")).collect();
        let what = format!(
            "fetching {} {} of {} from {remote}: this is a partial clone",
            missing.len(),
            if missing.len() == 1 { "file" } else { "files" },
            super::short(tree)
        );
        // Best effort: a fetch that fails, or that the gate refuses, leaves each file to be fetched as it's read.
        let Ok(permit) = crate::network::allow(self, crate::network::Basis::PartialClone, what) else {
            return;
        };
        let _ = crate::network::fetch_into(
            self,
            &permit,
            &root,
            &["-c", "fetch.negotiationAlgorithm=noop"],
            &[
                "--quiet",
                "--no-tags",
                "--no-write-fetch-head",
                "--recurse-submodules=no",
                "--filter=blob:none",
                "--stdin",
                &remote,
            ],
            Some(input.as_bytes()),
            PREFETCH_TIMEOUT_MS,
        );
    }

    /// The blobs among `wanted` that `tree` holds and the clone lacks, listed without fetching any.
    fn missing<'a>(&self, root: &Path, tree: &str, wanted: &BTreeSet<&'a str>) -> Vec<&'a str> {
        #[expect(
            clippy::disallowed_methods,
            reason = "best effort: a listing that fails leaves each file to be fetched as it's read, as before"
        )]
        let listed = self
            .git(
                root,
                &["rev-list", "--objects", "--no-object-names", "--missing=print", tree],
                None,
                MAX_LISTING_BYTES,
            )
            .unwrap_or_default();
        let listed = String::from_utf8_lossy(&listed);
        let absent: BTreeSet<&str> = listed.lines().filter_map(|line| line.strip_prefix('?')).collect();
        wanted.iter().copied().filter(|object| absent.contains(object)).collect()
    }
}

#[cfg(test)]
mod tests;
