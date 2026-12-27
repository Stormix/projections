//! Why a commit whose lockfiles differ from the working tree's borrowed the working tree's Node packages rather than
//! installing its own, or why it couldn't run at all, and what to do about it.

use super::revision::named_paths;

/// Why a commit whose lockfiles differ from the working tree's didn't get its own Node packages installed.
#[derive(Clone, Copy)]
pub(super) enum NotInstalled<'a> {
    /// Installing them failed, for this reason.
    Failed(&'a str),
    /// The network gate refused the install ([`crate::network`]).
    Refused(crate::network::Refusal),
    /// An untrusted run doesn't install them, though a trusted one with remote use could.
    Untrusted,
    /// Nothing declares how: its extractor doesn't read them, and the repository declares no prepare steps.
    Undeclared,
    /// The extractor is held fixed (`--hold-extractor`): the working tree's packages, and the extractor they hold.
    Held,
}

impl NotInstalled<'_> {
    /// What to do so a workspace installs the commit's own, leading into where to declare prepare steps.
    pub(super) fn remedy(self) -> &'static str {
        match self {
            Self::Refused(crate::network::Refusal::Offline) => {
                "Installing this commit's own Node packages needs the network, which --offline turns off. Run without it, with --remote, or declare prepare steps in"
            }
            Self::Refused(crate::network::Refusal::NotRemote) => {
                "Pass --remote to install this commit's own Node packages with scripts disabled (they may download from your registry), or declare prepare steps in"
            }
            Self::Untrusted => {
                "Pass --trust and --remote to install this commit's own Node packages with scripts disabled, or declare prepare steps in"
            }
            Self::Held => {
                "Run without --hold-extractor, with --trust and --remote, to install this commit's own, or declare prepare steps in"
            }
            Self::Failed(_) | Self::Undeclared => "Declare prepare steps in",
        }
    }
}

/// What a failed run says it borrowed (see [`super::placement::Placement`]'s `borrowed`): the working tree's installed packages, for a
/// commit whose lockfiles (`differing`) differ from them, and why its own weren't installed. `None` when they match.
pub(super) fn borrowed_note(differing: &[String], why: &NotInstalled<'_>) -> Option<String> {
    if differing.is_empty() {
        return None;
    }
    let lockfiles = named_paths(differing);
    let used = format!("This commit's lockfiles differ from the working tree's ({lockfiles}), and it used the working tree's packages");
    Some(match why {
        NotInstalled::Failed(reason) => format!(
            "This commit's lockfiles differ from the working tree's ({lockfiles}), and installing its own packages failed ({reason}), so it used the working tree's."
        ),
        NotInstalled::Refused(refusal) => format!("{used}: installing its own was refused, as {}.", refusal.reason()),
        NotInstalled::Untrusted => format!("{used}, as an untrusted run doesn't install its own: --trust and --remote install them."),
        NotInstalled::Held => format!("{used}, as --hold-extractor holds the extractor fixed."),
        NotInstalled::Undeclared => {
            format!("{used}: declare prepare steps in .github/projections/environment.json so a workspace installs its own.")
        }
    })
}

/// Why a trusted run couldn't install a commit's own Node packages, which needs the network the run doesn't allow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Blocked {
    /// Remote use is off: installing may download from the registry.
    NotRemote,
    /// `--offline`, and this package manager has no offline install.
    OfflineUnsupported(&'static str),
    /// `--offline`, and installing from the package manager's cache failed, for this reason.
    OfflineFailed(String),
}

/// A commit whose lockfiles differ from the working tree's, whose own Node packages a trusted run installs, couldn't
/// install them without the network the run doesn't allow. It fails rather than borrow the working tree's packages
/// ([decision 0040](../../../../.decisions/0040-no-surprise-network-use.md), docs/runner/network.md):
/// `--hold-extractor` borrows them instead, and says so.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallNeedsNetwork {
    /// The commit, short.
    pub commit: String,
    /// Its lockfiles that differ from the working tree's, named.
    pub lockfiles: String,
    pub cause: Blocked,
}

/// The other remedy every [`InstallNeedsNetwork`] names.
const HOLD: &str =
    "or pass --hold-extractor to run the working tree's installed packages, and the extractor they hold, over this commit's files";

impl InstallNeedsNetwork {
    /// What to do, in a line: allow the install, as its cause needs (`--remote`, and offline instead of `--offline`),
    /// or hold the extractor fixed.
    pub fn hint(&self) -> &'static str {
        match self.cause {
            Blocked::NotRemote => "Allow the install with --remote, or hold the extractor fixed with --hold-extractor.",
            Blocked::OfflineUnsupported(_) | Blocked::OfflineFailed(_) => {
                "Run with --remote instead of --offline to install them, or hold the extractor fixed with --hold-extractor."
            }
        }
    }
}

impl std::fmt::Display for InstallNeedsNetwork {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let Self { commit, lockfiles, cause } = self;
        let differ = format!("{commit}'s lockfiles differ from the working tree's ({lockfiles})");
        match cause {
            Blocked::NotRemote => write!(
                formatter,
                "{differ}, and installing its own Node packages may download from your registry, which only --remote allows. Pass --remote to install them with scripts disabled, {HOLD}"
            ),
            Blocked::OfflineUnsupported(tool) => write!(
                formatter,
                "{differ}, and {tool} has no offline install, while --offline turns the network off. Run with --remote instead of --offline to install its own Node packages, {HOLD}"
            ),
            Blocked::OfflineFailed(reason) => write!(
                formatter,
                "{differ}, and installing its own Node packages offline, from the package manager's cache, failed ({reason}), while --offline turns the network off. Run with --remote instead of --offline to install them, {HOLD}"
            ),
        }
    }
}

impl std::error::Error for InstallNeedsNetwork {}

/// Makes `install`'s steps install offline, from each package manager's cache, for a run that is offline: `Err` with
/// the package manager that has none (bun), when a step that will run needs it (the first due one, by `keys` and the
/// runs `records` holds, and every step after it). Yarn Berry has no flag for it, and installs offline with the
/// `YARN_ENABLE_OFFLINE_MODE` an offline run's prepare steps get ([`crate::network::declared`]).
pub(super) fn offline(
    install: &mut super::install::Install,
    keys: &std::collections::BTreeMap<String, String>,
    records: &crate::environment::Records,
) -> Result<(), &'static str> {
    let recorded = records.load();
    let due = |step: &&crate::environment::Step| !crate::environment::current(&recorded["steps"][&step.id], &keys[&step.id]);
    let tool = |step: &crate::environment::Step| {
        std::path::Path::new(&step.run[0])
            .file_stem()
            .map(|stem| stem.to_string_lossy().to_ascii_lowercase())
    };
    if install
        .environment
        .prepare
        .iter()
        .skip_while(|step| !due(step))
        .any(|step| tool(step).as_deref() == Some("bun"))
    {
        return Err("bun");
    }
    // npm, pnpm and Yarn 1 prefer their cache (`--prefer-offline`), and take `--offline` in its place. Yarn Berry's
    // command has no such flag, and is left as it is.
    for step in &mut install.environment.prepare {
        for argument in &mut step.run {
            if argument == "--prefer-offline" {
                "--offline".clone_into(argument);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{Blocked, InstallNeedsNetwork};

    #[test]
    fn the_hint_is_the_remedy_its_cause_needs() {
        let blocked = |cause: Blocked| InstallNeedsNetwork {
            commit: "abc1234".into(),
            lockfiles: "package-lock.json".into(),
            cause,
        };
        assert!(blocked(Blocked::NotRemote).hint().starts_with("Allow the install with --remote"));
        for cause in [Blocked::OfflineUnsupported("bun"), Blocked::OfflineFailed("no cache".into())] {
            assert!(blocked(cause).hint().contains("--remote instead of --offline"));
        }
    }
}
