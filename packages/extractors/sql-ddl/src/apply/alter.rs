//! `ALTER TABLE` and MySQL's `RENAME TABLE`: each of a statement's changes, or, when one of them isn't read, none.

use super::Applier;
use crate::dialect::Dialect;
use sqlparser::ast::{AlterTable, AlterTableOperation, DropBehavior, RenameTableNameKind};

impl<'x, 's, 'a> Applier<'x, 's, 'a> {
    /// `ALTER TABLE`: each of its operations, in order, or, when one of them isn't read, none.
    pub(super) fn alter_table(&mut self, alter: &AlterTable) -> bool {
        let named = self.name(&alter.name);
        if self.excluded(&named) {
            return true;
        }
        // The table by the name it was created with, which a case-insensitive database matches in any case.
        let Some(at) = self.schema.find(&named) else {
            return false;
        };
        let mut table = self.schema.tables[at].name.clone();
        // One operation changes nothing when it isn't read; a statement of more is undone when one isn't.
        let before = (alter.operations.len() > 1).then(|| (self.schema.tables[at].clone(), self.schema.foreign_keys.clone()));
        let tokens = self.tokens();
        let (line, items) = (tokens.line(), tokens.items(0, tokens.len()));
        let aligned = items.len() == alter.operations.len();
        for (index, operation) in alter.operations.iter().enumerate() {
            let item = items.get(index).copied().filter(|_| aligned);
            if !(self.rules.operations)(operation) || !self.alter(&mut table, operation, item, line) {
                if let Some((table, foreign_keys)) = before {
                    self.schema.tables[at] = table;
                    self.schema.foreign_keys = foreign_keys;
                }
                return false;
            }
        }
        true
    }

    /// One operation of `ALTER TABLE <table>`: whether it was read. A rename renames `table`.
    fn alter(&mut self, table: &mut String, operation: &AlterTableOperation, item: Option<(usize, usize)>, line: usize) -> bool {
        match operation {
            AlterTableOperation::AddConstraint { constraint, not_valid } => self.add_constraint(table, constraint, item, *not_valid, line),
            AlterTableOperation::AlterColumn { column_name, op } => self.alter_column(table, column_name, op, item),
            AlterTableOperation::AddColumn {
                if_not_exists,
                column_def,
                column_position,
                ..
            } => self.add_column(table, column_def, *if_not_exists, column_position.as_ref(), item),
            AlterTableOperation::DropColumn {
                column_names, if_exists, ..
            } => column_names
                .iter()
                .all(|name| self.drop_column(table, &name.value, *if_exists, line)),
            AlterTableOperation::RenameColumn {
                old_column_name,
                new_column_name,
            } => self.rename_column(table, old_column_name, new_column_name),
            AlterTableOperation::RenameTable { table_name } => {
                let (RenameTableNameKind::As(to) | RenameTableNameKind::To(to)) = table_name;
                let to = self.renamed(table, &self.name(to));
                let renamed = self.rename_table(table, &to);
                *table = to;
                renamed
            }
            AlterTableOperation::ChangeColumn {
                old_name,
                new_name,
                data_type,
                options,
                column_position,
            } => self.redefine_column(table, (old_name, new_name), data_type, options, column_position.as_ref(), item),
            AlterTableOperation::ModifyColumn {
                col_name,
                data_type,
                options,
                column_position,
            } => self.redefine_column(table, (col_name, col_name), data_type, options, column_position.as_ref(), item),
            AlterTableOperation::DropConstraint {
                name,
                if_exists,
                drop_behavior: Some(DropBehavior::Cascade),
            } if self.dialect == Dialect::Postgres => self.drop_constraint_cascade(table, &name.value, *if_exists, line),
            AlterTableOperation::DropConstraint { name, if_exists, .. } => self.drop_constraint(table, &name.value, *if_exists, line),
            AlterTableOperation::DropForeignKey { name, .. } | AlterTableOperation::DropIndex { name } => {
                self.drop_constraint(table, &name.value, false, line)
            }
            AlterTableOperation::DropPrimaryKey { .. } => self.drop_primary_key(table),
            AlterTableOperation::RenameConstraint { old_name, new_name } => self.rename_constraint(table, &old_name.value, &new_name.value),
            AlterTableOperation::OwnerTo { .. } => true,
            _ => false,
        }
    }

    /// MySQL's `RENAME TABLE a TO b, c TO d`: each rename in turn, or, when one names a table that doesn't exist by
    /// then, none.
    pub(super) fn rename_tables(&mut self, renames: &[(String, String)]) -> bool {
        let mut names: Vec<String> = self.schema.tables.iter().map(|t| t.name.clone()).collect();
        for (from, to) in renames.iter().filter(|(from, _)| !self.excluded(from)) {
            let Some(at) = names.iter().position(|name| self.schema.same(name, from)) else {
                return false;
            };
            names[at].clone_from(to);
        }
        renames.iter().all(|(from, to)| self.rename_table(from, to))
    }
}
