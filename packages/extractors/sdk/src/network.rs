//! What a built-in extractor's tools reach over the network, declared beside its trust: `--trust` lets tools run, and
//! says nothing about whether they download packages or ask a live service ([no surprise network
//! use](../../../../docs/design/proposals/network.md)). The runner shows the declaration, refuses a live service the
//! definition doesn't name, and, offline, runs the tools offline or refuses those that have no offline mode.

/// What an extractor's tools reach over the network with some inputs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Network {
    /// What they reach, as a noun phrase: `NuGet feeds (dotnet restore)`.
    pub reaches: &'static str,
    pub kind: NetworkKind,
    pub offline: Offline,
    /// Whether the tools reach it only when remote use is on (`--remote`, the configuration's `remote`, or a host's
    /// `projections.remote`), as for the runner's own installs, or the definition says it uses the network
    /// (`execution.network: true`): what they fetch is a step the project's own CI takes before it runs, not part of
    /// reading the revision, so the default leaves it out and [`crate::Context::network_allowed`] is false without one
    /// of those.
    pub remote_only: bool,
}

/// What kind of thing a tool reaches.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum NetworkKind {
    /// A package registry or a dependency's remote: what the project's own build would download too.
    Registry,
    /// A live service, which answers differently tomorrow and may need credentials: the definition must say so with
    /// `execution.network: true`.
    LiveService,
    /// Whatever services the application's configuration names, which starting it reaches, and may write to.
    Application,
}

/// How the tools run without the network.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Offline {
    /// They have an offline mode: the runner gives them [`OFFLINE_VARIABLES`], and the extractor runs them offline
    /// when [`crate::Context::network_allowed`] is false.
    Supported,
    /// They have none, so `--offline` refuses the extractor: with what to do instead, when there is something (`read a
    /// saved result with whatIfJsonPath`).
    Unavailable(Option<&'static str>),
}

impl Network {
    /// A registry the tools download from, which they can do without offline.
    pub const fn registry(reaches: &'static str) -> Self {
        Self {
            reaches,
            kind: NetworkKind::Registry,
            offline: Offline::Supported,
            remote_only: false,
        }
    }

    /// The same need, met only with remote use on or the definition saying it uses the network
    /// ([`Network::remote_only`]).
    pub const fn only_with_remote(self) -> Self {
        Self { remote_only: true, ..self }
    }

    /// The same need, with no offline mode: `instead` says what to do instead, if anything.
    pub const fn without_offline_mode(self, instead: Option<&'static str>) -> Self {
        Self {
            offline: Offline::Unavailable(instead),
            ..self
        }
    }
}

/// What to do instead of reaching the network, for an extractor whose `snapshot` input reads an extraction exported
/// beforehand: its [`Offline::Unavailable`] hint, which `--offline`'s refusal ends with.
pub const OFFLINE_FROM_SNAPSHOT: &str =
    "set inputs.snapshot to a previously exported extraction that each revision commits; reading it runs nothing";

/// The variables that turn ecosystem tools' downloads off, which the runner sets for every extractor, prepare step and
/// renderer build when it is offline, and which [`crate::Context::environment`] passes on to the tools an extractor
/// runs. Best effort outside a container: a tool that reads none of them still reaches the network.
pub const OFFLINE_VARIABLES: [(&str, &str); 11] = [
    ("CARGO_NET_OFFLINE", "true"),
    ("GOPROXY", "off"),
    // A module `GOPRIVATE` names would otherwise come straight from its repository.
    ("GONOPROXY", "none"),
    ("npm_config_offline", "true"),
    ("YARN_ENABLE_OFFLINE_MODE", "1"),
    // Corepack would otherwise download the package manager a project pins, before its own offline mode applies.
    ("COREPACK_ENABLE_NETWORK", "0"),
    ("PIP_NO_INDEX", "1"),
    ("UV_OFFLINE", "1"),
    ("COMPOSER_DISABLE_NETWORK", "1"),
    ("MAVEN_ARGS", "--offline"),
    ("GIT_NO_LAZY_FETCH", "1"),
];
