//! What an extractor reaches over the network once `--trust` lets it run: declared, not gated ([no surprise network
//! use](../../../../docs/design/proposals/network.md), rule 2). A built-in declares it for its inputs
//! ([`projections_extractor_sdk::Network`]); a custom extractor, or a built-in that runs the definition's own command,
//! with the definition's `execution.network`. The runner shows it, refuses a live service the definition doesn't name,
//! and, offline, runs the tools with [`projections_extractor_sdk::OFFLINE_VARIABLES`] or refuses those with no
//! offline mode.

use std::collections::BTreeMap;

use anyhow::{Result, bail};
use projections_extractor_sdk::{Network, NetworkKind, OFFLINE_VARIABLES, Offline};
use serde_json::Value;

use crate::runtime::Runner;

/// Whether `definition` says itself that its extractor uses the network (`execution.network: true`).
fn named(definition: &Value) -> bool {
    definition["execution"]["network"] == true
}

/// The definition's ID, for messages.
fn id(definition: &Value) -> &str {
    definition["id"].as_str().unwrap_or("this projection")
}

/// Fails when `definition`'s built-in asks a live service with its inputs and the definition doesn't say so with
/// `execution.network: true`, so the repository says so in review.
pub fn require_named(definition: &Value) -> Result<()> {
    let Some(need) = crate::extractors::network(definition) else {
        return Ok(());
    };
    if need.kind == NetworkKind::LiveService && !named(definition) {
        bail!(
            "{} asks {}, a live service, which its definition must say: add \"network\": true to its \"execution\"{}",
            id(definition),
            need.reaches,
            instead(need).map(|instead| format!(", or {instead}")).unwrap_or_default()
        );
    }
    Ok(())
}

/// What to do instead of reaching the network, when the need's tools have no offline mode and there is something.
fn instead(need: Network) -> Option<&'static str> {
    match need.offline {
        Offline::Unavailable(instead) => instead,
        Offline::Supported => None,
    }
}

/// Whether `runner` is offline: `--offline`, `PROJECTIONS_OFFLINE` or the configuration's `"network": "off"`.
pub fn offline(runner: &Runner) -> bool {
    super::refusal(runner, super::Basis::PartialClone).is_some()
}

/// Whether a command with `runner` runs offline as configured, whatever network policy the runner itself was given:
/// `--offline`, `PROJECTIONS_OFFLINE` or the configuration's `"network": "off"`.
pub fn configured_offline(runner: &Runner) -> bool {
    runner.configured_network(super::Remote::Off, false).offline || super::offline()
}

/// Fails when `runner` is offline and `definition`'s extractor can't run without the network: the definition says it
/// uses it, or its built-in's tools reach it with no offline mode.
pub fn refuse_offline(runner: &Runner, definition: &Value) -> Result<()> {
    if !offline(runner) {
        return Ok(());
    }
    if named(definition) {
        bail!(
            "Not running {}: its definition says it uses the network (execution.network), which --offline turns off",
            id(definition)
        );
    }
    if let Some(need) = crate::extractors::network(definition)
        && let Offline::Unavailable(instead) = need.offline
    {
        bail!(
            "Not running {}: its tools reach {}, which --offline turns off, and have no offline mode{}",
            id(definition),
            need.reaches,
            instead.map(|instead| format!(": {instead}")).unwrap_or_default()
        );
    }
    Ok(())
}

/// Whether the repository at `root` is offline for what runs there without a runner (a renderer build): `--offline`,
/// `PROJECTIONS_OFFLINE`, or the configuration's `"network": "off"` for it.
pub fn offline_in(root: &std::path::Path) -> bool {
    super::offline()
        || crate::workspaces::config()
            .ok()
            .and_then(|config| crate::workspaces::setting(&config, root, "network"))
            == Some(serde_json::json!("off"))
}

/// [`OFFLINE_VARIABLES`], as a command's environment takes them.
pub fn offline_variables() -> impl Iterator<Item = (String, String)> {
    OFFLINE_VARIABLES
        .iter()
        .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
}

/// Adds [`OFFLINE_VARIABLES`] to `environment` when `runner` is offline, so the tools a run starts download nothing
/// where they can help it: an extractor's, a prepare step's, a renderer build's.
pub fn add_offline_variables(runner: &Runner, environment: &mut BTreeMap<String, String>) {
    if offline(runner) {
        environment.extend(offline_variables());
    }
}

/// The request's `capabilities.network`: whether the extractor may use the network, which it may when it declares a
/// need (or its definition does) and `runner` isn't offline. A need met only with remote use
/// ([`Network::remote_only`]) needs `--remote` (or the configuration's `remote`) too, unless the definition says it
/// uses the network. In a container, which has none, only what the definition says, which the container refuses.
pub fn allowed(runner: &Runner, definition: &Value, container: bool) -> bool {
    if container {
        return named(definition);
    }
    let declared = crate::extractors::network(definition).is_some_and(|need| !need.remote_only || runner.network().remote);
    !offline(runner) && (named(definition) || declared)
}

/// What `definition`'s extractor reaches over the network, for `explore`, `doctor` and hosts to show: "may download
/// from the crates registry (cargo metadata)", or none.
pub fn describe(definition: &Value) -> Option<String> {
    let need = crate::extractors::network(definition);
    // A need the default leaves out says what turns it on.
    let remote = match need {
        Some(Network { remote_only: true, .. }) if !named(definition) => " only with --remote",
        _ => "",
    };
    let described = match need {
        Some(Network {
            kind: NetworkKind::Registry,
            reaches,
            ..
        }) => Some(format!("may download from {reaches}")),
        Some(Network {
            kind: NetworkKind::LiveService,
            reaches,
            ..
        }) => Some(format!("asks {reaches}, a live service")),
        Some(Network {
            kind: NetworkKind::Application,
            reaches,
            ..
        }) => Some(format!("reaches {reaches}")),
        None if named(definition) => Some("uses the network, as its definition says (execution.network)".to_owned()),
        None => None,
    };
    described.map(|described| format!("{described}{remote}"))
}

/// What `definition`'s extractor reaches over the network and what `--offline` does about it, in a sentence for
/// `explore` and `doctor`: "Its extractor may download from the crates registry (cargo metadata); --offline runs its
/// tools offline".
pub fn summary(definition: &Value) -> Option<String> {
    let described = describe(definition)?;
    let offline = match crate::extractors::network(definition).map(|need| need.offline) {
        _ if named(definition) => "--offline refuses it".to_owned(),
        Some(Offline::Supported) => "--offline runs its tools offline".to_owned(),
        Some(Offline::Unavailable(Some(instead))) => format!("--offline refuses it: {instead}"),
        Some(Offline::Unavailable(None)) | None => "--offline refuses it".to_owned(),
    };
    Some(format!("Its extractor {described}; {offline}"))
}

#[cfg(test)]
mod tests;
