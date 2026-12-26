//! Finding an index by its name: in its schema, on its table where the dialect names indexes per table, and in
//! Oracle by its owner.

use super::Applier;
use crate::dialect::Dialect;
use crate::names::{split, unquoted};
use crate::schema::{Constraint, Table, same};

impl<'x, 's, 'a> Applier<'x, 's, 'a> {
    /// The table and position of the index named `name` (`ix`, or `audit.ix` in another schema), on the table `on` when
    /// given (see [`Self::index`]).
    pub(super) fn index_named(&self, name: &str, on: Option<&str>) -> Option<(usize, usize)> {
        let (schema, local) = split(name);
        self.index(schema, &unquoted(local), on)
    }

    /// The table and position of the index named `name`: on the table `on` when given, else on a table of `schema` (the
    /// default schema when `None`). An index is any key or constraint but a check; a unique or primary key's index has
    /// its name.
    pub(super) fn index(&self, schema: Option<&str>, name: &str, on: Option<&str>) -> Option<(usize, usize)> {
        if self.dialect == Dialect::Oracle && on.is_none() {
            return self.owned_index(schema, name);
        }
        let in_schema = |table: &str| match (split(table).0, schema) {
            (None, None) => true,
            (Some(a), Some(b)) => self.schema.same(a, b),
            _ => false,
        };
        self.schema.tables.iter().enumerate().find_map(|(at, table)| {
            let candidate = match on {
                Some(on) => self.schema.same(&table.name, on),
                None => in_schema(&table.name),
            };
            let named = |c: &Constraint| {
                c.kind != "check"
                    && match self.dialect {
                        Dialect::Postgres => drop_matches(c, &table.name, name, table.case_insensitive),
                        _ => c.name.as_deref().is_some_and(|n| table.same(n, name)),
                    }
            };
            candidate
                .then(|| table.constraints.iter().position(named))
                .flatten()
                .map(|index| (at, index))
        })
    }

    /// Oracle's index named `name` that `schema` owns, on whichever table. A name without its owner is the current
    /// user's, or, for a key declared with its table (not one `CREATE INDEX` made), its table's owner's.
    fn owned_index(&self, schema: Option<&str>, name: &str) -> Option<(usize, usize)> {
        let same_schema = |a: Option<&str>| match (a, schema) {
            (None, None) => true,
            (Some(a), Some(b)) => self.schema.same(a, b),
            _ => false,
        };
        // The first index named `name` on any table, of an owner `owned` accepts: its table, it, and the owner it's
        // named with.
        let find = |owned: &dyn Fn(&Table, &Constraint, Option<&str>) -> bool| {
            self.schema.tables.iter().enumerate().find_map(|(at, table)| {
                let named = |c: &Constraint| {
                    c.kind != "check"
                        && c.name.as_deref().is_some_and(|n| {
                            let (owner, local) = split(n);
                            owned(table, c, owner) && table.same(&unquoted(local), name)
                        })
                };
                table.constraints.iter().position(named).map(|index| (at, index))
            })
        };
        find(&|_, _, owner| same_schema(owner))
            .or_else(|| find(&|table, c, owner| owner.is_none() && c.kind != "index" && same_schema(split(&table.name).0)))
    }
}

const ORIGINAL_PRIMARY: &str = "\0sql-ddl:original-primary";

impl Applier<'_, '_, '_> {
    /// CREATE TABLE registers checks before naming its primary index.
    /// The table isn't in the schema lookup yet.
    pub(super) fn name_created_primary(&self, table: &mut Table) {
        if self.dialect == Dialect::Postgres
            && let Some(at) = table.constraints.iter().position(|c| c.kind == "primary-key" && c.name.is_none())
        {
            let checks: Vec<_> = table
                .constraints
                .iter()
                .filter(|c| c.kind == "check")
                .filter_map(|c| c.name.clone())
                .collect();
            self.name_primary(&table.name, &mut table.constraints[at], &checks);
        }
    }

    /// Reserve the generated name at declaration, before the key enters the
    /// lookup. A renamed table can still own the original backing index.
    /// The replay name must never become an emitted constraint identifier.
    pub(super) fn name_primary(&self, table: &str, key: &mut Constraint, pending_checks: &[String]) {
        if self.dialect != Dialect::Postgres || key.name.is_some() {
            return;
        }
        let (schema, local) = split(table);
        let base = format!("{}_pkey", unquoted(local));
        let mut name = base.clone();
        let mut suffix = 0;
        // Generated constraint names avoid existing constraints as well as
        // relations. A named CHECK reserves a name here, but is not an index.
        let occupied = |name: &str| {
            let relation = crate::names::qualify(schema, &crate::names::quoted(name));
            self.schema.tables.iter().any(|t| {
                t.name == relation || (split(&t.name).0 == schema && t.constraints.iter().any(|c| drop_matches(c, &t.name, name, false)))
            }) || self.schema.sequences.iter().any(|s| s.name == relation)
                || self
                    .schema
                    .foreign_keys
                    .iter()
                    .any(|fk| split(&fk.from).0 == schema && fk.name.as_deref() == Some(name))
        };
        while pending_checks.contains(&name) || occupied(&name) {
            suffix += 1;
            name = format!("{base}{suffix}");
        }
        key.data.insert(ORIGINAL_PRIMARY.into(), name.into());
    }
}

/// PostgreSQL names a primary key declared without a name `<table>_pkey`.
pub(super) fn drop_matches(constraint: &Constraint, table: &str, name: &str, case_insensitive: bool) -> bool {
    match constraint
        .name
        .as_deref()
        .or_else(|| constraint.data.get(ORIGINAL_PRIMARY)?.as_str())
    {
        Some(stored) => same(stored, name, case_insensitive),
        None => constraint.kind == "primary-key" && name == format!("{}_pkey", unquoted(split(table).1)),
    }
}
