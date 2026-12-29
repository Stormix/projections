//! What stages share ([`Api`]): the schema, the declarations read from it and the relationships between them; the
//! stages themselves ([`Stage`], [`Pipeline`]), a factory for each, and [`defaults`], the `graphql-schema` built-in.

use crate::schema::Schema;
use crate::syntax::Directive;
use crate::{Options, declarations};
use projections_extractor_sdk::pipeline;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

/// Reads the schema's root operation types, as the `schema` declaration.
pub const STAGE_SCHEMA: &str = "graphql-schema/schema";
/// Reads each named type, and the fields, input fields and enum values it declares, which it contains.
pub const STAGE_TYPES: &str = "graphql-schema/types";
/// Reads each directive definition.
pub const STAGE_DIRECTIVES: &str = "graphql-schema/directives";

/// One declaration of the schema, an `api/v0` entity, with the directives applied to it and its description, as the
/// documents write them, so a stage reads a convention kept there (an `@internal` directive, an owner in a
/// description). The entity's `data` is in the form [`projections_extractor_sdk::numbers::parse`] reads, which the
/// extraction's writer writes.
pub struct Declaration {
    pub entity: Value,
    pub directives: Vec<Directive>,
    pub description: Option<String>,
}

impl Declaration {
    /// A declaration without directives or a description.
    pub fn new(entity: Value) -> Self {
        Declaration {
            entity,
            directives: vec![],
            description: None,
        }
    }

    /// Its ID.
    pub fn id(&self) -> &str {
        self.entity["id"].as_str().unwrap_or_default()
    }

    /// The directive named `name` applied to it (without its `@`), if it has one.
    pub fn directive(&self, name: &str) -> Option<&Directive> {
        self.directives.iter().find(|directive| directive.name == name)
    }

    /// Adds the attribute `name`, `value` to its `data.attributes`, after the others.
    pub fn attribute(&mut self, name: &str, value: &str) {
        let data = &mut self.entity["data"];
        if !data["attributes"].is_array() {
            data["attributes"] = json!([]);
        }
        let attributes = data["attributes"].as_array_mut().expect("an array");
        attributes.push(json!({"name": name, "value": value}));
    }
}

/// What stages share: the schema, the declarations they read (in the order they read them), the relationships
/// between them, and more metadata.
pub struct Api {
    pub schema: Schema,
    pub declarations: Vec<Declaration>,
    pub relationships: Vec<Value>,
    /// More metadata of the extraction, beside its files, ecosystem and limitations.
    pub metadata: Map<String, Value>,
}

impl Api {
    /// The declaration with the ID `id`, if there is one.
    pub fn declaration(&mut self, id: &str) -> Option<&mut Declaration> {
        self.declarations.iter_mut().find(|declaration| declaration.id() == id)
    }

    /// Removes the declaration `id`, the members it contains (a type's fields and values), and every relationship to
    /// or from them.
    pub fn remove(&mut self, id: &str) {
        let mut removed = BTreeSet::from([id.to_owned()]);
        loop {
            let contained: Vec<String> = self
                .relationships
                .iter()
                .filter(|r| r["kind"] == "contains" && r["from"].as_str().is_some_and(|from| removed.contains(from)))
                .filter_map(|r| r["to"].as_str().map(str::to_owned))
                .filter(|to| !removed.contains(to))
                .collect();
            if contained.is_empty() {
                break;
            }
            removed.extend(contained);
        }
        self.declarations.retain(|declaration| !removed.contains(declaration.id()));
        self.relationships.retain(|r| {
            let touches = |end: &str| r[end].as_str().is_some_and(|id| removed.contains(id));
            !touches("from") && !touches("to")
        });
    }
}

/// One named step of a composition.
pub type Stage = pipeline::Stage<pipeline::Plain<Api>>;

/// An ordered composition: one naming a stage it lacks, or with two stages of one name, fails before any stage runs.
pub type Pipeline = pipeline::Pipeline<pipeline::Plain<Api>>;

/// The schema stage ([`STAGE_SCHEMA`]): the schema declaration, its root operation types.
pub fn schema() -> Stage {
    Stage::new(STAGE_SCHEMA, |api| {
        if let Some(declaration) = declarations::schema(&api.schema) {
            api.declarations.push(declaration);
        }
        Ok(())
    })
}

/// The types stage ([`STAGE_TYPES`]): each named type and its fields, input fields and enum values.
pub fn types() -> Stage {
    Stage::new(STAGE_TYPES, |api| {
        let (declarations, relationships) = declarations::types(&api.schema);
        api.declarations.extend(declarations);
        api.relationships.extend(relationships);
        Ok(())
    })
}

/// The directives stage ([`STAGE_DIRECTIVES`]): each directive definition.
pub fn directives() -> Stage {
    Stage::new(STAGE_DIRECTIVES, |api| {
        let declarations = declarations::directives(&api.schema);
        api.declarations.extend(declarations);
        Ok(())
    })
}

/// The `graphql-schema` built-in: its stages, in order. `options` select the files the stages read, and none of the
/// stages takes a part of them; a composition takes them all the same, so a stage that comes to need one gets it when
/// it's made.
pub fn defaults(_options: &Options) -> Pipeline {
    Pipeline::from(vec![schema(), types(), directives()])
}
