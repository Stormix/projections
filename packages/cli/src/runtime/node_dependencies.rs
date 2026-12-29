//! The Node packages a commit whose environment prepares nothing runs with: the working tree's, when its lockfiles
//! match or it can't have its own; its own, installed in its workspace with `--trust` and `--remote` (or from the
//! package manager's cache, offline); or none at all, failing, when it needs its own and the run's network use
//! doesn't allow the install ([`super::not_installed`], docs/runner/environments.md).

use std::path::{Path, PathBuf};

use anyhow::Result;
use serde_json::{Value, json};

use super::{
    Runner,
    not_installed::{Blocked, InstallNeedsNetwork, NotInstalled, borrowed_note},
    revision::{Revision, named_paths},
};

/// Where a commit's dependencies are, and what the run says about them.
#[derive(Default)]
pub(super) struct Dependencies {
    /// Where the project's dependencies are installed for this run: the workspace, or the working tree.
    pub(super) checkout: PathBuf,
    /// The install's prepare runs: `{id, key}`.
    pub(super) prepared: Vec<Value>,
    /// Installing them failed, so they were borrowed: the run isn't cached.
    pub(super) install_failed: bool,
    /// They aren't the commit's own, so the extraction is approximate.
    pub(super) approximate: bool,
    /// What the run borrowed, said with its failure.
    pub(super) borrowed: Option<String>,
    pub(super) limitations: Vec<String>,
}

impl Runner {
    /// The Node packages `examined` (commit `commit`, in the workspace or copy at `root`, whose prepare runs `records`
    /// keeps) runs `definition`'s extractor with, when its environment prepares nothing.
    #[expect(
        clippy::too_many_arguments,
        reason = "the workspace a placement leased, passed through rather than kept in a struct of its own"
    )]
    pub(super) fn node_dependencies(
        &self,
        examined: &Revision,
        definition: &Value,
        commit: &str,
        root: &Path,
        records: &crate::environment::Records,
        lease: Option<&crate::workspaces::Lease>,
        repository: &Path,
    ) -> Result<Dependencies> {
        let mut out = Dependencies::default();
        // Only the lockfiles that may pin what it reads: another's say nothing about this extraction.
        let differing = self.borrowed_lockfiles_for(examined, definition)?;
        let mut install = self.node_install(examined, definition, &differing);
        let held = self.holds_extractor();
        let mut checkout = repository.to_path_buf();
        let mut failure = None;
        let mut refused = None;
        // Why it couldn't install without the network the run doesn't allow, which fails the side.
        let mut blocked = None;
        let mut offline = false;
        if let Some(install) = install.as_mut().filter(|_| self.trust && !held) {
            let path = self.environment(&[])?.get("PATH").map(std::ffi::OsString::from);
            let keys = self.prepare_keys(examined, &install.environment)?;
            let due = install.due(&keys, records);
            // A missing package manager is said as such, whatever the network allows.
            // As each step's run, which is trusted, finds its package manager.
            let unavailable = install.unavailable(path.as_deref(), &keys, records);
            // Installing may download from the registry, so it needs remote use; a workspace that holds the
            // commit's install already needs nothing.
            refused = (due && unavailable.is_none())
                .then(|| crate::network::refusal(self, crate::network::Basis::Remote))
                .flatten();
            // Offline, it installs from the package manager's cache, if it has an offline install.
            if refused == Some(crate::network::Refusal::Offline) {
                refused = None;
                offline = true;
                blocked = super::not_installed::offline(install, &keys, records)
                    .err()
                    .map(Blocked::OfflineUnsupported);
            }
            if refused.is_some() || blocked.is_some() {
                // Refused, or no offline install: the side fails, below.
            } else if let Some(unavailable) = unavailable {
                // Nothing to run: say which tool is missing, once, rather than fail the same way each time.
                self.install_failed(super::InstallFailure {
                    commit: commit.to_owned(),
                    unavailable: Some(unavailable.clone()),
                    failure: unavailable.clone(),
                    said: Vec::new(),
                    log: None,
                });
                failure = Some(unavailable);
            } else {
                if due && !offline {
                    crate::network::allow(
                        self,
                        crate::network::Basis::Remote,
                        format!(
                            "installing {}'s Node packages with {} (they may download from your registry)",
                            super::short(commit),
                            install.commands()
                        ),
                    )?;
                }
                match crate::environment::prepare(
                    self,
                    root,
                    &install.environment,
                    &keys,
                    records,
                    &crate::environment::Options::default(),
                    &|event| self.progress(event),
                ) {
                    Ok(outcomes) => {
                        out.prepared = outcomes
                            .iter()
                            .map(|outcome| json!({"id": outcome["id"], "key": outcome["key"]}))
                            .collect();
                        install.record(examined, &outcomes, lease.map(|lease| &lease.records))?;
                        out.limitations.push(format!(
                            "The workspace installed this commit's own Node packages with scripts disabled ({}), because its lockfiles differ from the working tree's ({}).",
                            install.commands(),
                            named_paths(&install.differing)
                        ));
                        checkout = root.to_path_buf();
                    }
                    Err(error) => {
                        self.check_cancelled()?;
                        let (reported, reason) = super::InstallFailure::of(commit, &error);
                        if offline {
                            blocked = Some(Blocked::OfflineFailed(reason));
                        } else {
                            self.install_failed(reported);
                            failure = Some(reason);
                        }
                    }
                }
            }
        }
        if checkout == repository {
            if let Some(cause) = blocked.or((refused == Some(crate::network::Refusal::NotRemote)).then_some(Blocked::NotRemote)) {
                return Err(InstallNeedsNetwork {
                    commit: super::short(commit),
                    lockfiles: named_paths(&differing),
                    cause,
                }
                .into());
            }
            let why = match (&failure, refused) {
                _ if held && install.is_some() => NotInstalled::Held,
                (Some(reason), _) => NotInstalled::Failed(reason.as_str()),
                (None, Some(refusal)) => NotInstalled::Refused(refusal),
                (None, None) if install.is_some() && !self.trust => NotInstalled::Untrusted,
                (None, None) => NotInstalled::Undeclared,
            };
            out.borrowed = borrowed_note(&differing, &why);
            if let Some(reason) = &failure {
                out.approximate = true;
                out.install_failed = true;
                out.limitations.push(format!(
                    "Approximate: this commit's lockfiles differ from the working tree's ({}), and installing its own Node packages failed: {reason}. Dependencies were borrowed from the working tree instead.",
                    named_paths(&differing)
                ));
            } else if matches!(why, NotInstalled::Held) {
                out.approximate = true;
                out.limitations.push(format!(
                    "Approximate: the extractor was held fixed (--hold-extractor), so the working tree's installed packages, and the extractor they hold, ran over this commit's files, whose lockfiles differ from them ({}).",
                    named_paths(&differing)
                ));
            } else if !differing.is_empty() {
                out.approximate = true;
                let remedy = why.remedy();
                out.limitations.push(format!(
                    "Approximate: dependencies were borrowed from the working tree, whose lockfiles differ from this commit's ({}). {remedy} {} so a workspace installs this commit's own.",
                    named_paths(&differing),
                    ".github/projections/environment.json"
                ));
            } else {
                out.limitations
                    .push("Dependencies were borrowed from the working tree, whose lockfiles match this commit's.".into());
            }
        }
        out.checkout = checkout;
        Ok(out)
    }
}
