//! What a proposal needs before it can extract, beside what its own discovery found (a configuration to set, a
//! build or environment to prepare). Each detector finds the needs of one concern, from the candidate's definition and
//! the checkout, and [`find`] adds them to each candidate's `needs`:
//!
//! - [`toolchains`]: a toolchain or program this machine lacks (`install`).
//! - [`network`]: a download the extraction makes, which fails offline (`network`).
//! - [`lockfiles`]: a lockfile newer than its extractor reads (`install`), or an ambiguous package manager
//!   (`configuration`).

use serde_json::{Value, json};
use std::path::Path;

mod lockfiles;
mod network;
mod toolchains;

/// What a need asks for, as `cli/explore`'s `need` names it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Kind {
    /// A choice to set in the definition or its project.
    Configuration,
    /// A program to install on this machine.
    Install,
    /// Network access while it extracts: offline, it fails.
    Network,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Configuration => "configuration",
            Kind::Install => "install",
            Kind::Network => "network",
        }
    }
}

/// One need a detector found.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct Need {
    pub kind: Kind,
    pub message: String,
    pub blocking: bool,
}

impl Need {
    pub fn new(kind: Kind, message: impl Into<String>) -> Self {
        Self {
            kind,
            message: message.into(),
            blocking: false,
        }
    }

    fn json(&self) -> Value {
        let mut need = json!({"kind": self.kind.name(), "message": self.message});
        if self.blocking {
            need["blocking"] = json!(true);
        }
        need
    }
}

/// A need detector: what a candidate of the checkout at `root`, whose files (relative to the project, as extraction lists
/// the working tree's) are `files`, needs.
type Detector = fn(&Path, &[String], &Value) -> Vec<Need>;

/// The detectors [`find`] runs, as the module documentation lists them.
const DETECTORS: &[Detector] = &[toolchains::detect, network::detect, lockfiles::detect];

/// Adds what each of [`DETECTORS`] finds a candidate needs to its `needs`.
pub(super) fn find(root: &Path, files: &[String], candidates: &mut [Value]) {
    for candidate in candidates {
        let found: Vec<Need> = DETECTORS.iter().flat_map(|detect| detect(root, files, candidate)).collect();
        if found.is_empty() {
            continue;
        }
        if !candidate["needs"].is_array() {
            candidate["needs"] = json!([]);
        }
        let needs = candidate["needs"].as_array_mut().expect("needs is an array");
        needs.extend(found.iter().map(Need::json));
    }
}

/// Why a candidate needs `--trust`, for the list: the prepare steps it runs, or its extractor's running repository code.
pub(super) fn trust_note(candidate: &Value) -> Option<String> {
    match candidate["prepares"].as_array() {
        Some(steps) => Some(format!(
            "runs the environment's prepare steps ({}), which run repository code: --trust",
            steps.iter().filter_map(Value::as_str).collect::<Vec<_>>().join(", ")
        )),
        None => (candidate["requiresTrust"] == true).then(|| "runs repository code: --trust".to_owned()),
    }
}
