//! The persistent extraction cache's key: every part an extraction must match
//! to be reused, and who made it.

use std::collections::BTreeMap;

use anyhow::Result;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

/// The key's format, raised whenever its parts change so that no entry keyed
/// the old way is read as keyed the new way. 2: keys name the build's reported
/// version and the extractor's identity version. A part a key names only when
/// it has one (a nested project, the executables) needs no new format: a key
/// without it means what it always did.
const KEY_FORMAT: u32 = 2;

/// The extractor identity version recorded for a custom program, which has none.
const UNVERSIONED: &str = "unversioned";

/// What made an extraction: the Projections build and the version of the
/// extractor's identity. An extraction is reused only by the same producer: a
/// build that writes item IDs differently, or that differs in anything else,
/// must extract again rather than serve another build's result.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Producer<'a> {
    /// The version this build reports (`projections --version`, [`crate::VERSION`]),
    /// never the crate's version: a development build's names its commit
    /// (`0.4.1-dev.32a7fdf`), so it shares no entry with the release it follows
    /// (`0.4.0`) or with a build of another commit.
    pub projections: &'a str,
    /// The extractor's identity version
    /// ([`projections_extractor_catalog::identity_version`]), or `unversioned`
    /// for a custom program.
    pub extractor: &'a str,
}

impl Producer<'static> {
    /// This build, extracting `definition`.
    pub fn of(definition: &Value) -> Self {
        Self {
            projections: crate::VERSION,
            extractor: identity_version(definition),
        }
    }
}

impl Producer<'_> {
    /// Whether `document`, an extraction, records this producer: its
    /// extractor identity version and, where it names one (a run without
    /// container isolation), its Projections version.
    pub fn made(&self, document: &Value) -> bool {
        let provenance = &document["provenance"];
        let projections = &provenance["toolchain"]["projections"];
        provenance["extractor"]["version"] == self.extractor && (projections.is_null() || *projections == self.projections)
    }
}

/// A definition's extractor identity version: a built-in's from the catalog,
/// `unversioned` for a custom program.
pub fn identity_version(definition: &Value) -> &'static str {
    crate::extractors::builtin(definition).map_or(UNVERSIONED, projections_extractor_catalog::identity_version)
}

/// Every part of an extraction's persistent cache key. Two extractions share
/// a key only when all of them match.
pub struct KeyParts<'a> {
    /// Who makes the extraction.
    pub producer: Producer<'a>,
    /// The definition's digest.
    pub definition_digest: &'a str,
    /// The examined tree: the whole tree, or the scope's identity when the
    /// scope is enforced or verified.
    pub tree: &'a str,
    /// The definition revision's tree, when a custom program comes from another revision.
    pub program: Option<&'a str>,
    /// Whether the extractor reads files only (`files`) or a checkout.
    pub files_only: bool,
    /// The environment of an extraction that isn't pure: its fingerprint and dependencies.
    pub environment: Option<Value>,
    /// The container engine and image, when isolated.
    pub isolation: Option<String>,
    /// A nested project's prefix, empty for the repository's own.
    pub project: &'a str,
    /// The executables the extractor runs from an absolute path (a prebuilt helper), each with
    /// its file's identity: replacing one at the same path changes the extraction.
    pub executables: BTreeMap<String, Value>,
}

/// The persistent cache key: `parts`, hashed.
pub fn cache_key(parts: &KeyParts) -> Result<String> {
    let mut key = json!({
        "version": KEY_FORMAT,
        "projections": parts.producer.projections,
        "extractorVersion": parts.producer.extractor,
        "definitionDigest": parts.definition_digest,
        "tree": parts.tree,
        "program": parts.program,
        "access": if parts.files_only { "files" } else { "checkout" },
        "environment": parts.environment,
        "isolation": parts.isolation,
    });
    // The digest covers the project too; a nested project's key names it as well.
    if !parts.project.is_empty() {
        key["project"] = json!(parts.project);
    }
    if !parts.executables.is_empty() {
        key["executables"] = json!(parts.executables);
    }
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(&key)?)))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(producer: Producer) -> String {
        cache_key(&KeyParts {
            producer,
            definition_digest: "sha256:definition",
            tree: "tree",
            program: None,
            files_only: false,
            environment: Some(json!(["sha256:environment", null])),
            isolation: None,
            project: "",
            executables: BTreeMap::new(),
        })
        .unwrap()
    }

    const RELEASE: Producer = Producer {
        projections: "0.4.0",
        extractor: "1",
    };

    #[test]
    fn another_projections_build_or_identity_version_is_another_key() {
        assert_eq!(key(RELEASE), key(RELEASE));
        // A development build after the release, the case a trial found sharing the release's entries.
        let development = Producer {
            projections: "0.4.1-dev.32a7fdf",
            ..RELEASE
        };
        assert_ne!(key(RELEASE), key(development));
        let reidentified = Producer { extractor: "2", ..RELEASE };
        assert_ne!(key(RELEASE), key(reidentified));
    }

    #[test]
    fn this_build_is_keyed_by_the_version_it_reports() {
        let producer = Producer::of(&json!({"extractor": "nestjs-di"}));
        assert_eq!(producer.projections, crate::VERSION);
        assert_eq!(producer.extractor, projections_extractor_catalog::identity_version("nestjs-di"));
        assert_eq!(Producer::of(&json!({"extractor": {"command": ["x"]}})).extractor, UNVERSIONED);
    }

    #[test]
    fn an_extraction_made_by_another_producer_is_not_this_ones() {
        let made = |projections: Value, extractor: &str| json!({"provenance": {"extractor": {"version": extractor}, "toolchain": {"projections": projections}}});
        assert!(RELEASE.made(&made(json!("0.4.0"), "1")));
        assert!(!RELEASE.made(&made(json!("0.4.1-dev.32a7fdf"), "1")));
        assert!(!RELEASE.made(&made(json!("0.4.0"), "2")));
        // An isolated run records its container instead of the Projections version; its key names the version.
        let isolated = json!({"provenance": {"extractor": {"version": "1"}, "toolchain": {"containerImage": "image"}}});
        assert!(RELEASE.made(&isolated));
    }
}
