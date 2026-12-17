use super::{Migration, history};
use anyhow::{Context as _, Result, bail, ensure};
use serde::Deserialize;
use std::collections::{BTreeSet, HashMap};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Footprint<'a> {
    statement_type: &'a str,
    statement_target: Vec<&'a str>,
    writes: Vec<&'a str>,
    #[serde(default)]
    reads: Vec<&'a str>,
    #[serde(default)]
    shared_writes: Vec<&'a str>,
    sql_hash: Option<&'a str>,
}

impl Footprint<'_> {
    // drizzle-kit only hashes SQL it considers idempotent.
    fn same_change(&self, other: &Self) -> bool {
        self.sql_hash.is_some() && self.sql_hash == other.sql_hash && self.statement_type == other.statement_type
    }
}

fn changes<'a>(migrations: &'a [Migration], branch: &BTreeSet<&str>, other: &BTreeSet<&str>) -> Result<Vec<(&'a str, Footprint<'a>)>> {
    let mut changes = Vec::new();
    for migration in migrations {
        if !branch.contains(migration.id()) || other.contains(migration.id()) {
            continue;
        }
        let footprints = Vec::<Footprint>::deserialize(&migration.snapshot["footprints"])
            .with_context(|| format!("Cannot check branches because {} has invalid footprints", migration.path))?;
        for footprint in footprints {
            ensure!(
                footprint.statement_target.len() >= 2,
                "{} has an invalid statement target in footprints",
                migration.path
            );
            changes.push((migration.path, footprint));
        }
    }
    Ok(changes)
}

// drizzle-kit records which resources a statement touches. Shared writes can
// overlap each other, but conflict with a read or a regular write.
fn check_writes(left: &[(&str, Footprint)], right: &[(&str, Footprint)]) -> Result<()> {
    let mut touched: HashMap<&str, Vec<_>> = HashMap::new();
    for (path, statement) in right {
        for node in statement.writes.iter().chain(&statement.reads) {
            touched.entry(node).or_default().push((path, statement));
        }
    }
    for (path, statement) in left {
        for node in statement.writes.iter().chain(&statement.shared_writes) {
            for (other_path, other) in touched.get(node).into_iter().flatten() {
                if statement.same_change(other) {
                    continue;
                }
                bail!(
                    "PostgreSQL migrations {path} and {other_path} conflict on {} {}. Run `drizzle-kit check` for details",
                    statement.statement_target[0],
                    statement.statement_target[1..].join(".")
                );
            }
        }
    }
    Ok(())
}

pub(super) fn check(migrations: &[Migration], by_id: &HashMap<&str, &Migration>, leaves: &[&str]) -> Result<()> {
    let histories = leaves
        .iter()
        .map(|id| history(by_id, &[id], &BTreeSet::new()))
        .collect::<Result<Vec<_>>>()?;
    for (index, left) in histories.iter().enumerate() {
        for right in &histories[..index] {
            let a = changes(migrations, left, right)?;
            let b = changes(migrations, right, left)?;
            check_writes(&a, &b)?;
            check_writes(&b, &a)?;
        }
    }
    Ok(())
}
