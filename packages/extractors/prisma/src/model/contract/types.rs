//! A contract column's Prisma scalar and native type: what a Prisma 7 schema with the same column declares.

use serde_json::{Map, Value};

/// The Prisma scalar a codec reads values as, by the codec's base name (`int4` of `pg/int4@1`, `timestamptz` of
/// `pg/timestamptz-temporal@1`). `None` for a codec without one.
fn scalar_of(base: &str) -> Option<&'static str> {
    Some(match base {
        "int2" | "int4" | "int" | "integer" | "smallint" | "mediumint" | "tinyint" | "serial" | "year" | "oid" => "Int",
        "int8" | "bigint" | "bigserial" => "BigInt",
        "float4" | "float8" | "float" | "double" | "real" => "Float",
        "numeric" | "decimal" | "money" => "Decimal",
        "bool" | "boolean" => "Boolean",
        "text" | "varchar" | "char" | "bpchar" | "uuid" | "citext" | "xml" | "inet" | "bit" | "varbit" | "tinytext" | "mediumtext"
        | "longtext" => "String",
        "timestamp" | "timestamptz" | "date" | "time" | "timetz" | "datetime" => "DateTime",
        "json" | "jsonb" => "Json",
        "bytea" | "blob" | "tinyblob" | "mediumblob" | "longblob" | "binary" | "varbinary" => "Bytes",
        _ => return None,
    })
}

/// The base name of a codec or database type: without its family or target (`pg/`, `sql/`), its version (`@1`) and
/// the representation it reads values as (`-temporal`, `-date`).
fn base(id: &str) -> &str {
    let id = id.split_once('@').map_or(id, |(name, _)| name);
    let id = id.rsplit_once('/').map_or(id, |(_, name)| name);
    id.split_once('-').map_or(id, |(name, _)| name)
}

/// A column's Prisma scalar: its codec's, else its database type's, else the database type itself, as the database
/// names it.
pub(super) fn scalar(codec: &str, data_type: Option<&str>) -> String {
    let database = data_type.map_or_else(|| base(codec), base);
    scalar_of(base(codec))
        .or_else(|| scalar_of(database))
        .map_or_else(|| database.to_owned(), str::to_owned)
}

/// The type each target gives a Prisma scalar when its field has no native type attribute, as Prisma 7 does: a
/// column of that type reads as having none.
fn default_type(target: &str, scalar: &str) -> Option<&'static str> {
    Some(match (target, scalar) {
        ("postgres", "String") => "text",
        ("postgres", "Int") => "int4",
        ("postgres", "BigInt") => "int8",
        ("postgres", "Float") => "float8",
        ("postgres", "Decimal") => "numeric(65,30)",
        ("postgres", "Boolean") => "bool",
        ("postgres", "DateTime") => "timestamp(3)",
        ("postgres", "Json") => "jsonb",
        ("postgres", "Bytes") => "bytea",
        ("mysql", "String") => "varchar(191)",
        ("mysql", "Int") => "int",
        ("mysql", "BigInt") => "bigint",
        ("mysql", "Float") => "double",
        ("mysql", "Decimal") => "decimal(65,30)",
        ("mysql", "Boolean") => "boolean",
        ("mysql", "DateTime") => "datetime(3)",
        ("mysql", "Json") => "json",
        ("mysql", "Bytes") => "longblob",
        _ => return None,
    })
}

/// The native type attribute (`@db.<name>`) of a database type, as Prisma 7 spells it.
fn native_name(target: &str, database: &str) -> Option<&'static str> {
    Some(match (target, database) {
        ("postgres", "text") => "Text",
        ("postgres", "varchar") => "VarChar",
        ("postgres", "char" | "bpchar") => "Char",
        ("postgres", "int2") => "SmallInt",
        ("postgres", "int4") => "Integer",
        ("postgres", "int8") => "BigInt",
        ("postgres", "float4") => "Real",
        ("postgres", "float8") => "DoublePrecision",
        ("postgres", "numeric") => "Decimal",
        ("postgres", "money") => "Money",
        ("postgres", "bool") => "Boolean",
        ("postgres", "timestamp") => "Timestamp",
        ("postgres", "timestamptz") => "Timestamptz",
        ("postgres", "date") => "Date",
        ("postgres", "time") => "Time",
        ("postgres", "timetz") => "Timetz",
        ("postgres", "json") => "Json",
        ("postgres", "jsonb") => "JsonB",
        ("postgres", "bytea") => "ByteA",
        ("postgres", "uuid") => "Uuid",
        ("postgres", "xml") => "Xml",
        ("postgres", "inet") => "Inet",
        ("postgres", "citext") => "Citext",
        ("postgres", "bit") => "Bit",
        ("postgres", "varbit") => "VarBit",
        ("postgres", "oid") => "Oid",
        ("mysql", "varchar") => "VarChar",
        ("mysql", "char") => "Char",
        ("mysql", "text") => "Text",
        ("mysql", "tinytext") => "TinyText",
        ("mysql", "mediumtext") => "MediumText",
        ("mysql", "longtext") => "LongText",
        ("mysql", "int") => "Int",
        ("mysql", "tinyint") => "TinyInt",
        ("mysql", "smallint") => "SmallInt",
        ("mysql", "mediumint") => "MediumInt",
        ("mysql", "bigint") => "BigInt",
        ("mysql", "float") => "Float",
        ("mysql", "double") => "Double",
        ("mysql", "decimal") => "Decimal",
        ("mysql", "bit") => "Bit",
        ("mysql", "date") => "Date",
        ("mysql", "datetime") => "DateTime",
        ("mysql", "timestamp") => "Timestamp",
        ("mysql", "time") => "Time",
        ("mysql", "year") => "Year",
        ("mysql", "json") => "Json",
        ("mysql", "binary") => "Binary",
        ("mysql", "varbinary") => "VarBinary",
        ("mysql", "blob") => "Blob",
        ("mysql", "tinyblob") => "TinyBlob",
        ("mysql", "mediumblob") => "MediumBlob",
        ("mysql", "longblob") => "LongBlob",
        _ => return None,
    })
}

/// The parameters a database type is written with, in the order the database writes them.
const PARAMETERS: [&str; 3] = ["length", "precision", "scale"];

/// The native type a Prisma 7 schema declares for a column of `data_type` with `params`, holding `scalar` values on
/// `target`: `None` when it is the scalar's default there (a String's `text` on PostgreSQL), or on a target without
/// native types (SQLite).
pub(super) fn native_type(
    target: &str,
    scalar: &str,
    data_type: Option<&str>,
    params: Option<&Map<String, Value>>,
) -> Option<(String, Vec<String>)> {
    let database = base(data_type?);
    let args: Vec<String> = PARAMETERS
        .iter()
        .filter_map(|name| params.and_then(|params| params.get(*name)).and_then(Value::as_u64))
        .map(|value| value.to_string())
        .collect();
    let written = if args.is_empty() {
        database.to_owned()
    } else {
        format!("{database}({})", args.join(","))
    };
    if default_type(target, scalar) == Some(written.as_str()) {
        return None;
    }
    let name = native_name(target, database)?;
    Some((name.to_owned(), args))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn review_oid_is_a_prisma_int() {
        assert_eq!(scalar("pg/oid@1", Some("pg/oid")), "Int");
        assert_eq!(scalar("unknown", Some("pg/oid")), "Int");
        assert_eq!(
            native_type("postgres", "Int", Some("pg/oid"), None),
            Some(("Oid".to_owned(), vec![]))
        );
    }

    #[test]
    fn codecs_read_as_prisma_scalars_and_a_scalars_default_type_as_no_native_type() {
        assert_eq!(scalar("pg/int4@1", Some("pg/int4")), "Int");
        assert_eq!(scalar("sql/varchar@1", Some("pg/varchar")), "String");
        assert_eq!(scalar("pg/timestamptz-temporal@1", Some("pg/timestamptz")), "DateTime");
        assert_eq!(scalar("sqlite/bigint@1", Some("sqlite/integer")), "BigInt");
        assert_eq!(scalar("pg/vector@1", Some("pg/vector")), "vector");
        let params = |value: Value| value.as_object().cloned();
        assert_eq!(native_type("postgres", "String", Some("pg/text"), None), None);
        let precision = params(json!({"precision": 3}));
        assert_eq!(native_type("postgres", "DateTime", Some("pg/timestamp"), precision.as_ref()), None);
        let length = params(json!({"length": 160}));
        assert_eq!(
            native_type("postgres", "String", Some("pg/varchar"), length.as_ref()),
            Some(("VarChar".to_owned(), vec!["160".to_owned()]))
        );
        let numeric = params(json!({"precision": 10, "scale": 2}));
        assert_eq!(
            native_type("postgres", "Decimal", Some("pg/numeric"), numeric.as_ref()),
            Some(("Decimal".to_owned(), vec!["10".to_owned(), "2".to_owned()]))
        );
        let varchar = params(json!({"length": 191}));
        assert_eq!(native_type("mysql", "String", Some("mysql/varchar"), varchar.as_ref()), None);
        assert_eq!(native_type("sqlite", "Int", Some("sqlite/integer"), None), None);
    }
}
