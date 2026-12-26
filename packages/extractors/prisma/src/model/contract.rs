//! A Prisma 8 contract (`contract.json`) resolved into the data model a Prisma 7 schema with the same tables resolves
//! to: each table a model, by its domain model's name, and each column a field, with the Prisma scalar its codec reads
//! ([`types`]) and the default it has ([`defaults`]). So it draws with the IDs and data the schema's draw, and a
//! project moving from Prisma 7 to Prisma 8 keeps its history. An implicit many-to-many relation's join table
//! (`_TagToUser`, on columns `A` and `B`) is the relation, as a Prisma 7 schema declares it, not a table.
//!
//! The format: https://github.com/prisma/orm/blob/main/docs/architecture%20docs/subsystems/1.%20Data%20Contract.md

mod defaults;
mod enums;
mod keys;
mod relations;
mod types;

use super::types::{Kind, Model, ModelField, Schema};
use crate::parse::{Arity, Span};
use enums::{join_tables, value_sets};
use keys::indexes;
use relations::{foreign_keys, many_to_many};
use serde_json::{Map, Value};
use std::collections::BTreeMap;

/// Where every item of a contract is: the contract file, which records no lines.
pub(super) const SPAN: Span = Span { file: 0, line: 0 };

/// The namespaces Prisma 8 binds late, to the database's default schema: `unbound`, and `__unbound__` as earlier
/// releases spell it.
pub(super) const UNBOUND: [&str; 2] = ["unbound", "__unbound__"];

pub(super) type Object = Map<String, Value>;

/// A table's or enum's place: its storage namespace and name.
pub(super) type Place = (String, String);

pub(super) fn entries(value: Option<&Value>) -> impl Iterator<Item = (&String, &Value)> {
    value.and_then(Value::as_object).into_iter().flatten()
}

pub(super) fn text<'a>(value: &'a Value, key: &str) -> Option<&'a str> {
    value.get(key)?.as_str()
}

pub(super) fn texts(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|item| item.as_str().map(str::to_owned))
        .collect()
}

/// What the client generates for a column: on create, and on update.
type Generators<'c> = (Option<&'c Object>, Option<&'c Object>);

/// What the contract's planes say of its storage, read once.
pub(super) struct Reader<'c> {
    pub(super) contract: &'c Value,
    pub(super) target: &'c str,
    /// How many storage namespaces it has: a target without schemas (MySQL, SQLite) has one, the default.
    namespaces: usize,
    /// Each table's domain model: its name and value, by the table's place.
    pub(super) models: BTreeMap<Place, (&'c str, &'c Value)>,
    /// What the client generates for each column, by namespace, table and column: on create and on update.
    generated: BTreeMap<(String, String, String), Generators<'c>>,
}

impl<'c> Reader<'c> {
    fn new(contract: &'c Value) -> Self {
        let mut models = BTreeMap::new();
        for (namespace, entries_) in entries(contract.pointer("/domain/namespaces")) {
            for (name, model) in entries(entries_.get("models")) {
                let storage = model.get("storage");
                let place_namespace = storage.and_then(|s| text(s, "namespaceId")).unwrap_or(namespace);
                if let Some(table) = storage.and_then(|s| text(s, "table")) {
                    models.insert((place_namespace.to_owned(), table.to_owned()), (name.as_str(), model));
                }
            }
        }
        let mut generated = BTreeMap::new();
        for entry in contract
            .pointer("/execution/mutations/defaults")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            let Some(reference) = entry.get("ref") else { continue };
            let key = [text(reference, "namespace"), text(reference, "entry"), text(reference, "field")];
            if let [Some(namespace), Some(table), Some(column)] = key {
                let on = |key: &str| entry.get(key).and_then(Value::as_object);
                generated.insert(
                    (namespace.to_owned(), table.to_owned(), column.to_owned()),
                    (on("onCreate"), on("onUpdate")),
                );
            }
        }
        Reader {
            contract,
            target: text(contract, "target").unwrap_or_default(),
            namespaces: entries(contract.pointer("/storage/namespaces")).count(),
            models,
            generated,
        }
    }

    /// The database schema an item is in, as its ID names it: none for the target's default (PostgreSQL's `public`,
    /// the late-bound namespace, or a target's only one), as a Prisma 7 model that names none.
    pub(super) fn namespace(&self, id: &str) -> Option<String> {
        let default =
            UNBOUND.contains(&id) || (self.target == "postgres" && id == "public") || (self.target != "postgres" && self.namespaces == 1);
        (!default).then(|| id.to_owned())
    }

    pub(super) fn storage(&self) -> impl Iterator<Item = (&'c String, &'c Value)> {
        entries(self.contract.pointer("/storage/namespaces"))
    }

    pub(super) fn tables(&self) -> impl Iterator<Item = (&'c String, &'c String, &'c Value)> {
        self.storage()
            .flat_map(|(namespace, value)| entries(value.pointer("/entries/table")).map(move |(name, table)| (namespace, name, table)))
    }
}

/// A key of a JSON Pointer, escaped.
pub(super) fn pointer(key: &str) -> String {
    key.replace('~', "~0").replace('/', "~1")
}

/// A column as a field: by its domain field's name, with its scalar or enum, default and native type.
pub(super) fn field(
    reader: &Reader,
    enums: &BTreeMap<Place, usize>,
    place: &Place,
    model: Option<&Value>,
    column: &str,
    value: &Value,
) -> ModelField {
    let named = model
        .and_then(|model| entries(model.pointer("/storage/fields")).find(|(_, f)| text(f, "column") == Some(column)))
        .map(|(name, _)| name.as_str());
    let codec = text(value, "codecId").unwrap_or_default();
    let data_type = text(value, "dataType");
    let scalar = types::scalar(codec, data_type);
    let set = value.get("valueSet");
    let enumeration = set.and_then(|set| {
        let namespace = text(set, "namespaceId")?.to_owned();
        enums.get(&(namespace, text(set, "entityName")?.to_owned())).copied()
    });
    // `many` is `false` or a list's `{elementNullable}`: only the latter is a list.
    let many = value.get("many").is_some_and(Value::is_object);
    let arity = if many {
        Arity::List
    } else if value.get("nullable").and_then(Value::as_bool) == Some(true) {
        Arity::Optional
    } else {
        Arity::Required
    };
    let (on_create, on_update) = reader
        .generated
        .get(&(place.0.clone(), place.1.clone(), column.to_owned()))
        .copied()
        .unwrap_or_default();
    // `@updatedAt` generates the same value on create as on update: it is no default.
    let created = on_create.filter(|create| on_update.is_none_or(|update| update != *create));
    let default = match value.get("default").and_then(Value::as_object) {
        Some(stored) if enumeration.is_some() && stored.get("kind").and_then(Value::as_str) == Some("literal") => {
            Some(stored.get("value").cloned().unwrap_or(Value::Null))
        }
        Some(stored) => defaults::stored(
            &scalar,
            many,
            reader.target == "postgres" && data_type == Some("pg/timestamp"),
            stored,
        ),
        None => created.map(defaults::generated),
    };
    let native_type = match enumeration {
        Some(_) => None,
        None => types::native_type(
            reader.target,
            &scalar,
            data_type,
            value.get("typeParams").and_then(Value::as_object),
        ),
    };
    let name = named.unwrap_or(column);
    ModelField {
        name: name.to_owned(),
        db_name: (name != column).then(|| column.to_owned()),
        kind: enumeration.map_or(Kind::Scalar(scalar), Kind::Enum),
        arity,
        ignored: false,
        default,
        native_type,
        updated_at: on_update.is_some(),
        relation: None,
        relation_args: None,
        span: SPAN,
        docs: vec![],
    }
}

/// The data model `contract` describes, read from its storage plane, with names from its domain plane. Fails, with
/// the first problem, on a key over a column its table lacks.
pub(crate) fn resolve_contract(contract: &Value) -> Result<Schema, String> {
    let reader = Reader::new(contract);
    let (enums, enum_places) = value_sets(&reader);
    let joins = join_tables(&reader);
    let mut schema = Schema {
        provider: Some(if reader.target == "postgres" { "postgresql" } else { reader.target }.to_owned()),
        enums,
        models: vec![],
    };
    let mut places = BTreeMap::new();
    let mut by_model = BTreeMap::new();
    let mut drawn = Vec::new();
    for (namespace, name, table) in reader.tables() {
        let place = (namespace.clone(), name.clone());
        if joins.contains(&place) {
            continue;
        }
        let domain = reader.models.get(&place);
        let fields = entries(table.get("columns"))
            .map(|(column, value)| field(&reader, &enum_places, &place, domain.map(|(_, model)| *model), column, value))
            .collect();
        let model_name = domain.map_or(name.as_str(), |(model, _)| model);
        let mut model = Model {
            name: model_name.to_owned(),
            view: false,
            db_name: (model_name != name).then(|| name.clone()),
            namespace: reader.namespace(namespace),
            ignored: false,
            fields,
            indexes: vec![],
            span: SPAN,
            docs: vec![],
        };
        model.indexes = indexes(&model, table)?;
        if let Some((model_name, model_value)) = domain {
            let domain_namespace = reader
                .contract
                .pointer("/domain/namespaces")
                .and_then(Value::as_object)
                .and_then(|namespaces| {
                    namespaces
                        .iter()
                        .find(|(_, n)| n.pointer(&format!("/models/{}", pointer(model_name))) == Some(model_value))
                })
                .map(|(namespace, _)| namespace.clone());
            if let Some(domain_namespace) = domain_namespace {
                by_model.insert((domain_namespace, (*model_name).to_owned()), schema.models.len());
            }
        }
        places.insert(place, schema.models.len());
        drawn.push((table, domain.map(|(_, model)| *model)));
        schema.models.push(model);
    }
    for (index, (table, model)) in drawn.into_iter().enumerate() {
        let mut relations = foreign_keys(&schema, &places, index, table, model)?;
        if let Some(model) = model {
            relations.extend(many_to_many(&joins, &by_model, model));
        }
        schema.models[index].fields.extend(relations);
    }
    enums::domain_defaults(&mut schema);
    Ok(schema)
}

#[cfg(test)]
mod review_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn review_postgres_timestamp_defaults_match_the_psl_reader() {
        let contract = json!({"target": "postgres", "storage": {"namespaces": {"public": {"entries": {}}}}});
        let reader = Reader::new(&contract);
        let place = ("public".to_owned(), "events".to_owned());
        let column = |data_type, value| {
            let data = json!({
                "codecId": "pg/timestamp@1", "dataType": data_type,
                "default": {"kind": "literal", "value": value}
            });
            field(&reader, &BTreeMap::new(), &place, None, "created", &data).default
        };
        assert_eq!(
            column("pg/timestamp", "2024-01-02T03:04:05"),
            Some(json!(super::super::datetime::rfc3339("2024-01-02T03:04:05Z").unwrap()))
        );
        assert_eq!(
            column("pg/timestamp", "2024-01-02T03:04:05.123"),
            Some(json!("2024-01-02T03:04:05.123+00:00"))
        );
        assert_eq!(
            column("pg/timestamp", "2024-01-02T03:04:05-07:00"),
            Some(json!("2024-01-02T03:04:05-07:00"))
        );
        assert_eq!(column("pg/timestamptz", "2024-01-02T03:04:05"), Some(json!("2024-01-02T03:04:05")));
    }

    #[test]
    fn review_enum_values_preserve_non_string_types_in_drawn_output() {
        let contract = json!({
            "target": "postgres",
            "storage": {"namespaces": {"public": {"entries": {
                "valueSet": {"Mixed": {"values": [1, "1", true, null, 1.0]}}
            }}}}
        });
        let schema = resolve_contract(&contract).unwrap();
        let (entities, _) = crate::extract::contract_extraction(&schema, &["contract.json".to_owned()]).unwrap();
        assert_eq!(
            entities[0]["data"]["values"],
            json!([
                {"name": "1", "value": 1}, "1", {"name": "true", "value": true}, {"name": "null", "value": null},
                {"name": "1", "value": 1.0}
            ])
        );
    }

    #[test]
    fn review_timestamp_default_matches_an_actual_prisma_schema() {
        let source = r#"
            datasource db {
                provider = "postgresql"
            }
            model Event {
                id Int @id
                created DateTime @default("2024-01-02T03:04:05Z")
            }
        "#;
        let file = super::super::File {
            path: "schema.prisma".to_owned(),
            blocks: crate::parse::parse(source, "schema.prisma", 0).unwrap(),
        };
        let schema = super::super::resolve(&[file]).unwrap();
        let expected = schema.models[0]
            .fields
            .iter()
            .find(|field| field.name == "created")
            .unwrap()
            .default
            .clone();
        let contract = json!({
            "target": "postgres",
            "storage": {"namespaces": {"public": {"entries": {"table": {"Event": {
                "columns": {"created": {
                    "codecId": "pg/timestamp@1", "dataType": "pg/timestamp",
                    "default": {"kind": "literal", "value": "2024-01-02T03:04:05"}
                }}
            }}}}}}
        });
        let actual = resolve_contract(&contract).unwrap();
        assert_eq!(actual.models[0].fields[0].default, expected);
    }
}
