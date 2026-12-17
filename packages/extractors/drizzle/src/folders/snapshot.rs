use super::{Migration, ROOT};
use crate::model::{At, Dialect, Row};
use anyhow::{Context as _, Result, bail};
use serde_json::Value;

fn valid_row(value: &Value) -> bool {
    match value["entityType"].as_str() {
        Some("tables" | "views" | "enums") => value["name"].is_string(),
        Some("columns") => value["name"].is_string() && value["table"].is_string() && value["type"].is_string(),
        Some(kind) => !kind.is_empty(),
        None => false,
    }
}

pub(super) fn row_of(value: &Value, at: At) -> Option<Row> {
    if !valid_row(value) {
        return None;
    }
    let mut fields = value.as_object()?.clone();
    let kind = fields.remove("entityType")?.as_str()?.to_owned();
    Some(Row { kind, fields, at })
}

/// Checks a single snapshot without looking up its parents.
pub fn is_snapshot(snapshot: &Value) -> bool {
    validate(snapshot, "snapshot").is_ok()
}

fn validate(snapshot: &Value, path: &str) -> Result<Dialect> {
    let name = snapshot["dialect"].as_str().unwrap_or_default();
    let dialect = Dialect::named(name).with_context(|| format!("{path} has an unsupported drizzle-kit dialect {name:?}"))?;
    let supported = match dialect {
        Dialect::Postgresql => "10",
        Dialect::Mysql => "6",
        Dialect::Sqlite => "7",
    };
    if snapshot["version"] != supported {
        bail!(
            "{path} has {} snapshot version {}, expected {supported} for drizzle-kit 1.0",
            dialect.name(),
            snapshot["version"]
        );
    }
    if snapshot["id"].as_str().is_none_or(|id| id.is_empty() || id == ROOT) {
        bail!("{path} has an invalid snapshot id");
    }
    let parents = snapshot["prevIds"]
        .as_array()
        .with_context(|| format!("{path} must have a prevIds array"))?;
    if parents.iter().any(|id| id.as_str().is_none_or(str::is_empty)) || (parents.len() > 1 && parents.iter().any(|id| id == ROOT)) {
        bail!("{path} has invalid parent IDs in prevIds");
    }
    let diff = match (dialect, snapshot.get("type")) {
        (Dialect::Postgresql, Some(kind)) if kind == "base" => false,
        (Dialect::Postgresql, Some(kind)) if kind == "diff" => true,
        (Dialect::Mysql | Dialect::Sqlite, None) => false,
        _ => bail!("{path} has an invalid snapshot type for {}", dialect.name()),
    };
    if dialect == Dialect::Postgresql && !diff && (parents.len() != 1 || parents[0] != ROOT) {
        bail!("{path} must name the zero ID as the parent of a PostgreSQL base snapshot");
    }
    if diff {
        if !snapshot["deltas"].is_array() || snapshot.get("ddl").is_some() || parents.is_empty() || parents[0] == ROOT {
            bail!("{path} must have a parent snapshot and a deltas array for a PostgreSQL diff");
        }
    } else {
        if snapshot.get("deltas").is_some() || !snapshot["ddl"].is_array() {
            bail!("{path} must have a ddl array for a full snapshot");
        }
        if let Some(index) = snapshot["ddl"]
            .as_array()
            .and_then(|rows| rows.iter().position(|row| !valid_row(row)))
        {
            bail!("{path} has an invalid ddl row at index {index}");
        }
    }
    Ok(dialect)
}

/// All snapshots in a migration history must use the same supported dialect.
pub fn dialect(migrations: &[Migration]) -> Result<Dialect> {
    let (first, rest) = migrations.split_first().context("No drizzle-kit snapshots found")?;
    let dialect = validate(first.snapshot, first.path)?;
    for migration in rest {
        if validate(migration.snapshot, migration.path)? != dialect {
            bail!("{} and {} use different drizzle-kit dialects", first.path, migration.path);
        }
    }
    Ok(dialect)
}
