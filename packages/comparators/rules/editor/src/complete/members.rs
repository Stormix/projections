//! Completions after `operand.`: the variables in scope, the option keys, a
//! library namespace's functions, or the fields and methods of the operand's
//! type.

use super::Items;
use crate::docs::{self, BUILTINS, CEL_MACROS, Form};
use crate::hover::variable_markdown;
use crate::resolve::type_at;
use crate::tokens::{Kind, locals};
use crate::{Analysis, Cel};
use projections_comparator_rules::types::{self, Ty};

/// Whether a member function applies to a value of `ty`.
fn applies(receiver: &str, ty: &Ty) -> bool {
    match ty {
        Ty::Dyn | Ty::Never => true,
        Ty::String => matches!(receiver, "string" | "any"),
        Ty::List(_) => matches!(receiver, "list" | "any"),
        Ty::Map(..) | Ty::Record(_) => matches!(receiver, "list" | "any"),
        Ty::Optional(_) => receiver == "optional",
        Ty::Bytes => receiver == "any",
        _ => false,
    }
}

fn members(items: &mut Items, ty: &Ty) {
    match ty {
        Ty::Object(object) => {
            for (name, field) in types::fields(object).unwrap_or_default() {
                items.add(name, "field", &format!("{object}.{name}: {field}"), "", None);
            }
        }
        Ty::Record(fields) => {
            for (name, field) in fields {
                items.add(name, "field", &field.to_string(), "", None);
            }
        }
        _ => {}
    }
    for doc in CEL_MACROS.iter().chain(BUILTINS) {
        if let Form::Member(receiver) | Form::Both(receiver) = doc.form
            && applies(receiver, ty)
        {
            let kind = if doc.binds { "macro" } else { "method" };
            items.doc(doc, doc.name, kind);
        }
    }
}

/// The completions after `operand.`: the variables in scope, the option keys,
/// a library namespace's functions, or the fields and methods of the
/// operand's type.
pub(super) fn after_dot(items: &mut Items, analysis: &Analysis, cel: &Cel, prefix: &Cel, operand: usize) {
    let lx = &prefix.lexemes;
    let kind = |i: usize| lx.get(i).map(|lexeme| lexeme.kind);
    let text = |i: usize| prefix.text(lx[i].start, lx[i].end);
    let bare = |i: usize| i == 0 || kind(i - 1) != Some(Kind::Dot);
    let name = (kind(operand) == Some(Kind::Ident) && bare(operand)).then(|| text(operand));
    let (locals, _) = locals(prefix);
    let params: Vec<String> = analysis.params(&cel.path).into_iter().map(|(name, _)| name).collect();
    let shadowed = |name: &str| locals.contains(name) || params.iter().any(|param| param == name);
    match name.as_deref() {
        Some("variables") if !shadowed("variables") => {
            for (name, ty) in analysis.scope(&cel.path).names() {
                if let Some(variable) = name.strip_prefix("variables.") {
                    let documentation = variable_markdown(analysis, &cel.path, variable).unwrap_or_default();
                    items.add(variable, "variable", &format!("{name}: {ty}"), &documentation, None);
                }
            }
        }
        Some("options") if !shadowed("options") => {
            for key in &analysis.options {
                items.add(key, "property", "comparator option", "", None);
            }
        }
        Some("tables") if analysis.structural.is_some() && !shadowed("tables") => {
            for table in analysis.structural.iter().flat_map(|structural| &structural.tables) {
                items.add(
                    table,
                    "property",
                    "table",
                    "One of the file's tables: `.row(entity)` is an entity's row, an optional value.",
                    None,
                );
            }
        }
        Some(namespace) if analysis.namespaces().contains(&namespace) && !shadowed(namespace) => {
            // Only what the file's checker accepts: a structural expression has no comparator library.
            for function in docs::library_in(Some(namespace)).filter(|function| analysis.allows(function.name)) {
                let label = &function.name[namespace.len() + 1..];
                items.library(function, label);
            }
            for doc in BUILTINS.iter().filter(|doc| analysis.allows(doc.name)) {
                if let Some(label) = doc.name.strip_prefix(&format!("{namespace}.")) {
                    items.doc(doc, label, "function");
                }
            }
        }
        // `tables.<name>.`: the table's row of an entity.
        // Only a bare, unshadowed `tables`: not a property (`x.tables.`) nor a local or parameter of that name.
        _ if analysis.structural.is_some()
            && operand >= 2
            && kind(operand - 1) == Some(Kind::Dot)
            && text(operand - 2) == "tables"
            && !shadowed("tables")
            && (operand < 3 || kind(operand - 3) != Some(Kind::Dot)) =>
        {
            items.call(
                "row",
                "method",
                "row(entity: Entity) -> optional<map<string, dyn>>",
                "The entity's row of the table, matched on its key, as an optional value.",
            );
        }
        _ => members(items, &type_at(analysis, prefix, operand)),
    }
}
