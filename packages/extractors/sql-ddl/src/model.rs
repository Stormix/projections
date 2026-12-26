//! Model: the schema so far as `database/v0` entities and relationships, through the SDK's
//! [`Emitter`](projections_extractor_sdk::database::Emitter), as the `database` renderer draws them.
//!
//! IDs: `table:<name>`, `view:<name>` and `enum:<name>`, each name as the schema declares it without the dialect's
//! default schema (PostgreSQL's `public.`; `billing.invoices` keeps its own, see [`crate::names`]);
//! `column:<table ID>/<name>`, by the name the column was declared with; and
//! `constraint:<table ID>/<kind>/<name, else expression, else columns>`, with a foreign key's
//! `constraint:<table ID>/foreign-key/<columns>/<target ID>`. Items an extension adds use prefixes of their own.
//!
//! A table, view or enum in a schema other than the dialect's default names it in `data.namespace` (`billing`): a
//! table's or view's from its name, an enum's as its definition named it.

use crate::names;
use crate::schema::{BY_COLUMN, Column, Constraint, ForeignKey, Identity, Schema, Table, same};
use crate::values::object;
use projections_extractor_sdk::database::{self as db, Emitter, Origin, item_id};
use projections_extractor_sdk::stable;
use serde_json::{Map, Value, json};
use sqlparser::ast::{ArrayElemTypeDef, DataType};
use std::borrow::Cow;

/// The ID of a table, or a view's: `table:<name>`, `view:<name>`.
pub fn table_id(table: &Table) -> String {
    item_id(if table.view { "view" } else { "table" }, &[&table.name])
}

/// The ID of the enum type `name`: `enum:<name>`.
pub fn enum_id(name: &str) -> String {
    item_id("enum", &[name])
}

/// A user-defined type's name, an array's element's included: `public."Status"[]` is `Status`.
pub fn custom_type(data_type: &DataType) -> Option<String> {
    match data_type {
        DataType::Custom(name, _) => Some(object(name)),
        DataType::Array(
            ArrayElemTypeDef::AngleBracket(element)
            | ArrayElemTypeDef::SquareBracket(element, _)
            | ArrayElemTypeDef::Parenthesis(element)
            | ArrayElemTypeDef::ParenthesisNotNull(element)
            | ArrayElemTypeDef::Qualified(element, _),
        ) => custom_type(element),
        _ => None,
    }
}

/// The type a column shows: its SQL type lower-cased (`varchar(120)`, `timestamp with time zone`, `text[]`,
/// `number(10)`) but for its quoted values (`enum('Draft','Sent')`), and a type `enums` declares by its own name
/// (`Status`, `mood[]`).
pub fn shown_type(data_type: &DataType, enums: &[&str]) -> String {
    let written = data_type.to_string();
    match custom_type(data_type).filter(|name| enums.contains(&name.as_str())) {
        Some(name) => {
            let arrays = written.matches("[]").count();
            format!("{name}{}", "[]".repeat(arrays))
        }
        None => lower_outside_quotes(&custom_arguments(data_type).unwrap_or(written)),
    }
}

/// A type of the dialect's own that the parser keeps by name and arguments, written as the dialect writes it: Oracle's
/// `VARCHAR2(320 CHAR)` has one argument and its length semantics, not two arguments.
fn custom_arguments(data_type: &DataType) -> Option<String> {
    let DataType::Custom(name, arguments) = data_type else {
        return None;
    };
    if arguments.is_empty() {
        return None;
    }
    let mut written: Vec<String> = Vec::new();
    for argument in arguments.iter().map(ToString::to_string) {
        match (argument.to_ascii_uppercase().as_str(), written.last_mut()) {
            ("CHAR" | "BYTE", Some(last)) => {
                last.push(' ');
                last.push_str(&argument);
            }
            _ => written.push(argument),
        }
    }
    Some(format!("{name}({})", written.join(", ")))
}

/// `text` lower-cased outside its single-quoted strings, whose case is their value's.
fn lower_outside_quotes(text: &str) -> String {
    let mut quoted = false;
    text.chars()
        .map(|c| {
            if c == '\'' {
                quoted = !quoted;
            }
            if quoted { c } else { c.to_ascii_lowercase() }
        })
        .collect()
}

/// Whether a type is PostgreSQL's `serial`, `bigserial` or `smallserial`, which a sequence fills.
pub fn serial(data_type: &DataType) -> bool {
    const SERIALS: [&str; 6] = ["serial", "serial2", "serial4", "serial8", "smallserial", "bigserial"];
    SERIALS.contains(&data_type.to_string().to_ascii_lowercase().as_str())
}

/// A column's data, beside the `table` the emitter adds: `type`, `nullable`, `primaryKey`, `hasDefault`, `default` (as
/// written), `autoIncrement`, a generated column's `generated` and `stored`, and its options (`comment`, `collation`,
/// and whatever a stage adds).
pub fn column_data(column: &Column, enums: &[&str]) -> Map<String, Value> {
    let mut data = Map::new();
    data.insert("type".into(), json!(shown_type(&column.data_type, enums)));
    data.insert("nullable".into(), json!(column.nullable));
    data.insert("primaryKey".into(), json!(column.primary_key));
    data.insert("hasDefault".into(), json!(column.default.is_some()));
    data.insert("default".into(), column.default.as_ref().map_or(Value::Null, |d| json!(d.text)));
    data.insert(
        "autoIncrement".into(),
        json!(column.identity.is_some() || serial(&column.data_type)),
    );
    if column.identity == Some(Identity::Identity) {
        data.insert("identity".into(), json!(true));
    }
    if let Some(generated) = &column.generated {
        data.insert("generated".into(), json!(generated.expression));
        data.insert("stored".into(), json!(generated.stored));
    }
    for (key, value) in &column.options {
        data.insert(key.clone(), value.clone());
    }
    data
}

/// The namespace (schema) a table's or view's `name` is in, when it names one: `billing.invoices` is in
/// `billing`, `"my.schema".invoices` in `my.schema`, and a catalog's `sales.billing.invoices` in `sales.billing`.
pub fn namespace(name: &str) -> Option<String> {
    let (schema, _) = names::split(name);
    let schema = schema?;
    Some(match names::split(schema) {
        (None, part) => names::unquoted(part).into_owned(),
        _ => schema.to_owned(),
    })
}

/// `data` with the `namespace` the item `name` is in, when it names one.
fn with_namespace(mut data: Map<String, Value>, name: &str) -> Map<String, Value> {
    if let Some(namespace) = namespace(name) {
        data.insert("namespace".into(), json!(namespace));
    }
    data
}

/// A table's or view's data: the `namespace` it's in, when it names one, its options, and its other settings as
/// written (`options`).
pub fn table_data(table: &Table) -> Map<String, Value> {
    let mut data = with_namespace(table.data.clone(), &table.name);
    crate::schema::clear_replay_data(&mut data);
    if !table.settings.is_empty() {
        data.insert("options".into(), json!(table.settings.join(" ")));
    }
    data
}

/// The SDK constraint a key, index or check is drawn as: told apart by its name, else its expression, else its
/// columns. An unnamed partial index also needs its predicate, separate from the expression or columns.
pub fn constraint(item: &Constraint) -> db::Constraint<'_> {
    let expression = item.data.get("expression").and_then(Value::as_str);
    let mut drawn = match (item.kind, &item.name) {
        ("primary-key", None) => db::Constraint::primary_key(&item.columns),
        (kind, Some(name)) => db::Constraint::new(kind, name.clone(), name.clone(), &item.columns),
        (kind, None) => {
            let discriminator = expression.map_or_else(|| columns_discriminator(item), str::to_owned);
            let label = match expression {
                Some(expression) if item.columns.is_empty() => format!("{kind} ({expression})"),
                _ => format!("{kind} ({})", item.columns.join(", ")),
            };
            db::Constraint::new(kind, discriminator, label, &item.columns)
        }
    };
    let mut data = Map::new();
    data.insert("databaseName".into(), json!(item.name));
    data.extend(item.data.clone());
    crate::schema::clear_replay_data(&mut data);
    drawn.data = data;
    drawn
}

// Preserve the source in data.where. Only a collision suffix needs a stable spelling.
fn predicate_id(predicate: &str) -> String {
    use sqlparser::{
        ast::{BinaryOperator as Op, Expr},
        dialect::PostgreSqlDialect,
        parser::Parser,
        tokenizer::Token,
    };
    // pg_dump wraps individual comparisons even inside long chains. Walk only
    // boolean operands, retaining parentheses around groups and other expressions.
    fn normalize(expr: &mut Expr) {
        let mut pending = vec![expr];
        while let Some(term) = pending.pop() {
            let mut inner = &*term;
            while let Expr::Nested(nested) = inner {
                inner = nested;
            }
            if matches!(term, Expr::Nested(_))
                && matches!(
                    inner,
                    Expr::BinaryOp {
                        op: Op::Eq | Op::NotEq | Op::Lt | Op::LtEq | Op::Gt | Op::GtEq,
                        ..
                    }
                )
            {
                *term = inner.clone();
                continue;
            }
            let mut group = term;
            while let Expr::Nested(nested) = group {
                group = nested;
            }
            if let Expr::BinaryOp {
                left,
                op: Op::And | Op::Or,
                right,
            } = group
            {
                pending.push(left);
                pending.push(right);
            }
        }
    }
    if let Ok(mut parser) = Parser::new(&PostgreSqlDialect {}).try_with_sql(predicate)
        && let Ok(mut expr) = parser.parse_expr()
        && parser.peek_token().token == Token::EOF
    {
        while let Expr::Nested(inner) = expr {
            expr = *inner;
        }
        normalize(&mut expr);
        return expr.to_string();
    }
    predicate.to_owned()
}

/// What tells an unnamed key or index on columns apart: its columns, and, when they have collations, each column's
/// options ([`BY_COLUMN`]): `a COLLATE "C"`, `a COLLATE "POSIX"` and `a COLLATE "C" DESC` are three indexes.
fn columns_discriminator(item: &Constraint) -> String {
    if !item.data.contains_key("collation") {
        return stable(&json!(item.columns));
    }
    let options: Map<String, Value> = BY_COLUMN
        .iter()
        .filter_map(|key| item.data.get(*key).map(|value| ((*key).to_owned(), value.clone())))
        .collect();
    stable(&json!([item.columns, options]))
}

/// A primary key with each of its columns once: one listed twice (SQLite's `PRIMARY KEY (a COLLATE NOCASE, a)`) is
/// a key on that column.
fn drawn_once(item: &Constraint, case_insensitive: bool) -> Cow<'_, Constraint> {
    let repeated = |at: usize| {
        item.columns[..at]
            .iter()
            .any(|other| same(other, &item.columns[at], case_insensitive))
    };
    if item.kind != "primary-key" || !(0..item.columns.len()).any(repeated) {
        return Cow::Borrowed(item);
    }
    let mut once = item.clone();
    once.columns = (0..item.columns.len())
        .filter(|at| !repeated(*at))
        .map(|at| item.columns[at].clone())
        .collect();
    Cow::Owned(once)
}

/// A foreign key's data, beside its `table`, `type`, `columns`, `target` and `references`: `databaseName`,
/// `onDelete`, `onUpdate`, and `notValid` and `deferrable` when set.
pub fn foreign_key_data(key: &ForeignKey) -> Map<String, Value> {
    let mut data = Map::new();
    data.insert("databaseName".into(), json!(key.name));
    data.insert("onDelete".into(), json!(key.on_delete));
    data.insert("onUpdate".into(), json!(key.on_update));
    data.extend(key.data.clone());
    crate::schema::clear_replay_data(&mut data);
    data
}

struct Drawn<'t> {
    id: String,
    table: &'t Table,
}

impl db::Table for Drawn<'_> {
    fn id(&self) -> &str {
        &self.id
    }

    /// Whether it has the column `name`, as declared: a column's ID is by that name, so a link by another spelling
    /// would point at nothing ([`Schema::finish`] names every column so).
    fn has_column(&self, name: &str) -> bool {
        self.table.columns.iter().any(|column| column.name == name)
    }
}

fn origin<'a>(evidence: &'a str, origin: &'a crate::schema::Origin) -> Origin<'a> {
    Origin::new(evidence, &origin.source, origin.line)
}

/// Draws `schema` into `emitter`: each enum, table and view with its columns, keys, indexes and checks, then the
/// foreign keys between them, each with evidence of kind `evidence` (the extractor's name).
pub fn draw(schema: &Schema, evidence: &str, emitter: &mut Emitter) {
    for item in &schema.enums {
        emitter.entity(
            "enum",
            enum_id(&item.name),
            &item.name,
            Value::Object(item.data.clone()),
            origin(evidence, &item.origin),
        );
    }
    let enums: Vec<&str> = schema.enums.iter().map(|e| e.name.as_str()).collect();
    let drawn: Vec<Drawn> = schema
        .tables
        .iter()
        .map(|table| Drawn {
            id: table_id(table),
            table,
        })
        .collect();
    for card in &drawn {
        let table = card.table;
        let kind = if table.view { "view" } else { "table" };
        emitter.entity(
            kind,
            card.id.clone(),
            &table.name,
            Value::Object(table_data(table)),
            origin(evidence, &table.origin),
        );
        for column in &table.columns {
            let at = origin(evidence, &column.origin);
            let Some(id) = emitter.column(card, &column.name, column_data(column, &enums), at) else {
                continue;
            };
            if let Some(name) = custom_type(&column.data_type) {
                let target = enum_id(&name);
                if emitter.has(&target) {
                    emitter.relationship("enum-type", &id, &target, "", Map::new(), at);
                }
            }
        }
        let mut first = std::collections::HashMap::new();
        for item in &table.constraints {
            let item = drawn_once(item, table.case_insensitive);
            let mut drawn = constraint(&item);
            if item.name.is_none() && matches!(item.kind, "index" | "unique") {
                // The first declaration already had an ID in earlier releases.
                // A later plain index can collide with a partial one, too.
                let predicate = item.data.get("where").and_then(Value::as_str).map(predicate_id);
                let original = first
                    .entry((item.kind, drawn.discriminator.clone()))
                    .or_insert_with(|| predicate.clone());
                if *original != predicate {
                    drawn.discriminator.push(predicate.unwrap_or_default());
                }
            }
            emitter.constraint(card, drawn, origin(evidence, &item.origin));
        }
    }
    for key in &schema.foreign_keys {
        let Some(from) = drawn.iter().find(|card| schema.same(&card.table.name, &key.from)) else {
            continue;
        };
        let target = drawn.iter().find(|card| schema.same(&card.table.name, &key.to) && !card.table.view);
        let named = target.map_or_else(|| item_id("table", &[&key.to]), |card| card.id.clone());
        let target: Option<&dyn db::Table> = target.map(|card| card as &dyn db::Table);
        let mut drawn = db::ForeignKey::new(&key.columns, &key.references, target, &named).with_data(foreign_key_data(key));
        // Another key from the same columns to the same table: told apart by its name, else what it references.
        let mut parts = vec![from.id.as_str(), db::FOREIGN_KEY];
        parts.extend(drawn.discriminator.iter().map(String::as_str));
        if emitter.has(&item_id("constraint", &parts)) {
            drawn
                .discriminator
                .push(key.name.clone().unwrap_or_else(|| stable(&json!(key.references))));
        }
        emitter.foreign_key(from, drawn, origin(evidence, &key.origin));
    }
}

/// The entities and relationships of `schema`, with evidence of kind `evidence`.
pub fn extraction(schema: &Schema, evidence: &str) -> (Vec<Value>, Vec<Value>) {
    let mut emitter = Emitter::new();
    draw(schema, evidence, &mut emitter);
    emitter.finish()
}

#[cfg(test)]
mod tests {
    use super::namespace;

    #[test]
    fn table_data_omits_replay_state_even_before_finish() {
        let mut table = super::Table::default();
        table.data.insert("\0sql-ddl:last-key-id".into(), 1.into());
        table.data.insert("temporary".into(), true.into());
        let data = super::table_data(&table);
        assert_eq!(data.len(), 1);
        assert_eq!(data["temporary"], true);
    }

    #[test]
    fn a_name_s_namespace_is_its_schema_or_its_qualified_schema() {
        assert_eq!(namespace("invoices"), None);
        assert_eq!(namespace("\"main.users\""), None);
        assert_eq!(namespace("billing.invoices").as_deref(), Some("billing"));
        assert_eq!(namespace("\"my.schema\".invoices").as_deref(), Some("my.schema"));
        assert_eq!(namespace("sales.billing.invoices").as_deref(), Some("sales.billing"));
    }
}
