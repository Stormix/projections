//! PostgreSQL cascading drops of primary and unique key constraints.

use super::Applier;
use super::lookup::drop_matches;
use crate::dialect::Dialect;
use crate::schema::{Constraint, ForeignKey, same};
use serde_json::{Value, json};

const BOUND_KEY: &str = "\0sql-ddl:bound-key";
const KEY_ID: &str = "\0sql-ddl:key-id";
const LAST_KEY_ID: &str = "\0sql-ddl:last-key-id";

impl Applier<'_, '_, '_> {
    pub(super) fn add_foreign_keys(&mut self, mut keys: Vec<ForeignKey>) {
        for key in &mut keys {
            self.bind_reference(key);
        }
        self.schema.foreign_keys.extend(keys);
    }

    /// Take the snapshot when the foreign key is declared. Later indexes cannot change its binding.
    pub(super) fn bind_reference(&mut self, key: &mut ForeignKey) {
        if self.dialect != Dialect::Postgres {
            return;
        }
        let Some(at) = self.schema.find(&key.to) else { return };
        // A name can be reused on the same source line after a rename. Bind to the
        // constraint itself; the counter and IDs live only until Schema::finish.
        let target = &mut self.schema.tables[at];
        // Explicit columns bind to the first eligible index, not every index
        // covering those columns. An omitted list selects only the primary key.
        if let Some(candidate) = target.constraints.iter_mut().find(|c| supports_reference(c, key)) {
            let id = candidate.data.entry(KEY_ID).or_insert_with(|| {
                let next = target.data.get(LAST_KEY_ID).and_then(Value::as_u64).unwrap_or_default() + 1;
                target.data.insert(LAST_KEY_ID.to_owned(), json!(next));
                json!(next)
            });
            key.data.insert(BOUND_KEY.to_owned(), id.clone());
        }
    }

    /// PostgreSQL drops foreign keys that depend on this primary or unique key.
    pub(super) fn drop_constraint_cascade(&mut self, table: &str, name: &str, if_exists: bool, line: usize) -> bool {
        let mut ambiguous = false;
        if let Some(at) = self.schema.find(table)
            && let target = &self.schema.tables[at]
            && let Some(dropped) = target
                .constraints
                .iter()
                .find(|c| !c.standalone_index() && drop_matches(c, &target.name, name, target.case_insensitive))
        {
            let dropped_id = dropped.data.get(KEY_ID);
            self.schema.foreign_keys.retain(|key| {
                if !same(&key.to, &target.name, self.schema.case_insensitive) {
                    return true;
                }
                let Some(bound) = key.data.get(BOUND_KEY) else {
                    ambiguous |= supports_reference(dropped, key);
                    return true;
                };
                dropped_id != Some(bound)
            });
        }
        if ambiguous {
            self.note(
                line,
                format!("drops constraint {name} of {table} with CASCADE but cannot determine which unique key supports a foreign key"),
            );
        }
        self.drop_constraint(table, name, if_exists, line)
    }
}

fn supports_reference(constraint: &Constraint, key: &ForeignKey) -> bool {
    if !matches!(constraint.kind, "primary-key" | "unique")
        || constraint.columns.is_empty()
        || ["where", "expression", "deferrable"]
            .iter()
            .any(|option| constraint.data.contains_key(*option))
    {
        return false;
    }
    if key.references.is_empty() {
        return constraint.kind == "primary-key";
    }
    constraint.columns.len() == key.references.len() && key.references.iter().all(|column| constraint.columns.contains(column))
}
