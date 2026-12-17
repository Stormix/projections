//! MySQL and SQLite snapshots contain the full schema in `ddl`. For PostgreSQL,
//! follow the first parent in `prevIds` back to the base, then replay `deltas` in order.

mod branches;
mod snapshot;
mod store;

use self::snapshot::row_of;
pub use self::snapshot::{dialect, is_snapshot};
use self::store::{Store, parse_key};
use crate::model::{At, Dialect, Row};
use anyhow::{Context as _, Result, bail};
use projections_extractor_sdk::{KeyLines, json_pointer};
use serde_json::Value;
use std::collections::{BTreeSet, HashMap};

pub const SNAPSHOT: &str = "snapshot.json";

/// drizzle-kit uses the nil UUID as the first snapshot's parent.
const ROOT: &str = "00000000-0000-0000-0000-000000000000";

pub struct Migration<'a> {
    /// Position in [`crate::Database::snapshots`] for source links.
    pub index: usize,
    pub folder: &'a str,
    pub path: &'a str,
    pub snapshot: &'a Value,
    pub lines: &'a KeyLines,
}

impl Migration<'_> {
    fn id(&self) -> &str {
        self.snapshot["id"].as_str().unwrap_or_default()
    }

    fn parents(&self) -> Vec<&str> {
        self.snapshot["prevIds"]
            .as_array()
            .map(|ids| ids.iter().filter_map(Value::as_str).filter(|id| *id != ROOT).collect())
            .unwrap_or_default()
    }

    fn is_diff(&self) -> bool {
        self.snapshot["deltas"].is_array()
    }

    fn at(&self, pointer: &[&str]) -> At {
        At {
            snapshot: self.index,
            line: self.lines.nearest(&json_pointer(pointer)).unwrap_or(1),
        }
    }

    fn ddl(&self) -> Result<Vec<Row>> {
        let rows = self.snapshot["ddl"].as_array().map(Vec::as_slice).unwrap_or_default();
        rows.iter()
            .enumerate()
            .map(|(index, row)| {
                row_of(row, self.at(&["ddl", &index.to_string(), "name"]))
                    .with_context(|| format!("{} has an invalid ddl row at index {index}", self.path))
            })
            .collect()
    }

    fn apply(&self, store: &mut Store) -> Result<()> {
        let deltas = self.snapshot["deltas"].as_array().map(Vec::as_slice).unwrap_or_default();
        for (index, delta) in deltas.iter().enumerate() {
            let position = index.to_string();
            let op = delta["op"].as_str().unwrap_or_default();
            if op == "create" {
                let row = row_of(&delta["row"], self.at(&["deltas", &position, "row", "name"]))
                    .with_context(|| format!("{} has an invalid create at delta {index}", self.path))?;
                store.create(row).with_context(|| format!("Cannot replay {}", self.path))?;
                continue;
            }
            let key = delta["key"]
                .as_str()
                .and_then(parse_key)
                .with_context(|| format!("{} has an invalid key at delta {index}", self.path))?;
            let found = match op {
                "drop" => store.drop(&key),
                "alter" | "rename" => {
                    let set = delta["set"]
                        .as_object()
                        .with_context(|| format!("{} has no set at delta {index}", self.path))?;
                    store
                        .alter(&key, set, self.at(&["deltas", &position, "key"]))
                        .with_context(|| format!("Cannot replay {}", self.path))?
                }
                _ => bail!("{} has an unsupported operation {op:?} at delta {index}", self.path),
            };
            // Another branch may have already dropped the target.
            if !found {
                store.diagnostics.push(format!(
                    "{} skipped {op} at delta {index} because {} {} was missing",
                    self.path, key.0, key.1
                ));
            }
        }
        Ok(())
    }
}

fn history<'a>(by_id: &HashMap<&str, &'a Migration<'a>>, ids: &[&'a str], known: &BTreeSet<&'a str>) -> Result<BTreeSet<&'a str>> {
    let mut found = BTreeSet::new();
    let mut stack: Vec<&str> = ids.to_vec();
    while let Some(id) = stack.pop() {
        if found.contains(id) || known.contains(id) {
            continue;
        }
        let migration = lookup(by_id, id)?;
        found.insert(migration.id());
        stack.extend(migration.parents());
    }
    Ok(found)
}

fn lookup<'a>(by_id: &HashMap<&str, &'a Migration<'a>>, id: &str) -> Result<&'a Migration<'a>> {
    by_id
        .get(id)
        .copied()
        .with_context(|| format!("the snapshot {id} it follows is missing from the migrations folder"))
}

// The first parent already includes any changes shared by the branches.
fn merge(store: &mut Store, migrations: &[Migration], by_id: &HashMap<&str, &Migration>, parents: &[&str]) -> Result<()> {
    let Some((first, others)) = parents.split_first() else {
        return Ok(());
    };
    if others.is_empty() {
        return Ok(());
    }
    let known = history(by_id, &[first], &BTreeSet::new())?;
    let rest = history(by_id, others, &known)?;
    for migration in migrations
        .iter()
        .filter(|migration| rest.contains(migration.id()) && migration.is_diff())
    {
        migration.apply(store)?;
    }
    Ok(())
}

fn rebuild(migrations: &[Migration], by_id: &HashMap<&str, &Migration>, id: &str) -> Result<Store> {
    let mut diffs = vec![];
    let mut migration = lookup(by_id, id)?;
    while migration.is_diff() {
        diffs.push(migration);
        let Some(first) = migration.parents().first().copied() else {
            bail!("{} changes a schema, but names no snapshot before it", migration.path);
        };
        migration = lookup(by_id, first).with_context(|| format!("Cannot rebuild the schema of {}", migration.path))?;
    }
    let mut store = Store::default();
    for row in migration.ddl()? {
        store.push(row);
    }
    for diff in diffs.into_iter().rev() {
        merge(&mut store, migrations, by_id, &diff.parents())?;
        diff.apply(&mut store)?;
    }
    Ok(store)
}

// One branch can have a valid tip while another contains a cycle.
fn tips<'a>(migrations: &'a [Migration], by_id: &HashMap<&str, &'a Migration>) -> Result<Vec<&'a str>> {
    let mut children = HashMap::new();
    for migration in migrations {
        for parent in migration.parents() {
            lookup(by_id, parent).with_context(|| format!("Cannot rebuild the schema of {}", migration.path))?;
            *children.entry(parent).or_insert(0usize) += 1;
        }
    }
    let leaves: Vec<_> = migrations
        .iter()
        .rev()
        .map(Migration::id)
        .filter(|id| !children.contains_key(id))
        .collect();
    let mut pending = leaves.clone();
    while let Some(id) = pending.pop() {
        for parent in by_id[id].parents() {
            let count = children.get_mut(parent).expect("every parent was counted");
            *count -= 1;
            if *count == 0 {
                pending.push(parent);
            }
        }
    }
    if let Some(migration) = migrations
        .iter()
        .find(|migration| children.get(migration.id()).is_some_and(|count| *count > 0))
    {
        bail!("{} has a cycle in its snapshot history", migration.path);
    }
    Ok(leaves)
}

/// Rebuild the latest schema, combining compatible PostgreSQL branches.
/// MySQL and SQLite need a single latest full snapshot.
pub fn rows(migrations: &[Migration]) -> Result<Vec<Row>> {
    if migrations.is_empty() {
        return Ok(vec![]);
    }
    read(migrations, |_| {}).map(|(_, rows)| rows)
}

pub(crate) fn read(migrations: &[Migration], mut diagnose: impl FnMut(&str)) -> Result<(Dialect, Vec<Row>)> {
    let dialect = dialect(migrations)?;
    let mut by_id = HashMap::new();
    let mut base = None;
    for migration in migrations {
        if let Some(other) = by_id.insert(migration.id(), migration) {
            bail!("{} and {} have the same snapshot id", other.path, migration.path);
        }
        if dialect == Dialect::Postgresql
            && !migration.is_diff()
            && let Some(other) = base.replace(migration.path)
        {
            bail!(
                "{other} and {} are both PostgreSQL base snapshots. A history must have one base",
                migration.path
            );
        }
    }
    let leaves = tips(migrations, &by_id)?;
    if leaves.len() > 1 {
        if dialect != Dialect::Postgresql {
            let paths = leaves.iter().map(|id| by_id[id].path).collect::<Vec<_>>().join(", ");
            bail!(
                "Cannot combine unmerged {} snapshots ({paths}). Merge the migrations into a single full snapshot",
                dialect.name()
            );
        }
        branches::check(migrations, &by_id, &leaves)?;
    }
    let first = leaves.first().context("No latest drizzle-kit snapshot found")?;
    let mut store = rebuild(migrations, &by_id, first)?;
    merge(&mut store, migrations, &by_id, &leaves)?;
    for diagnostic in &store.diagnostics {
        diagnose(diagnostic);
    }
    Ok((dialect, store.into_rows()))
}

#[cfg(test)]
mod tests;
