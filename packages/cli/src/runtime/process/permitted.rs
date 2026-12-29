//! Starting a command that reaches the network, which only the network gate may ([`crate::network`]).

use std::{collections::BTreeMap, path::Path};

use anyhow::Result;

use super::{Bounds, ProcessOutput, Runner};

impl Runner {
    /// [`Runner::run_argv`] for a command that reaches the network, which the gate allowed ([`crate::network`]). Its
    /// program (the GitHub CLI, Git's fetch) is the runner's own: found as without trust whatever the run's trust, and on
    /// Windows only as its `.exe` ([`Bounds::own`]).
    pub(crate) fn run_permitted(
        &self,
        _permit: &crate::network::Permit,
        argv: &[String],
        cwd: &Path,
        input: Option<&str>,
        timeout_ms: u64,
        environment: &BTreeMap<String, String>,
    ) -> Result<ProcessOutput> {
        let bounds = Bounds {
            own: true,
            ..Bounds::stdout(8 * 1024 * 1024)
        };
        self.run_bounded(argv, cwd, input, timeout_ms, environment, &bounds)
    }

    /// [`Runner::git`] for a command that reaches a remote, which the gate allowed ([`crate::network`]), with
    /// `timeout_ms` rather than [`GIT_TIMEOUT_MS`](super::GIT_TIMEOUT_MS) and at most 1 MiB of output.
    pub(crate) fn git_permitted(
        &self,
        permit: &crate::network::Permit,
        root: &Path,
        args: &[&str],
        input: Option<&[u8]>,
        timeout_ms: u64,
    ) -> Result<Vec<u8>> {
        self.git_supervised(root, args, input, 1024 * 1024, &[], timeout_ms, Some(permit))
    }
}

#[cfg(test)]
#[path = "permitted_tests.rs"]
mod tests;
