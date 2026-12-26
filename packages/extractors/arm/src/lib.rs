//! The core of the `azure-what-if` built-in, public so a team composes its own conventions on top of it rather than
//! fork it: the Azure resources a deployment leaves in its scope, from an Azure Resource Manager what-if result. Every
//! resource ARM predicts, with the change that gets it there, contained by its resource group and parent resource and
//! joined by the resource IDs in its properties. See `docs/models/infrastructure-model.md`.
//!
//! The model is ARM's own: [`parse_id`] reads a resource ID into a [`ResourceId`] (its type, names, resource group and
//! parent), [`Secrets`] says which properties hold secrets by their names, [`resource_ids`] finds the resource IDs in a
//! payload, and [`Expressions`] evaluates the literal template expressions Bicep emits in names and `dependsOn`.
//!
//! The built-in is [`defaults`], a composition of named stages over a [`Database`], each made by its factory:
//! [`what_if`] ([`STAGE_WHAT_IF`]) reads the what-if result and the compiled template ([`Options::what_if`]:
//! `inputs.whatIfJsonPath`, or `az` with trust), [`resources`] ([`STAGE_RESOURCES`]) lists the resources,
//! [`containment`] ([`STAGE_CONTAINMENT`]) puts each inside its container, [`references_stage`] ([`STAGE_REFERENCES`])
//! joins them by the resource IDs in their payloads and [`dependencies`] ([`STAGE_DEPENDENCIES`]) adds the template's
//! `dependsOn`. A team's conventions are its own: the names it gives secrets are [`Secrets`] the resources stage it
//! makes in place of the built-in's reads ([`STAGE_RESOURCES`]); a stage after [`STAGE_REFERENCES`] can add the
//! references its naming or tags imply. [`run`] runs a composition as an extractor.
//!
//! ```no_run
//! use projections_extractor_arm::{STAGE_REFERENCES, Stage, defaults, lookup};
//!
//! fn main() -> std::process::ExitCode {
//!     // A resource's `keyVault` tag names the vault it reads its secrets from.
//!     let vaults = Stage::new("vaults", |database| {
//!         for (key, resource) in &database.resources {
//!             let Some(name) = resource.payload["tags"]["keyVault"].as_str() else { continue };
//!             if let Some(vault) = lookup(&database.resources, "Microsoft.KeyVault/vaults", name) {
//!                 let reference = database.references.entry((key.clone(), vault)).or_default();
//!                 reference.attributes.insert("tags.keyVault".into());
//!             }
//!         }
//!         Ok(())
//!     });
//!     projections_extractor_arm::run(|options| defaults(options).after(STAGE_REFERENCES, [vaults]))
//! }
//! ```

mod constants;
mod expressions;
mod failure;
mod graph;
mod native;
mod options;
mod payload;
mod pipeline;
mod resource_id;

pub use constants::MAX_EXPRESSION_DEPTH;
pub use expressions::{Evaluated, Expressions};
pub use graph::{
    KIND_RESOURCE, KIND_RESOURCE_GROUP, Reference, References, Resource, Resources, action, contain, container, declared, listed, lookup,
    reference_edges, references, resolve, resource_entity, resource_group_entity, succeeded, template_dependencies,
};
pub use native::native;
pub use options::{Native, Options, WhatIf, options};
pub use payload::{
    BACK_REFERENCES, BOOKKEEPING, IDENTIFIER_SUFFIXES, KNOWN_AFTER_DEPLOYMENT, SECRET_WORDS, SENSITIVE, Secrets, back_references,
    remove_path, resource_ids, template_expression,
};
pub use pipeline::{
    Databases, Pipeline, STAGE_CONTAINMENT, STAGE_DEPENDENCIES, STAGE_REFERENCES, STAGE_RESOURCES, STAGE_WHAT_IF, Stage, containment,
    defaults, dependencies, references_stage, resources, what_if,
};
pub use resource_id::{ResourceId, ancestors, is_ancestor, parse_id};

use anyhow::{Result, bail};
use projections_extractor_sdk::{Context, object, read_json};
use serde_json::{Map, Value, json};
use std::collections::BTreeMap;
use std::process::ExitCode;

/// The built-in's name, which [`run`] reports its failures under.
pub const EXTRACTOR: &str = "azure-what-if";

/// The vocabulary every extraction declares, defined in `docs/models/infrastructure-model.md`.
pub const VOCABULARY: &str = "infrastructure/v0";

/// What the extraction always leaves out, listed in `metadata.limitations`.
pub const LIMITATIONS: [&str; 4] = [
    "References are resource IDs found in resource properties, attached to the nearest listed resource.",
    "ARM marks no values sensitive: properties whose names say they hold secrets are replaced, other secrets cannot be detected.",
    "Template expressions ARM cannot evaluate before deployment are shown as (known after deployment).",
    "ARM does not predict replacement; Deploy means ARM cannot tell whether properties change.",
];

/// What a revision without the declared what-if result or template describes: no changes.
static ABSENT: std::sync::LazyLock<Value> = std::sync::LazyLock::new(|| json!({"status": "Succeeded", "changes": []}));

/// What stages share: the revision they read, its what-if result and compiled template, the rules for reading
/// payloads, and the resources, entities, relationships, references and metadata they draw.
pub struct Database<'c> {
    /// The extractor's context: the revision's files and the definition's inputs.
    pub cx: &'c Context,
    /// The what-if result, by [`STAGE_WHAT_IF`]: the CLI's or the REST response, or one without changes when the
    /// revision has neither the result nor the template.
    pub document: Value,
    /// The compiled template whose `dependsOn` adds dependencies, by [`STAGE_WHAT_IF`], if there is one.
    pub template: Option<Value>,
    /// The resources the deployment leaves, by key, and the raw IDs of those it deletes, by [`STAGE_RESOURCES`].
    pub resources: Resources,
    pub destroyed: Vec<String>,
    /// The extraction's entities by ID, by [`STAGE_CONTAINMENT`]: each resource's, and each resource group's that
    /// contains them.
    pub entities: BTreeMap<String, Value>,
    /// The extraction's relationships besides the references: the `contains` edges, by [`STAGE_CONTAINMENT`], and any a
    /// stage adds. A relationship's ID is kept once, the first time it is drawn.
    pub relationships: Vec<Value>,
    /// The references between resources, by [`STAGE_REFERENCES`] and [`STAGE_DEPENDENCIES`], drawn after every stage as
    /// [`reference_edges`] (after [`Database::relationships`]).
    pub references: References,
    /// How many resource IDs in payloads name resources outside the deployment, by [`STAGE_REFERENCES`].
    pub external_references: usize,
    /// How many of the template's `dependsOn` match no listed resource, by [`STAGE_DEPENDENCIES`] with a template.
    pub unmatched_dependencies: Option<usize>,
    /// The extraction's `metadata.limitations`: [`LIMITATIONS`], and any a stage adds.
    pub limitations: Vec<String>,
    /// More metadata of the extraction, beside its source, references, limitations, unmatched dependencies and what is
    /// destroyed.
    pub metadata: Map<String, Value>,
}

impl<'c> Database<'c> {
    /// What stages start from for the revision `cx` examines.
    pub fn new(cx: &'c Context) -> Self {
        Database {
            cx,
            document: ABSENT.clone(),
            template: None,
            resources: Resources::new(),
            destroyed: vec![],
            entities: BTreeMap::new(),
            relationships: vec![],
            references: References::new(),
            external_references: 0,
            unmatched_dependencies: None,
            limitations: LIMITATIONS.iter().map(|limitation| (*limitation).to_owned()).collect(),
            metadata: Map::new(),
        }
    }

    /// The what-if stage: the result `what_if` names, with the compiled template it names, else the ones `az` writes
    /// (with trust) for its template ([`Options::what_if`], checked as its inputs are).
    pub fn read_what_if(&mut self, what_if: &WhatIf) -> Result<()> {
        options::check(what_if)?;
        let (cx, root) = (self.cx, self.cx.root());
        let (document, template) = match what_if {
            WhatIf::Json { what_if: file, template } => {
                if !cx.subject_exists(file)? {
                    return Ok(());
                }
                let template = match template {
                    Some(template) => match cx.input_exists(template)? {
                        true => Some(read_json(root, template).map_err(|error| {
                            failure::failing(
                                "The compiled template doesn't parse as JSON: build it again with az bicep build",
                                Some(template),
                                error,
                            )
                        })?),
                        false => None,
                    },
                    None => None,
                };
                let document = read_json(root, file).map_err(|error| {
                    failure::failing(
                        "The what-if result doesn't parse as JSON: save it again from az deployment what-if",
                        Some(file),
                        error,
                    )
                })?;
                (document, template)
            }
            WhatIf::Native(native) => match crate::native(root, native, cx)? {
                Some(native) => native,
                None => return Ok(()),
            },
        };
        (self.document, self.template) = (document, template);
        Ok(())
    }

    /// The resources stage: each resource the changes leave, with its change and safe values, and those they delete.
    /// A result that isn't an object, failed, or lists a change what-if doesn't document fails.
    /// Values are read with `secrets`, and `back_references` (each a property path as [`resource_ids`] writes it,
    /// `settings.owner` for `properties.settings.owner.id`) are neither values nor references.
    pub fn list_resources(&mut self, secrets: &Secrets, back_references: &[String]) -> Result<()> {
        object(&self.document, "what-if result").map_err(|error| {
            failure::failing(
                "The what-if result isn't an object: save it again from az deployment what-if --no-pretty-print",
                None,
                error,
            )
        })?;
        let result = succeeded(&self.document)?;
        (self.resources, self.destroyed) = listed(result, secrets, back_references).map_err(|error| {
            failure::failing(
                "The what-if result isn't as Azure writes it: save it again from az deployment what-if",
                None,
                error,
            )
        })?;
        Ok(())
    }

    /// The containment stage: each resource's entity, inside its nearest listed ancestor or else its resource group.
    pub fn contain(&mut self) -> Result<()> {
        let (entities, edges) = contain(&self.resources);
        self.entities.extend(entities);
        self.relationships.extend(edges);
        Ok(())
    }

    /// The references stage: the resource IDs in each resource's payload, attached to the nearest listed resource.
    pub fn find_references(&mut self, back_references: &[String]) -> Result<()> {
        let (found, external) = references(&self.resources, back_references);
        for (pair, reference) in found {
            let existing = self.references.entry(pair).or_default();
            existing.attributes.extend(reference.attributes);
            existing.depends_on |= reference.depends_on;
        }
        self.external_references += external;
        Ok(())
    }

    /// The dependencies stage: with a compiled template, the dependencies its `dependsOn` declares between listed
    /// resources.
    pub fn add_dependencies(&mut self) -> Result<()> {
        if let Some(template) = &self.template {
            let unmatched = template_dependencies(template, &self.resources, &mut self.references).map_err(|error| {
                failure::failing(
                    "The compiled template isn't as az bicep build writes it: build it again",
                    None,
                    error,
                )
            })?;
            self.unmatched_dependencies = Some(unmatched);
        }
        Ok(())
    }

    /// The extraction: the entities, the relationships and then the references, and the metadata.
    fn extraction(self) -> Result<Value> {
        let mut drawn = self.relationships;
        drawn.extend(reference_edges(&self.references));
        let mut relationships: BTreeMap<String, Value> = BTreeMap::new();
        for edge in drawn {
            let Some(id) = edge["id"].as_str() else {
                bail!("A relationship has no id: {edge}");
            };
            relationships.entry(id.to_owned()).or_insert(edge);
        }
        let mut metadata = json!({
            "source": "Azure Resource Manager what-if",
            "sourceConfidence": "authoritative",
            "externalReferences": self.external_references,
            "limitations": self.limitations,
        });
        if let Some(unmatched) = self.unmatched_dependencies {
            metadata["unmatchedTemplateDependencies"] = json!(unmatched);
        }
        if !self.destroyed.is_empty() {
            metadata["destroyed"] = json!(self.destroyed);
        }
        if let Some(metadata) = metadata.as_object_mut() {
            metadata.extend(self.metadata);
        }
        let mut extraction = projections_extractor_sdk::extraction(
            "architecture/v0",
            self.entities.into_values().collect(),
            relationships.into_values().collect(),
            Some(metadata),
        );
        extraction["vocabularies"] = json!([VOCABULARY]);
        Ok(extraction)
    }
}

/// The extraction `compose(options)` makes of the revision `cx` examines, the definition's inputs read into [`Options`]
/// first: the built-in's, for [`defaults`].
pub fn extract(cx: &Context, compose: impl FnOnce(&Options) -> Pipeline) -> Result<Value> {
    let pipeline = compose(&options(cx.definition())?);
    pipeline.check()?;
    let mut database = Database::new(cx);
    for stage in &pipeline.0 {
        stage.run(&mut database)?;
    }
    database.extraction()
}

/// Runs `compose(options)` as an extractor process: reads the request on stdin and writes the extraction on stdout
/// (see [`projections_extractor_sdk::run`]). The built-in is `run(defaults)`.
pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {
    projections_extractor_sdk::run(EXTRACTOR, |cx| extract(cx, compose))
}

#[cfg(test)]
mod tests;
