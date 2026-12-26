//! Finding and reading a Prisma 8 project's committed contract, `contract.json`: what Prisma emits from a schema marked
//! `// use prisma-8`, deterministic and versioned, which the project commits. Reading it runs nothing. If it is out of
//! date with the schema, so is the extraction.

use crate::failure;
use anyhow::Result;
use projections_extractor_sdk::{Context, Diagnostic, fail};
use serde_json::Value;

/// The newest contract `formatVersion` this crate reads.
pub(crate) const NEWEST_FORMAT_VERSION: u64 = 1;

/// The contract's file name when Prisma writes it for a folder of schema files, or to a configured `output` folder.
const CONTRACT: &str = "contract.json";

/// Folders whose contracts are Prisma's own (migration snapshots) or installed packages', never the project's.
const NOT_THE_PROJECTS: [&str; 2] = ["node_modules", "migrations"];

/// Where Prisma writes the contract of `schema` without an `output` in its config: beside it, with its extension
/// `.json` (`prisma/contract.prisma` is `prisma/contract.json`), or the folder's `contract.json`.
fn beside(schema: &str) -> [String; 2] {
    let (folder, file) = schema.rsplit_once('/').map_or(("", schema), |(folder, file)| (folder, file));
    let stem = file.rsplit_once('.').map_or(file, |(stem, _)| stem);
    let at = |name: &str| {
        if folder.is_empty() {
            name.to_owned()
        } else {
            format!("{folder}/{name}")
        }
    };
    [at(&format!("{stem}.json")), at(CONTRACT)]
}

/// Whether `file` may be the project's contract: a `contract.json` outside migrations and installed packages.
fn is_candidate(file: &str) -> bool {
    let segments: Vec<&str> = file.split('/').collect();
    segments.last() == Some(&CONTRACT) && !segments.iter().any(|segment| NOT_THE_PROJECTS.contains(segment))
}

/// The failure of a Prisma 8 schema whose contract the revision doesn't have.
fn missing(schema: &str) -> anyhow::Error {
    let [expected, _] = beside(schema);
    fail(
        "A Prisma 8 schema is read from the contract Prisma emits from it, which the revision doesn't have: run `prisma contract emit` and commit the contract.json it writes",
        Some(
            Diagnostic::new(format!(
                "This file opts into Prisma 8, and its contract, {expected}, isn't committed"
            ))
            .at(schema, None),
        ),
    )
}

/// The repository-relative path of the contract the Prisma 8 schema files `marked` are emitted to: the one beside them
/// that Prisma writes by default, else the revision's only `contract.json` (one a config's `output` put elsewhere).
pub(crate) fn locate(files: &[String], marked: &[String]) -> Result<String> {
    let present = |path: &String| files.contains(path);
    let mut found: Vec<String> = marked
        .iter()
        .filter_map(|schema| beside(schema).into_iter().find(present))
        .collect();
    found.sort();
    found.dedup();
    if found.len() > 1 {
        return Err(fail(
            "Several Prisma 8 schemas, each with its own contract, are read as one: name the one to read with inputs.schema",
            Some(Diagnostic::new(format!("Their contracts are {}", found.join(", "))).at(&marked[0], None)),
        ));
    }
    if let Some(path) = found.pop() {
        return Ok(path);
    }
    let candidates: Vec<&String> = files.iter().filter(|file| is_candidate(file)).collect();
    match candidates.as_slice() {
        [only] => Ok((*only).clone()),
        _ => Err(missing(&marked[0])),
    }
}

/// The failure of a contract that can't be read, for `reason`.
fn unreadable(path: &str, reason: impl std::fmt::Display) -> anyhow::Error {
    fail(
        "A Prisma 8 contract.json can't be read: emit it again with `prisma contract emit` and commit it",
        Some(Diagnostic::new(reason.to_string()).at(path, None)),
    )
}

/// The contract at `path`, read: JSON of a format version this crate reads, for an SQL database. Prisma's own readers
/// refuse a newer format version before they read anything else, and so does this.
pub(crate) fn parse(path: &str, text: &str) -> Result<Value> {
    let value: Value = serde_json::from_str(text).map_err(|error| unreadable(path, format!("It isn't JSON: {error}")))?;
    if !value.is_object() {
        return Err(unreadable(path, "It holds no JSON object"));
    }
    let version = match value.get("formatVersion") {
        None => return Err(unreadable(path, "It has no formatVersion: a Prisma 8 pre-release wrote it")),
        Some(version) => version.as_u64().filter(|version| *version >= 1),
    };
    let Some(version) = version else {
        return Err(unreadable(
            path,
            format!("Its formatVersion {} isn't a format version", value["formatVersion"]),
        ));
    };
    if version > NEWEST_FORMAT_VERSION {
        return Err(fail(
            "A Prisma 8 contract.json is of a format newer than this prisma-schema reads: update Projections",
            Some(
                Diagnostic::new(format!(
                    "It has formatVersion {version}; this prisma-schema reads {NEWEST_FORMAT_VERSION}"
                ))
                .at(path, None),
            ),
        ));
    }
    let family = value.get("targetFamily").and_then(Value::as_str);
    if family != Some("sql") {
        let family = family.map_or_else(|| "no".to_owned(), |family| format!("{family:?}"));
        return Err(fail(
            "prisma-schema reads Prisma 8 contracts for SQL databases (PostgreSQL, MySQL and SQLite), and this one isn't: MongoDB contracts aren't supported",
            Some(Diagnostic::new(format!("The contract has {family} targetFamily")).at(path, None)),
        ));
    }
    if !value.get("target").and_then(Value::as_str).is_some_and(|target| !target.is_empty()) {
        return Err(unreadable(path, "It names no target database"));
    }
    let Some(namespaces) = value.pointer("/storage/namespaces").and_then(Value::as_object) else {
        return Err(unreadable(path, "It has no storage namespaces"));
    };
    for (name, namespace) in namespaces {
        if !namespace.get("entries").is_some_and(Value::is_object) {
            return Err(unreadable(path, format!("Storage namespace {name:?} has no entries object")));
        }
    }
    Ok(value)
}

/// Reads the contract at `path` in the revision `cx` examines.
pub(crate) fn read(cx: &Context, path: &str) -> Result<String> {
    cx.read_source(path).map_err(|error| {
        failure::failing(
            "A Prisma 8 contract.json can't be read as text: emit it again with `prisma contract emit`",
            Some(path),
            error,
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn review_namespace_requires_object_entries() {
        for namespace in [serde_json::json!({}), serde_json::json!({"entries": []})] {
            let contract = serde_json::json!({
                "formatVersion": 1, "targetFamily": "sql", "target": "postgres",
                "storage": {"namespaces": {"public": namespace}}
            });
            assert!(parse("contract.json", &contract.to_string()).is_err());
        }
    }

    #[test]
    fn a_schemas_contract_is_beside_it_as_prisma_writes_it() {
        assert_eq!(
            beside("prisma/contract.prisma"),
            ["prisma/contract.json".to_owned(), "prisma/contract.json".to_owned()]
        );
        assert_eq!(beside("schema.prisma"), ["schema.json".to_owned(), "contract.json".to_owned()]);
        assert!(is_candidate("db/contract.json"));
        assert!(!is_candidate("migrations/snapshots/abc/contract.json"));
        assert!(!is_candidate("node_modules/x/contract.json"));
    }
}
