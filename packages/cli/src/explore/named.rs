//! Adopting a built-in extractor by name, though explore doesn't propose it
//! for this repository: `projections adopt repository-map`.

use super::{authored, candidate, requested};
use crate::{extractors, runtime::Runner};
use anyhow::Result;
use serde_json::{Value, json};
use std::path::Path;

/// The candidates `projections adopt` accepts for `ids`: explore's, plus,
/// for each of `ids` that names a built-in extractor explore doesn't propose
/// here (such as `repository-map`, which it never proposes), one from that
/// extractor's template. A named candidate counts as adopted only when a
/// definition has its ID, or uses its extractor to read the same file or
/// project ([`target`]).
pub fn adoptable(runner: &Runner, root: &Path, ids: &[String]) -> Result<Vec<Value>> {
    let mut candidates = requested(runner, root, ids)?;
    let authored = authored(runner, root)?;
    let named: Vec<&String> = ids
        .iter()
        .filter(|id| !candidates.iter().any(|candidate| candidate["id"] == id.as_str()))
        .collect();
    for descriptor in extractors::catalog()["extractors"].as_array().into_iter().flatten() {
        let id = descriptor["id"].as_str().unwrap_or_default();
        if !named.iter().any(|named| *named == id) {
            continue;
        }
        let template = descriptor["template"].clone();
        let basis = json!({"named": true, "count": 0, "examples": []});
        let mut named = candidate(descriptor, id, basis, None, template);
        named["adopted"] = adopted(&authored, id, id, &named["definition"]["inputs"]);
        candidates.push(named);
    }
    Ok(candidates)
}

/// Recounts each of `candidates` as adopted the same way, whichever proposal made it: when a definition has its ID,
/// or uses its extractor to read the same file or project ([`target`]). Explore, trials and adopt then agree.
pub(super) fn recount(candidates: &mut [Value], authored: &[Value]) {
    for candidate in candidates.iter_mut() {
        let (id, extractor) = (
            candidate["id"].as_str().unwrap_or_default().to_owned(),
            candidate["extractor"].as_str().unwrap_or_default().to_owned(),
        );
        candidate["adopted"] = adopted_or_same_api(authored, &id, &extractor, candidate);
    }
}

/// [`adopted`], or, for a candidate standing for other documents of the same API (`basis.sameApi`), the definition
/// that reads one of them: a definition already reading the generated document adopts the source explore proposes.
fn adopted_or_same_api(authored: &[Value], id: &str, extractor: &str, candidate: &Value) -> Value {
    let inputs = &candidate["definition"]["inputs"];
    let found = adopted(authored, id, extractor, inputs);
    let Some(input) = extractors::per_file_input(extractor).filter(|_| found.is_null()) else {
        return found;
    };
    let others = candidate["basis"]["sameApi"].as_array().into_iter().flatten();
    others
        .map(|other| {
            let mut alternative = inputs.clone();
            alternative[input] = other.clone();
            adopted(authored, id, extractor, &alternative)
        })
        .find(|adopted| !adopted.is_null())
        .unwrap_or(found)
}

/// The ID of the definition among `authored` that adopts candidate `id` of `extractor` with `inputs`, or null.
fn adopted(authored: &[Value], id: &str, extractor: &str, inputs: &Value) -> Value {
    adopted_among(&authored.iter().collect::<Vec<_>>(), id, extractor, inputs)
}

/// [`adopted`], among references to the authored definitions.
pub(super) fn adopted_among(authored: &[&Value], id: &str, extractor: &str, inputs: &Value) -> Value {
    let wanted = target(extractor, inputs);
    authored
        .iter()
        .find(|item| item["id"] == id || (item["extractor"] == extractor && target(extractor, &item["inputs"]) == wanted))
        .and_then(|item| item["id"].as_str())
        .map_or(Value::Null, |id| json!(id))
}

/// What a definition of the built-in extractor `id` with `inputs` reads, when it reads one file or project: its
/// workflow, its .NET or Spring Boot project, its Rust crate, its Go module, its TypeScript program (its
/// configurations, the root `tsconfig.json` when unset, and entrypoints), or its Kubernetes manifests, Helm chart or
/// rendered manifests. `None` for an extractor that reads the whole project.
fn target(id: &str, inputs: &Value) -> Option<Value> {
    if id == super::typescript::EXTRACTOR {
        // Its program: the configurations, as the extractor selects them (`tsconfig`, else `tsconfigs`, else the
        // root one), and any entrypoints.
        let tsconfigs = match (inputs.get("tsconfig"), inputs.get("tsconfigs")) {
            (Some(one), _) => json!([one]),
            (None, Some(several)) => several.clone(),
            (None, None) => json!(["tsconfig.json"]),
        };
        return Some(json!([tsconfigs, inputs.get("entrypoints")]));
    }
    if id == super::rust::EXTRACTOR {
        // Its crate: the manifest and the package in it.
        return Some(json!([
            inputs.get("manifestPath").unwrap_or(&json!("Cargo.toml")),
            inputs.get("package")
        ]));
    }
    if id == "spring-di" {
        // Its project directory, which the extractor reads as the root when unset.
        let project = inputs["project"]
            .as_str()
            .unwrap_or(".")
            .trim_start_matches("./")
            .trim_end_matches('/');
        return Some(json!(if project.is_empty() { "." } else { project }));
    }
    if id == super::prisma::EXTRACTOR {
        // Its schema files and folders, as the extractor selects them.
        return Some(super::prisma::target(inputs));
    }
    if id == super::drizzle::EXTRACTOR {
        let input = if inputs.get("out").is_some() { "out" } else { "config" };
        let path = inputs[input]
            .as_str()
            .and_then(|path| projections_extractor_sdk::project_path(".", path).ok());
        return Some(json!({input: path}));
    }
    if id == super::kubernetes::EXTRACTOR {
        return Some(super::kubernetes::target(inputs));
    }
    if super::go::EXTRACTORS.contains(&id) {
        return Some(json!(super::go::module(inputs)));
    }
    if let Some(target) = super::lockfiles::target(id, inputs) {
        return Some(json!(target));
    }
    let input = extractors::per_file_input(id)
        .or_else(|| matches!(id, "dotnet-public-api" | "dotnet-di" | "efcore-schema").then_some("project"))?;
    Some(inputs.get(input).cloned().unwrap_or(Value::Null))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_definition_reading_another_document_of_the_same_api_adopts_its_candidate() {
        let candidate = |file: &str, same: Value| json!({"id": "openapi-spec", "extractor": "openapi-spec", "definition": {"inputs": {"document": file}}, "basis": {"file": file, "sameApi": same}});
        let authored = [json!({"id": "api", "extractor": "openapi-spec", "inputs": {"document": "api/generated/openapi.json"}})];
        let mut candidates = [
            candidate("api/swagger.yaml", json!(["api/generated/openapi.json"])),
            candidate("admin/openapi.yaml", json!([])),
        ];
        recount(&mut candidates, &authored);
        assert_eq!(candidates[0]["adopted"], json!("api"));
        assert_eq!(candidates[1]["adopted"], Value::Null);
    }

    #[test]
    fn a_definition_rendering_a_helm_chart_doesn_t_adopt_the_plain_manifests() {
        let candidate =
            || json!({"id": "kubernetes-resources", "extractor": "kubernetes-resources", "definition": {"inputs": {}}, "basis": {}});
        let definition = |inputs: Value| json!({"id": "k8s", "extractor": "kubernetes-resources", "inputs": inputs});
        for (inputs, adopted) in [
            (json!({"helm": {"chart": "charts/alertmanager"}}), Value::Null),
            (json!({"renderedManifestsPath": "build/rendered.yaml"}), Value::Null),
            (json!({"paths": ["deploy/**/*.yaml"]}), json!("k8s")),
            (json!({"helm": {"chart": "charts/app"}, "paths": ["crds/*.yaml"]}), json!("k8s")),
            (json!({"helm": {"chart": "charts/app"}, "paths": null}), Value::Null),
            (json!({"helm": null, "renderedManifestsPath": null}), json!("k8s")),
        ] {
            let mut candidates = [candidate()];
            recount(&mut candidates, &[definition(inputs.clone())]);
            assert_eq!(candidates[0]["adopted"], adopted, "{inputs}");
        }
    }

    #[test]
    fn a_root_spring_application_is_one_target_however_its_project_is_written() {
        let root = target("spring-di", &json!({}));
        for inputs in [json!({"project": "."}), json!({"project": "./"}), json!({"project": ""})] {
            assert_eq!(target("spring-di", &inputs), root, "{inputs}");
        }
        assert_ne!(target("spring-di", &json!({"project": "vets/"})), root);
        assert_eq!(
            target("spring-di", &json!({"project": "./vets/"})),
            target("spring-di", &json!({"project": "vets"}))
        );
    }
}
