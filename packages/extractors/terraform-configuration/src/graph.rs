//! The graph of a repository's modules: declarations as entities, joined by the references between them.

use crate::configuration::{Configuration, Declaration, Kind, Module};
use crate::references::{Linker, edge};
use projections_extractor_sdk::{LabelFormat, extraction, label_format, numbers, relationship};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;

/// Where Terraform finds a provider whose source a module doesn't name: `hashicorp/<name>` on its registry.
const REGISTRY: &str = "registry.terraform.io";

/// A declaration's entity ID: its address in the root module (as in a plan),
/// else prefixed by its module's directory (`modules/flow-log:aws_flow_log.this`).
pub fn entity_id(directory: &str, address: &str) -> String {
    if directory == "." {
        address.to_owned()
    } else {
        format!("{directory}:{address}")
    }
}

/// A module directory's entity ID.
pub fn module_id(directory: &str) -> String {
    format!("module:{directory}")
}

pub fn graph(configuration: &Configuration) -> Value {
    let mut entities: BTreeMap<String, Value> = BTreeMap::new();
    let mut edges: Vec<Value> = vec![];
    let mut linker = Linker {
        configuration,
        links: BTreeMap::new(),
        unresolved: 0,
    };
    for module in configuration.modules.values() {
        let boundary = module_id(&module.directory);
        entities.insert(boundary.clone(), module_entity(module));
        for declaration in module.declarations.values() {
            let id = entity_id(&module.directory, &declaration.address);
            entities.insert(id.clone(), entity(module, declaration));
            edges.push(relationship("contains", &boundary, &id));
            linker.declaration(module, declaration);
        }
        moves(module, &mut entities);
    }
    let unresolved = linker.unresolved;
    edges.extend(linker.links.into_iter().map(edge));
    let relationships = relationships(&entities, edges);
    let mut metadata = json!({
        "source": "Terraform configuration (.tf files)",
        "planned": false,
        "modules": configuration.modules.len(),
        "unresolvedReferences": unresolved,
        "limitations": [
            "This is what the code declares, not what a plan would change: count, for_each and conditions aren't evaluated, so each block is one entity however many instances it makes.",
            "Values are the expressions as written; literal strings under secret-sounding names, and sensitive variables' defaults, are replaced.",
            "References to a module call's outputs and arguments are followed into the called module when its source is a local directory the extraction reads.",
            "JSON configuration files (.tf.json) and override files are not read."
        ]
    });
    if !configuration.skipped.is_empty() {
        metadata["skipped"] = json!(configuration.skipped);
    }
    extraction(
        "architecture/v0",
        entities.into_values().collect(),
        relationships.into_values().collect(),
        Some(metadata),
    )
}

fn module_entity(module: &Module) -> Value {
    let directory = &module.directory;
    let label = if directory == "." { "root module" } else { directory.as_str() };
    let mut data = json!({"directory": directory});
    if !module.settings.is_empty() {
        data["values"] = json!(module.settings);
    }
    let entity = json!({"id": module_id(directory), "kind": "module", "label": label, "data": marked(data), "confidence": "authoritative"});
    // The root module is named in words; another by its directory, code as the vocabulary declares modules.
    if directory == "." {
        label_format(entity, LabelFormat::Text)
    } else {
        entity
    }
}

fn entity(module: &Module, declaration: &Declaration) -> Value {
    let mut data = Map::new();
    data.insert("address".into(), json!(declaration.address));
    data.insert("module".into(), json!(module.directory));
    if let Some(resource_type) = &declaration.resource_type {
        data.insert("type".into(), json!(resource_type));
    }
    if let Some(provider) = &declaration.provider {
        let source = module
            .providers
            .get(provider)
            .cloned()
            .unwrap_or_else(|| format!("hashicorp/{provider}"));
        let source = if source.split('/').count() == 2 {
            format!("{REGISTRY}/{source}")
        } else {
            source
        };
        data.insert("provider".into(), json!(source.to_lowercase()));
    }
    if declaration.kind == Kind::ModuleCall {
        for key in ["source", "version"] {
            if let Some(value) = declaration.values.get(key) {
                data.insert(key.into(), json!(unquoted(value)));
            }
        }
        if let Some(local) = local_module(module, declaration) {
            data.insert("localModule".into(), json!(local));
        }
    }
    if !declaration.values.is_empty() {
        data.insert("values".into(), json!(declaration.values));
    }
    json!({
        "id": entity_id(&module.directory, &declaration.address),
        "kind": declaration.kind.entity_kind(),
        "label": declaration.name,
        "data": marked(Value::Object(data)),
        "confidence": "authoritative",
        "evidence": [{"kind": "file", "source": declaration.file, "location": {"line": declaration.line}}],
    })
}

/// An entity's `data`, built of the files' text as written, in the form [`numbers::parse`] reads, which the
/// extraction's writer writes: a value that starts with the integer mark is written as the files wrote it, never as a
/// number.
fn marked(data: Value) -> Value {
    numbers::parse(&data.to_string()).unwrap_or(data)
}

/// A string literal's text without its quotes; other expressions as written.
fn unquoted(text: &str) -> String {
    serde_json::from_str::<String>(text).unwrap_or_else(|_| text.to_owned())
}

/// The directory a module call's local source (`./modules/x`, `../../`) names, relative to the repository.
pub(crate) fn local_module(module: &Module, declaration: &Declaration) -> Option<String> {
    let source = unquoted(declaration.values.get("source")?);
    if !(source.starts_with("./") || source.starts_with("../")) {
        return None;
    }
    let mut parts: Vec<&str> = if module.directory == "." {
        vec![]
    } else {
        module.directory.split('/').collect()
    };
    for part in source.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(if parts.is_empty() { ".".to_owned() } else { parts.join("/") })
}

/// `moved` blocks give the declaration they move to its former addresses, when
/// nothing declares them still: every address of a chain (`a` to `b`, `b` to
/// `c`), nearest first.
fn moves(module: &Module, entities: &mut BTreeMap<String, Value>) {
    // Instance keys (`aws_x.y[0]`) name instances, which have no entities of their own.
    let former: BTreeMap<&str, &str> = module
        .moved
        .iter()
        .filter(|(to, from)| !to.contains('[') && !from.contains('[') && to != from)
        .map(|(to, from)| (to.as_str(), from.as_str()))
        .collect();
    for to in former.keys().filter(|to| module.declarations.contains_key(**to)) {
        let mut previous: Vec<String> = vec![];
        let mut at = *to;
        while let Some(&from) = former.get(at) {
            let id = entity_id(&module.directory, from);
            if from == *to || module.declarations.contains_key(from) || previous.contains(&id) {
                break;
            }
            previous.push(id);
            at = from;
        }
        if !previous.is_empty() {
            entities.get_mut(&entity_id(&module.directory, to)).unwrap()["previousIds"] = json!(previous);
        }
    }
}

/// The relationships by ID; a moved declaration's relationships move with it:
/// the same relationship under each pairing of its endpoints' current and former IDs.
fn relationships(entities: &BTreeMap<String, Value>, edges: Vec<Value>) -> BTreeMap<String, Value> {
    let previous: BTreeMap<&str, Vec<&str>> = entities
        .values()
        .filter_map(|entity| {
            let ids = entity["previousIds"].as_array()?.iter().filter_map(Value::as_str).collect();
            Some((entity["id"].as_str()?, ids))
        })
        .collect();
    let mut relationships: BTreeMap<String, Value> = BTreeMap::new();
    for mut edge in edges {
        let (from, to) = (edge["from"].as_str().unwrap(), edge["to"].as_str().unwrap());
        if previous.contains_key(from) || previous.contains_key(to) {
            let kind = edge["kind"].as_str().unwrap();
            let ends = |id: &str| -> Vec<String> {
                std::iter::once(id.to_owned())
                    .chain(previous.get(id).into_iter().flatten().map(|former| (*former).to_owned()))
                    .collect()
            };
            let mut formers = vec![];
            for former_from in ends(from) {
                for former_to in ends(to) {
                    if former_from != from || former_to != to {
                        formers.push(relationship(kind, &former_from, &former_to)["id"].clone());
                    }
                }
            }
            edge["previousIds"] = json!(formers);
        }
        let id = edge["id"].as_str().unwrap().to_owned();
        relationships.entry(id).or_insert(edge);
    }
    relationships
}
