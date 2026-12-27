//! An extraction's `presentation` declarations (decision 0074), read, checked
//! and normalized: an explicit collection, sorted unique kinds, declarations
//! sorted by collection, field and kinds. A declared field is one the
//! extractor owns (no data rule of the schema defines it for those kinds) and
//! never volatile; a field the schema marks presentation is never volatile
//! either.

use super::fields::{array, choice, fields, optional, text};
use super::volatile::kinds;
use crate::canonical::{canonical_order, word};
use crate::data_rules::{DATA_RULES, DataRule};
use crate::model::Collection;
use crate::volatility::paths::Segment;
use crate::volatility::presentation::{Presentation, schema_defines, schema_marks};
use crate::volatility::{Declaration, MAX_PRESENTATION_DECLARATIONS, Pointer};
use crate::{Failure, fail, pointer};
use serde_json::Value;
use std::collections::HashSet;

/// Reads an extraction's `presentation` list against its schema and its
/// `volatile` declarations; an empty list normalizes to none.
pub(super) fn declarations(value: &Value, path: &str, schema: &str, volatile: &[Declaration]) -> Result<Vec<Presentation>, Failure> {
    declarations_with(DATA_RULES, value, path, schema, volatile)
}

pub(crate) fn declarations_with(
    rules: &[DataRule],
    value: &Value,
    path: &str,
    schema: &str,
    volatile: &[Declaration],
) -> Result<Vec<Presentation>, Failure> {
    let items = array(value, path)?;
    if items.len() > MAX_PRESENTATION_DECLARATIONS {
        return Err(fail(
            "presentation-limit",
            path,
            &format!("At most {MAX_PRESENTATION_DECLARATIONS} presentation declarations"),
        ));
    }
    let mut seen = HashSet::new();
    let mut result = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        let item_path = pointer(path, &index.to_string());
        let declaration = declaration(item, &item_path)?;
        let field_path = pointer(&item_path, "field");
        let key = (declaration.collection, declaration.field.clone(), declaration.kinds.clone());
        if !seen.insert(key) {
            return Err(fail(
                "duplicate-presentation",
                &item_path,
                "Another declaration has the same collection, kinds and field",
            ));
        }
        let field = declaration.field.as_str();
        if schema_defines(rules, schema, declaration.collection, declaration.kinds.as_deref(), field) {
            return Err(fail(
                "presentation-schema-field",
                &field_path,
                &format!("{schema} defines `{field}` for these kinds, so only its data rules can make it presentation"),
            ));
        }
        for volatile in volatile.iter().filter(|volatile| {
            volatile.collection == declaration.collection && shared(declaration.kinds.as_deref(), volatile.kinds.as_deref())
        }) {
            if let Some((what, at)) = addressed(volatile, field) {
                return Err(fail(
                    "presentation-volatile",
                    &field_path,
                    &format!("`{field}` can't be presentation: the volatile {what} {at} addresses it"),
                ));
            }
        }
        result.push(declaration);
    }
    canonical_order(&mut result, declaration_key);
    Ok(result)
}

/// Rejects a volatile declaration that addresses a field `rules` mark
/// presentation for `schema` and the `vocabularies` it declares (another
/// vocabulary's field is open data). `path` is the `volatile` list's.
pub(crate) fn unmarked_volatile_with(
    rules: &[DataRule],
    schema: &str,
    vocabularies: &[&'static str],
    volatile: &[Declaration],
    path: &str,
) -> Result<(), Failure> {
    for declaration in volatile {
        for field in schema_marks(rules, schema, vocabularies, declaration.collection, declaration.kinds.as_deref()) {
            if let Some((what, at)) = addressed(declaration, field) {
                return Err(fail(
                    "presentation-volatile",
                    path,
                    &format!("{schema} makes `{field}` presentation, so the volatile {what} {at} can't address it"),
                ));
            }
        }
    }
    Ok(())
}

fn declaration(item: &Value, item_path: &str) -> Result<Presentation, Failure> {
    fields(item, &["collection", "kinds", "field"], item_path)?;
    let collection = optional(item, "collection", item_path, |value, path| {
        choice(
            value,
            &Collection::ALL,
            Collection::name,
            path,
            "Expected entities or relationships",
        )
    })?
    .unwrap_or(Collection::Entities);
    let kinds = optional(item, "kinds", item_path, kinds)?;
    let field = text(&item["field"], &pointer(item_path, "field"), true)?.to_owned();
    Ok(Presentation { collection, kinds, field })
}

/// Whether two declarations' kinds share one; none is every kind.
fn shared(a: Option<&[String]>, b: Option<&[String]>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.iter().any(|kind| b.contains(kind)),
        _ => true,
    }
}

/// The first of a volatile declaration's path, basis and spread that
/// addresses `field` (its first segment is the field or `*`), named.
fn addressed<'d>(declaration: &'d Declaration, field: &str) -> Option<(&'static str, &'d str)> {
    let spread = declaration.tolerance.as_ref().and_then(|tolerance| tolerance.spread.as_ref());
    [
        ("path", Some(&declaration.path)),
        ("basis", declaration.basis.as_ref()),
        ("spread", spread),
    ]
    .into_iter()
    .find_map(|(what, at): (&'static str, Option<&Pointer>)| {
        let at = at?;
        let first = at.segments.first()?;
        let hits = match first {
            Segment::Any => true,
            Segment::Key(key) => key == field,
        };
        hits.then_some((what, at.as_str()))
    })
}

/// The canonical sort key of a normalized declaration: by collection, field,
/// then kinds (every kind first), each compared by UTF-16 code units.
fn declaration_key(declaration: &Presentation) -> Vec<Vec<u16>> {
    let mut key = vec![word(declaration.collection.name()), word(&declaration.field)];
    key.push(vec![u16::from(declaration.kinds.is_some())]);
    key.extend(declaration.kinds.iter().flatten().map(|kind| word(kind)));
    key
}

#[cfg(test)]
mod tests;
