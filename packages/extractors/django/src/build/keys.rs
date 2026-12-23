//! Keys: a model's primary key, and the table and column a foreign key references.

use super::columns::{column, implicit_key};
use super::values::flag;
use super::{Builder, column_id, table_id};
use crate::fields;
use crate::python::{Call, Expr};
use crate::state::{Field, Model, Origin, reference};
use crate::swappable::swappable_setting;
use anyhow::Result;
use serde_json::{Map, Value, json};
use std::collections::BTreeSet;

/// Django's own apps' tables a project's keys may reference: their table, key column, key class and key length.
pub(super) fn contrib(app: &str, model: &str) -> Option<(&'static str, &'static str, &'static str, Option<i64>)> {
    Some(match (app, model) {
        ("auth", "user") => ("auth_user", "id", "AutoField", None),
        ("auth", "group") => ("auth_group", "id", "AutoField", None),
        ("auth", "permission") => ("auth_permission", "id", "AutoField", None),
        ("contenttypes", "contenttype") => ("django_content_type", "id", "AutoField", None),
        ("sites", "site") => ("django_site", "id", "AutoField", None),
        ("admin", "logentry") => ("django_admin_log", "id", "AutoField", None),
        ("sessions", "session") => ("django_session", "session_key", "CharField", Some(40)),
        ("flatpages", "flatpage") => ("django_flatpage", "id", "AutoField", None),
        ("redirects", "redirect") => ("django_redirect", "id", "AutoField", None),
        _ => return None,
    })
}

/// A key's target: its table (when known), the column it references and that column's type.
pub(super) struct Target {
    pub(super) label: String,
    pub(super) table: Option<String>,
    pub(super) column: String,
    pub(super) database_type: Option<String>,
    /// Whether the extraction has the table.
    pub(super) read: bool,
    /// The swappable setting that names the model, when one does.
    pub(super) swappable: Option<String>,
}

impl<'a> Builder<'a> {
    /// Whether `model` declares its primary key: a field with
    /// `primary_key=True`, or a composite key.
    pub(super) fn declares_primary_key(&self, model: &Model) -> bool {
        model
            .fields
            .iter()
            .any(|(_, f)| flag(&f.call, "primary_key", false) || self.quiet_class(f) == Some("CompositePrimaryKey"))
    }

    /// Whether Django gives `model` its automatic `id` key: it declares no
    /// primary key and no field named `id`. Django never adds its own `id`
    /// beside a declared one, so an `id` whose call doesn't show
    /// `primary_key=True` (built by a function the migration imports) is
    /// the model's key, not a second `id` column.
    pub(super) fn automatic_key(&self, model: &Model) -> bool {
        !self.declares_primary_key(model) && model.field("id").is_none()
    }

    /// The model's primary key field: its name, class and call.
    pub(super) fn primary_key(&self, model: &'a Model) -> (String, Option<&'static str>, Call) {
        for (name, field) in &model.fields {
            if flag(&field.call, "primary_key", false) {
                return (
                    column(name, field, self.quiet_class(field)),
                    self.quiet_class(field),
                    field.call.clone(),
                );
            }
        }
        if let Some(field) = model.field("id").filter(|_| !self.declares_primary_key(model)) {
            return (
                column("id", field, self.quiet_class(field)),
                self.quiet_class(field),
                field.call.clone(),
            );
        }
        ("id".into(), Some("AutoField"), implicit_key().call)
    }

    /// The table and column a key references, and the type its column takes.
    pub(super) fn target(&self, model: &Model, field: &Field, depth: usize) -> Option<Target> {
        let to = field.call.arg(0, "to")?;
        let (app, name) = reference(to, &model.app, &model.name, self.settings.swappable)?;
        let label = format!("{app}.{name}");
        let swappable = swappable_setting(to);
        let Some(target) = self.models.get(&(app.clone(), name.clone())).copied() else {
            return Some(match contrib(&app, &name) {
                Some((table, column, class, length)) => {
                    let mut call = implicit_key().call;
                    if let Some(length) = length {
                        call.kwargs.push(("max_length".into(), Expr::Number(length.to_string())));
                    }
                    Target {
                        label,
                        table: Some(table.into()),
                        column: column.into(),
                        database_type: fields::related_type(class, &call, self.settings.backend),
                        read: false,
                        swappable,
                    }
                }
                None => Target {
                    label,
                    table: None,
                    column: "id".into(),
                    database_type: None,
                    read: false,
                    swappable,
                },
            });
        };
        let referenced = match field.call.kwarg("to_field").and_then(Expr::as_str) {
            Some(name) => target
                .field(name)
                .map(|f| (column(name, f, self.quiet_class(f)), self.quiet_class(f), f.call.clone())),
            None => Some(self.primary_key(target)),
        };
        let (column, class, call) = referenced.unwrap_or(("id".into(), None, implicit_key().call));
        let database_type = match class {
            Some(class) if fields::is_foreign_key(class) && depth < 8 => {
                let inner = Field {
                    call: call.clone(),
                    origin: field.origin.clone(),
                };
                self.target(target, &inner, depth + 1).and_then(|t| t.database_type)
            }
            Some(class) => fields::related_type(class, &call, self.settings.backend),
            None => None,
        };
        Some(Target {
            label,
            table: Some(target.table()),
            column,
            database_type,
            read: true,
            swappable,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn foreign_key(
        &mut self,
        table: &str,
        column: &str,
        target: &Target,
        enforced: bool,
        on_delete: Value,
        origin: &Origin,
        known: &BTreeSet<String>,
    ) -> Result<()> {
        let kind = if enforced { "foreign-key" } else { "relation" };
        let mut options = Map::new();
        options.insert("target".into(), json!(target.table.as_deref().map(table_id)));
        options.insert("targetModel".into(), json!(target.label));
        options.insert("references".into(), json!([target.column]));
        options.insert("databaseConstraint".into(), json!(enforced));
        options.insert("onDelete".into(), on_delete);
        if let Some(setting) = &target.swappable {
            options.insert("swappable".into(), json!(setting));
        }
        let key = self.constraint(table, kind, &[column.to_owned()], None, options, origin, known)?;
        match (&target.table, target.read) {
            (Some(target_table), true) => {
                self.relationship("references", &key, &table_id(target_table), "", origin);
                let to = column_id(target_table, &target.column);
                if self.ids.contains(&to) {
                    self.relationship(kind, &column_id(table, column), &to, &key, origin);
                }
            }
            _ => {
                self.external.insert(target.label.clone());
            }
        }
        Ok(())
    }
}
