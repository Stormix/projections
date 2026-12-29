//! How the schema reads as `api/v0` declarations: the `schema` declaration of its root operation types, each named
//! type and the fields, input fields and values it contains, and each directive definition, each with its signature
//! as SDL writes it, its attributes (the directives applied to it) and its contract facts, which the
//! `api-compatibility` comparator's GraphQL rules read with its attributes.

use crate::api::Declaration;
use crate::print::{argument_list_text, arguments_text, directive_text, input_value_text, type_text, value_text};
use crate::schema::Schema;
use crate::syntax::{Directive, DirectiveDefinition, EnumValue, Field, InputValue, Location, TypeDefinition, TypeKind};
use projections_extractor_sdk::{numbers, relationship};
use serde_json::{Map, Value, json};

/// The ID of the `schema` declaration.
pub const SCHEMA_ID: &str = "schema";

/// The reason `@deprecated` gives when it names none, as the specification defines it.
pub const DEFAULT_DEPRECATION: &str = "No longer supported";

/// A named type's ID: `type:User`, whatever its kind, so a type that changes kind is one modified declaration.
pub fn type_id(name: &str) -> String {
    format!("type:{name}")
}

/// A field's, input field's or enum value's ID: its type's, a `.` (which no name holds, and which sorts before any
/// character one does, so a type's members follow it), and its name.
pub fn member_id(type_name: &str, member: &str) -> String {
    format!("{}.{member}", type_id(type_name))
}

/// A directive definition's ID: `directive:auth`.
pub fn directive_id(name: &str) -> String {
    format!("directive:{name}")
}

/// Where a declaration is written, as its evidence.
pub fn evidence(at: &Location) -> Value {
    json!([{"kind": "graphql", "source": at.file, "location": {"line": at.line}}])
}

/// The reason a declaration is deprecated for (`@deprecated(reason: …)`), when it is: the specification's default
/// when it names none, and empty for an explicit `reason: null`.
pub fn deprecation(directives: &[Directive]) -> Option<String> {
    let directive = directives.iter().find(|directive| directive.name == "deprecated")?;
    let reason = directive.arguments.iter().find(|(name, _)| name == "reason");
    Some(match reason.map(|(_, value)| value) {
        Some(crate::syntax::ConstValue::String(reason)) => reason.clone(),
        // `reason: null` deprecates it without a reason, unlike leaving the reason out, which gives the default.
        Some(crate::syntax::ConstValue::Null) => String::new(),
        _ => DEFAULT_DEPRECATION.to_owned(),
    })
}

/// The attributes the directives applied to a declaration read as, one per directive in the order it first applies
/// it: `deprecated` with its reason, and every other directive by its name (`@key`) with its arguments
/// (`fields: "id"`). A directive applied more than once (a repeatable `@key`) is one attribute whose value is each
/// application's arguments in parentheses (`(fields: "id") (fields: "sku")`), so a change to any of them shows.
pub fn directive_attributes(directives: &[Directive]) -> Vec<Value> {
    let mut names: Vec<&str> = vec![];
    for directive in directives {
        if !names.contains(&directive.name.as_str()) {
            names.push(&directive.name);
        }
    }
    names
        .into_iter()
        .map(|name| {
            let applied: Vec<&Directive> = directives.iter().filter(|directive| directive.name == name).collect();
            if name == "deprecated" {
                return json!({"name": "deprecated", "value": deprecation(directives)});
            }
            let value = match applied.as_slice() {
                [once] => arguments_text(once),
                _ => applied
                    .iter()
                    .map(|directive| format!("({})", arguments_text(directive)))
                    .collect::<Vec<_>>()
                    .join(" "),
            };
            json!({"name": format!("@{name}"), "value": value})
        })
        .collect()
}

/// The contract facts every declaration shares: what kind it is, in api/v0's words and GraphQL's own. The directives
/// applied to it are its attributes (`data.attributes`), which the comparator's rules read there, so a change to one
/// shows once.
fn contract(declaration: &str, term: &str) -> Map<String, Value> {
    let mut contract = Map::new();
    contract.insert("declaration".into(), json!(declaration));
    contract.insert("term".into(), json!(term));
    contract.insert("visibility".into(), json!("public"));
    contract
}

/// A fact of the contract's `native` facts.
fn native(contract: &mut Map<String, Value>, key: &str, value: Value) {
    let facts = contract.entry("native").or_insert_with(|| json!({}));
    facts[key] = value;
}

/// An entity's `data`: its signature, attributes, description and contract.
fn data(signature: String, attributes: Vec<Value>, description: Option<&String>, contract: Map<String, Value>) -> Value {
    let mut data = json!({"signature": signature, "contract": contract});
    if !attributes.is_empty() {
        data["attributes"] = json!(attributes);
    }
    if let Some(description) = description {
        data["description"] = json!(description);
    }
    data
}

/// Keeps what a field's or directive's arguments say beside their signature in its `data.arguments`, each by its
/// argument: its description (`arguments.first.description`), and, when it applies a directive more than once, every
/// application in order (`arguments.first.directives`), so a change to either shows on the declaration though its
/// signature is the same.
fn argument_details(data: &mut Value, arguments: &[InputValue]) {
    let details: Map<String, Value> = arguments
        .iter()
        .filter_map(|argument| {
            let mut details = Map::new();
            if let Some(description) = &argument.description {
                details.insert("description".into(), json!(description));
            }
            if let Some(order) = repeated_order(&argument.directives) {
                details.insert("directives".into(), order);
            }
            (!details.is_empty()).then(|| (argument.name.clone(), Value::Object(details)))
        })
        .collect();
    if !details.is_empty() {
        data["arguments"] = Value::Object(details);
    }
}

/// The directives applied in order, as SDL writes them, when one is applied more than once: its attribute holds every
/// application, but not how they interleave with the others, which can matter to a server.
fn repeated_order(directives: &[Directive]) -> Option<Value> {
    let repeats = directives
        .iter()
        .enumerate()
        .any(|(index, directive)| directives[..index].iter().any(|earlier| earlier.name == directive.name));
    repeats.then(|| json!(directives.iter().map(directive_text).collect::<Vec<_>>()))
}

/// A declaration, with the directives applied to it in order (`data.directives`) when one is applied more than once:
/// its attribute holds every application, but not how they interleave with the others, which can matter to a server.
/// Its `data` is in the form [`numbers::parse`] reads, which the extraction's writer writes: a description that starts
/// with the integer mark is written as the schema wrote it, never as a number.
fn declaration(mut entity: Value, directives: &[Directive], description: Option<&String>) -> Declaration {
    if let Some(order) = repeated_order(directives) {
        entity["data"]["directives"] = order;
    }
    if let Ok(data) = numbers::parse(&entity["data"].to_string()) {
        entity["data"] = data;
    }
    Declaration {
        entity,
        directives: directives.to_vec(),
        description: description.cloned(),
    }
}

/// The `schema` declaration, its signature its root operation types (`schema { query: Query }`), when the schema has
/// any.
pub fn schema(schema: &Schema) -> Option<Declaration> {
    let roots = schema.roots();
    if roots.is_empty() && schema.definition.is_none() {
        return None;
    }
    let (directives, description, at) = match &schema.definition {
        Some(definition) => (definition.directives.clone(), definition.description.clone(), definition.at.clone()),
        None => (vec![], None, schema.types[&roots[0].1].at.clone()),
    };
    let listed: Vec<String> = roots.iter().map(|(operation, name)| format!("{operation}: {name}")).collect();
    let signature = if listed.is_empty() {
        "schema".to_owned()
    } else {
        format!("schema {{ {} }}", listed.join(", "))
    };
    let mut facts = contract("module", "schema");
    let by_operation: Map<String, Value> = roots.iter().map(|(operation, name)| (operation.clone(), json!(name))).collect();
    native(&mut facts, "roots", Value::Object(by_operation));
    let entity = json!({
        "id": SCHEMA_ID, "kind": "schema", "label": "schema", "confidence": "authoritative",
        "data": data(signature, directive_attributes(&directives), description.as_ref(), facts),
        "evidence": evidence(&at),
    });
    Some(declaration(entity, &directives, description.as_ref()))
}

/// A named type's signature, as its definition's first line: `type User implements Node & Entity`,
/// `union SearchResult = User | Post`.
pub fn type_signature(definition: &TypeDefinition) -> String {
    let head = format!("{} {}", definition.kind.keyword(), definition.name);
    if !definition.interfaces.is_empty() {
        return format!("{head} implements {}", definition.interfaces.join(" & "));
    }
    if definition.kind == TypeKind::Union && !definition.members.is_empty() {
        return format!("{head} = {}", definition.members.join(" | "));
    }
    head
}

/// The api/v0 kind of declaration a named type's kind is.
fn declaration_kind(kind: TypeKind) -> &'static str {
    match kind {
        TypeKind::Interface => "interface",
        TypeKind::Union => "union",
        TypeKind::Enum => "enum",
        TypeKind::Scalar | TypeKind::Object | TypeKind::Input => "type",
    }
}

/// Each named type and the members it declares, and the `contains` relationships between them.
pub fn types(schema: &Schema) -> (Vec<Declaration>, Vec<Value>) {
    let mut declarations = vec![];
    let mut relationships = vec![];
    for definition in schema.types.values() {
        let id = type_id(&definition.name);
        let mut facts = contract(declaration_kind(definition.kind), definition.kind.word());
        if !definition.interfaces.is_empty() {
            let supertypes: Vec<Value> = sorted(&definition.interfaces)
                .iter()
                .map(|interface| json!({"relation": "implements", "type": interface}))
                .collect();
            facts.insert("supertypes".into(), json!(supertypes));
        }
        if definition.kind == TypeKind::Union {
            let members = sorted(&definition.members);
            let union: Vec<Value> = members.iter().map(|member| json!({"text": member})).collect();
            facts.insert("type".into(), json!({"text": members.join(" | "), "union": union}));
        }
        let entity = json!({
            "id": id, "kind": definition.kind.word(), "label": definition.name, "confidence": "authoritative",
            "data": data(
                type_signature(definition),
                directive_attributes(&definition.directives),
                definition.description.as_ref(),
                facts,
            ),
            "evidence": evidence(&definition.at),
        });
        declarations.push(declaration(entity, &definition.directives, definition.description.as_ref()));
        let mut members = vec![];
        members.extend(definition.fields.iter().map(|field| self::field(&definition.name, field)));
        members.extend(definition.input_fields.iter().map(|field| input_field(&definition.name, field)));
        members.extend(definition.values.iter().map(|value| enum_value(&definition.name, value)));
        for member in members {
            relationships.push(relationship("contains", &id, member.id()));
            declarations.push(member);
        }
    }
    (declarations, relationships)
}

/// Names in order, for contract facts whose order GraphQL ignores (arguments, union members, interfaces, directive
/// locations), so reordering them in the source changes only the signature, which compatibility reads as presentation.
fn sorted(names: &[String]) -> Vec<String> {
    let mut names = names.to_vec();
    names.sort();
    names
}

/// Arguments as a contract's parameters, by name: GraphQL passes them by name, so their order isn't part of the contract.
fn parameters(arguments: &[InputValue]) -> Vec<Value> {
    let mut arguments: Vec<&InputValue> = arguments.iter().collect();
    arguments.sort_by(|a, b| a.name.cmp(&b.name));
    arguments.into_iter().map(parameter).collect()
}

/// An argument as a contract's parameter: optional unless a request must give it.
fn parameter(argument: &InputValue) -> Value {
    let mut parameter = json!({
        "name": argument.name, "type": {"text": type_text(&argument.ty)},
        "optional": !argument.is_required(), "variadic": false, "passing": "value",
    });
    if let Some(default) = &argument.default {
        parameter["default"] = json!(value_text(default));
    }
    parameter
}

/// The attributes an argument's directives read as on what declares it: each named by the argument
/// (`first deprecated`, `first @constraint`).
fn argument_attributes(arguments: &[InputValue]) -> Vec<Value> {
    let mut attributes = vec![];
    // By argument name, as their parameters are, so reordering arguments doesn't reorder their attributes.
    let mut arguments: Vec<&InputValue> = arguments.iter().collect();
    arguments.sort_by(|a, b| a.name.cmp(&b.name));
    for argument in arguments {
        for mut attribute in directive_attributes(&argument.directives) {
            attribute["name"] = json!(format!("{} {}", argument.name, attribute["name"].as_str().unwrap_or_default()));
            attributes.push(attribute);
        }
    }
    attributes
}

/// A field of an object or interface type: `posts(first: Int = 10): [Post!]!`.
pub fn field(type_name: &str, field: &Field) -> Declaration {
    let ty = type_text(&field.ty);
    let signature = format!("{}{}: {ty}", field.name, argument_list_text(&field.arguments));
    let mut facts = contract("field", "field");
    facts.insert("type".into(), json!({"text": ty}));
    if !field.arguments.is_empty() {
        let parameters = parameters(&field.arguments);
        facts.insert("signatures".into(), json!([{"parameters": parameters, "returns": {"text": ty}}]));
    }
    let mut attributes = directive_attributes(&field.directives);
    attributes.extend(argument_attributes(&field.arguments));
    let mut data = data(signature, attributes, field.description.as_ref(), facts);
    argument_details(&mut data, &field.arguments);
    let entity = json!({
        "id": member_id(type_name, &field.name), "kind": "field", "label": field.name, "confidence": "authoritative",
        "data": data,
        "evidence": evidence(&field.at),
    });
    declaration(entity, &field.directives, field.description.as_ref())
}

/// A field of an input type: `status: Status = DRAFT`, optional when a request may leave it out.
pub fn input_field(type_name: &str, field: &InputValue) -> Declaration {
    let mut facts = contract("field", "input-field");
    facts.insert("type".into(), json!({"text": type_text(&field.ty)}));
    if !field.is_required() {
        facts.insert("optional".into(), json!(true));
    }
    if let Some(default) = &field.default {
        native(&mut facts, "default", json!(value_text(default)));
    }
    let entity = json!({
        "id": member_id(type_name, &field.name), "kind": "field", "label": field.name, "confidence": "authoritative",
        "data": data(input_value_text(field), directive_attributes(&field.directives), field.description.as_ref(), facts),
        "evidence": evidence(&field.at),
    });
    declaration(entity, &field.directives, field.description.as_ref())
}

/// A value of an enum type: `ADMIN`.
pub fn enum_value(type_name: &str, value: &EnumValue) -> Declaration {
    let facts = contract("variant", "enum-value");
    let entity = json!({
        "id": member_id(type_name, &value.name), "kind": "value", "label": value.name, "confidence": "authoritative",
        "data": data(value.name.clone(), directive_attributes(&value.directives), value.description.as_ref(), facts),
        "evidence": evidence(&value.at),
    });
    declaration(entity, &value.directives, value.description.as_ref())
}

/// A directive definition's signature: `@auth(requires: Role = ADMIN) repeatable on OBJECT | FIELD_DEFINITION`.
pub fn directive_signature(directive: &DirectiveDefinition) -> String {
    let repeatable = if directive.repeatable { " repeatable" } else { "" };
    format!(
        "@{}{}{repeatable} on {}",
        directive.name,
        argument_list_text(&directive.arguments),
        directive.locations.join(" | ")
    )
}

/// Each directive definition.
pub fn directives(schema: &Schema) -> Vec<Declaration> {
    schema
        .directives
        .values()
        .map(|directive| {
            let mut facts = contract("macro", "directive");
            if !directive.arguments.is_empty() {
                let parameters = parameters(&directive.arguments);
                facts.insert("signatures".into(), json!([{"parameters": parameters, "returns": {"text": ""}}]));
            }
            native(&mut facts, "repeatable", json!(directive.repeatable));
            native(&mut facts, "locations", json!(sorted(&directive.locations)));
            let mut data = data(
                directive_signature(directive),
                argument_attributes(&directive.arguments),
                directive.description.as_ref(),
                facts,
            );
            argument_details(&mut data, &directive.arguments);
            let entity = json!({
                "id": directive_id(&directive.name), "kind": "directive", "label": format!("@{}", directive.name),
                "confidence": "authoritative",
                "data": data,
                "evidence": evidence(&directive.at),
            });
            declaration(entity, &[], directive.description.as_ref())
        })
        .collect()
}
