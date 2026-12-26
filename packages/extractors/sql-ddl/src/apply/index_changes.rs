//! Renames and drops of indexes.

use super::Applier;
use crate::dialect::Dialect;
use crate::names::{qualify, quoted, split, unquoted};
use sqlparser::ast::{AlterIndexOperation, ObjectName};

impl Applier<'_, '_, '_> {
    /// `ALTER INDEX ... RENAME TO`: the index alone, never a foreign key, which has no index of its own.
    pub(super) fn alter_index(&mut self, name: &ObjectName, operation: &AlterIndexOperation) -> bool {
        let AlterIndexOperation::RenameIndex { index_name } = operation;
        let to = self.name(index_name);
        let to = unquoted(split(&to).1).into_owned();
        let Some((table, at)) = self.index_named(&self.name(name), None) else {
            return false;
        };
        let constraint = &mut self.schema.tables[table].constraints[at];
        // An Oracle index is named as written, and one named with its owner stays its owner's.
        constraint.name = Some(match self.dialect {
            Dialect::Oracle => qualify(constraint.name.as_deref().and_then(|n| split(n).0), &quoted(&to)),
            _ => to,
        });
        true
    }

    /// `DROP INDEX`: the index named `name`, on `table` when MySQL or SQL Server names it, else in its schema.
    pub(super) fn drop_index(&mut self, name: &str, table: Option<&str>, if_exists: bool, line: usize) -> bool {
        if self.dialect == Dialect::Postgres {
            return self.drop_postgres_index(name, table, if_exists, line);
        }
        // The index's table and the name it has there.
        let found = self.index_named(name, table).map(|(at, index)| {
            let table = &self.schema.tables[at];
            (table.name.clone(), table.constraints[index].name.clone().unwrap_or_default())
        });
        let local = || unquoted(split(name).1).into_owned();
        match found.or_else(|| table.map(|table| (table.to_owned(), local()))) {
            Some((table, _)) if self.excluded(&table) => true,
            Some((table, index)) => self.drop_constraint(&table, &index, if_exists, line),
            None => {
                if !if_exists && !table.is_some_and(|t| self.excluded(t)) {
                    self.note(line, format!("drops index {name}, which doesn't exist"));
                }
                true
            }
        }
    }
    pub(super) fn drop_postgres_index(&mut self, name: &str, table: Option<&str>, if_exists: bool, line: usize) -> bool {
        if let Some((at, index)) = self.index_named(name, table) {
            let target = &mut self.schema.tables[at];
            if target.constraints[index].standalone_index() {
                target.constraints.remove(index);
            } else {
                self.note(line, format!("drops index {name}, which backs a constraint"));
            }
        } else if !if_exists && !table.is_some_and(|t| self.excluded(t)) {
            self.note(line, format!("drops index {name}, which doesn't exist"));
        }
        true
    }
}
