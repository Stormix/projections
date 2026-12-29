//! Extraction documents: an extractor's output normalized, with the
//! definition's correspondence applied, digested, and with provenance saying
//! where and how it ran.

use std::{
    collections::BTreeSet,
    path::{Path, PathBuf},
};

use anyhow::{Context, Result};
use serde_json::{Value, json};

use super::{
    Runner,
    extract::{determinism, effective_scope},
    placement::Placement,
    revision::Revision,
    utc_now,
};
use crate::{artifact, engine};

/// The release recorded as a built-in extractor's (`provenance.extractor.release`): the package version, which the
/// extraction cache's key holds too, so a development build between releases records the release it was cut from and
/// its cached extractions agree with its fresh ones.
const RELEASE: &str = env!("CARGO_PKG_VERSION");

/// Where an extraction document's extraction came from.
pub(super) enum Origin<'a> {
    /// An extractor the runner ran.
    Ran(&'a Placement),
    /// Extractor output supplied in a file; nothing ran.
    Supplied(&'a Path),
}

impl Runner {
    /// The validated `projections.extraction` document for an extractor's
    /// decoded output: normalized, with the definition's correspondence
    /// applied, digested and with provenance. `supplied` names the file the
    /// output came from when no extractor ran.
    pub(super) fn extraction_document(
        &self,
        examined: &Revision,
        program: &Revision,
        definition: &Value,
        definition_digest: String,
        extraction: Value,
        origin: Origin<'_>,
    ) -> Result<Value> {
        let (supplied, placement) = match origin {
            Origin::Ran(placement) => (None, Some(placement)),
            Origin::Supplied(path) => (Some(path), None),
        };
        let id = definition["id"].as_str().context("Missing projection ID")?;
        let mut extraction = engine("normalize", json!({"extraction":extraction}))?;
        if let Some(aliases) = definition["correspondence"].as_object() {
            apply_correspondence(&mut extraction, aliases)?;
            extraction = engine("normalize", json!({"extraction":extraction}))?;
        }
        let digest = engine("canonicalize", json!({"extraction":extraction}))?["digest"].clone();
        let roots: Vec<&Path> = match placement {
            Some(placement) => placement
                .root
                .iter()
                .chain([&placement.cwd])
                .chain(&placement.checkout)
                .map(PathBuf::as_path)
                .collect(),
            None => [examined.directory(), program.directory()].into_iter().flatten().collect(),
        };
        self.ensure_portable(&extraction, roots)?;
        let mut limitations = vec![json!(if self.isolation.is_some() {
            "Explicit immutable container isolation: read-only revision/root, no network, dropped capabilities and bounded resources. The container engine remains a trusted host dependency."
        } else {
            "Local execution is not a sandbox; network and reproducibility declarations are descriptive, not enforcement."
        })];
        limitations.push(json!("External toolchains are not installed or pinned automatically."));
        if let Some(placement) = placement {
            limitations.extend(placement.limitations.iter().map(|text| json!(text)));
        }
        let mut document = json!({"format":"projections.extraction","version":0,
            "projection":{"id":id,"title":definition["title"].as_str().unwrap_or(id),"renderer":definition["renderer"]},
            "extraction":extraction,"digest":digest,"provenance":{"revision":examined.repository,
            "extractor":{"id":artifact::extractor_id(definition),"version":super::cache_key::identity_version(definition)},
            "definition":artifact::recorded_definition(definition),"definitionDigest":definition_digest,
            "reproducibility":if self.isolation.is_some(){"pinned-toolchain"}else{"local"},
            "toolchain":if let Some((engine,image))=&self.isolation{json!({"containerEngine":engine,"containerImage":image})}else{json!({"projections":crate::VERSION})},
            "limitations":limitations}});
        if let Some(placement) = placement {
            document["provenance"]["execution"] = self.execution(definition, placement)?;
            self.record_producer(&mut document["provenance"], examined, definition)?;
        }
        if let Some(path) = supplied {
            document["provenance"]["reproducibility"] = json!("unknown");
            // By its name alone: a saved document holds no path of the machine that made it.
            document["provenance"]["limitations"] = json!([format!(
                "Supplied as extractor output in {}; no extractor ran, so the revision names only the definition's.",
                crate::render::file_name(path)
            )]);
        }
        for limitation in examined.skipped_limitations(super::effective_scope(definition).as_deref()) {
            document["provenance"]["limitations"]
                .as_array_mut()
                .expect("limitations")
                .push(json!(limitation));
        }
        artifact::validate_extraction(&document)
    }

    /// What produced an extraction the runner ran, beyond its definition: the
    /// release that ran a built-in extractor (`extractor.release`) and the
    /// configuration files at the examined revision (`configuration`). An
    /// extraction supplied from a file records neither, since nothing here ran
    /// it: its producer is unknown. A cached extraction is recorded again on
    /// reuse: the cache's key pins the package version (so the release), but
    /// not the configuration files, which a scope can leave out of what it
    /// covers, nor the definition's `configuration`.
    pub(super) fn record_producer(&self, provenance: &mut Value, examined: &Revision, definition: &Value) -> Result<()> {
        // A built-in's release, a scripted one's too: the CLI is what produced it.
        if crate::extractors::builtin(definition).is_some() {
            provenance["extractor"]["release"] = json!(RELEASE);
        }
        provenance["configuration"] = self.configuration_record(examined, definition)?;
        Ok(())
    }

    /// Where and how the extractor ran (`provenance.execution`).
    fn execution(&self, definition: &Value, placement: &Placement) -> Result<Value> {
        let mut execution = json!({"source": placement.source, "fidelity": placement.fidelity,
            "determinism": determinism(definition).as_str(),
            "environment": self.fingerprint(definition)?, "at": utc_now()});
        if let Some(tree) = &placement.tree {
            execution["tree"] = json!(tree);
        }
        if let Some(strategy) = placement.strategy {
            execution["strategy"] = json!(strategy);
        }
        if !placement.prepared.is_empty() {
            execution["prepared"] = json!(placement.prepared);
        }
        if let Some(scope) = effective_scope(definition) {
            execution["scope"] = json!(scope);
        }
        if !placement.build_outputs.is_empty() {
            execution["buildOutputs"] = json!(placement.build_outputs);
        }
        Ok(execution)
    }
}

/// Adds the definition's correspondence to each aliased item's `previousIds`,
/// and records those claims in the extraction's `correspondence`, which
/// comparators match before the item's other claims. The correspondence spans
/// the project's history, so one revision may have only the current ID, only a
/// previous one, both or neither: an entry applies to the items this revision
/// has and claims only previous IDs it no longer has, and the comparison pairs
/// a claim only when the other revision has the previous ID. The claims the
/// extractor wrote stay, so an entry that matches nothing never takes away the
/// claims that would; the definition's rank first. The definition decides the
/// whole `correspondence`, replacing any the extractor wrote.
fn apply_correspondence(extraction: &mut Value, aliases: &serde_json::Map<String, Value>) -> Result<()> {
    let mut current = BTreeSet::new();
    for collection in ["entities", "relationships"] {
        for item in extraction[collection].as_array().context("Invalid extraction items")? {
            current.insert(item["id"].as_str().context("Missing item ID")?.to_owned());
        }
    }
    let mut configured = serde_json::Map::new();
    for collection in ["entities", "relationships"] {
        for item in extraction[collection].as_array_mut().context("Invalid extraction items")? {
            let item_id = item["id"].as_str().context("Missing item ID")?.to_owned();
            let Some(previous) = aliases.get(&item_id) else {
                continue;
            };
            let previous: Vec<Value> = previous
                .as_array()
                .context("Invalid correspondence aliases")?
                .iter()
                .filter(|id| id.as_str().is_none_or(|id| !current.contains(id)))
                .cloned()
                .collect();
            if previous.is_empty() {
                continue;
            }
            let mut claims = item["previousIds"].as_array().cloned().unwrap_or_default();
            for id in &previous {
                if !claims.contains(id) {
                    claims.push(id.clone());
                }
            }
            item["previousIds"] = Value::Array(claims);
            configured.insert(item_id, Value::Array(previous));
        }
    }
    let fields = extraction.as_object_mut().context("Invalid extraction")?;
    if configured.is_empty() {
        fields.remove("correspondence");
    } else {
        fields.insert("correspondence".to_owned(), Value::Object(configured));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::apply_correspondence;
    use serde_json::{Value, json};

    fn entity(id: &str) -> Value {
        json!({"id": id, "kind": "package", "label": id})
    }

    /// The extraction after applying `{"new": ["old"]}` to one with `ids`.
    fn applied(ids: &[&str]) -> Value {
        let mut extraction = json!({"entities": ids.iter().map(|id| entity(id)).collect::<Vec<_>>(), "relationships": []});
        let aliases = json!({"new": ["old"]});
        apply_correspondence(&mut extraction, aliases.as_object().unwrap()).unwrap();
        extraction
    }

    #[test]
    fn a_revision_before_the_rename_has_only_the_previous_id() {
        assert_eq!(applied(&["old", "other"])["entities"], json!([entity("old"), entity("other")]));
    }

    #[test]
    fn a_revision_after_the_rename_claims_and_records_the_previous_id() {
        let extraction = applied(&["new"]);
        assert_eq!(extraction["entities"][0]["previousIds"], json!(["old"]));
        assert_eq!(extraction["correspondence"], json!({"new": ["old"]}));
    }

    #[test]
    fn a_revision_with_both_ids_claims_nothing() {
        assert_eq!(applied(&["new", "old"])["entities"], json!([entity("new"), entity("old")]));
    }

    #[test]
    fn a_revision_with_neither_id_is_unchanged() {
        assert_eq!(applied(&["other"])["entities"], json!([entity("other")]));
    }

    #[test]
    fn an_entry_adds_to_the_extractor_s_previous_ids() {
        // workspace-dependencies has a package claim the IDs it would have beside other copies: when the configured
        // previous ID matches nothing, those still pair the copy with itself.
        let mut extraction = json!({"entities": [entity("new")], "relationships": []});
        extraction["entities"][0]["previousIds"] = json!(["new@1", "new@1.0.0"]);
        let aliases = json!({"new": ["old", "new@1"]});
        apply_correspondence(&mut extraction, aliases.as_object().unwrap()).unwrap();
        assert_eq!(extraction["entities"][0]["previousIds"], json!(["new@1", "new@1.0.0", "old"]));
        assert_eq!(extraction["correspondence"], json!({"new": ["old", "new@1"]}));
    }

    #[test]
    fn an_entry_whose_previous_ids_the_revision_has_leaves_the_extractor_s_and_records_nothing() {
        let mut extraction = json!({"entities": [entity("new"), entity("old")], "relationships": [], "correspondence": {"x": ["y"]}});
        extraction["entities"][0]["previousIds"] = json!(["new@1", "new@1.0.0"]);
        let aliases = json!({"new": ["old"]});
        apply_correspondence(&mut extraction, aliases.as_object().unwrap()).unwrap();
        assert_eq!(extraction["entities"][0]["previousIds"], json!(["new@1", "new@1.0.0"]));
        assert_eq!(extraction.get("correspondence"), None);
    }

    #[test]
    fn only_previous_ids_the_revision_lacks_are_claimed() {
        let mut extraction = json!({"entities": [entity("new"), entity("older")], "relationships": []});
        let aliases = json!({"new": ["old", "older"]});
        apply_correspondence(&mut extraction, aliases.as_object().unwrap()).unwrap();
        assert_eq!(extraction["entities"][0]["previousIds"], json!(["old"]));
    }
}
