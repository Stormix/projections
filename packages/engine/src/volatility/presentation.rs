//! Presentation data (decision 0074): whole top-level `data` fields an
//! extractor supplies in its ecosystem's own idiom for presentation, such as
//! `api/v0`'s `written`, beside the structured fields a comparison judges. A
//! difference in one on a matched item is never a change, on both sides or one.
//!
//! A schema marks its own fields in its data rules; an extraction declares the
//! fields it owns in its top-level `presentation` list. A field is
//! presentation for a pair when it is for both versions, each marked by the
//! schema or declared by its own extraction. Presentation is still
//! validated, part of the digest and compared by rerun checks.

use crate::data_rules::{DATA_RULES, DataRule};
use crate::model::{Collection, Extraction, ItemRef};
use projections_engine_verified::content::Skip;
use std::collections::BTreeSet;

/// One normalized `presentation` declaration of an extraction.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Presentation {
    pub(crate) collection: Collection,
    /// Distinct kinds, sorted; none for every kind.
    pub(crate) kinds: Option<Vec<String>>,
    /// A top-level `data` key.
    pub(crate) field: String,
}

impl Presentation {
    pub(crate) fn applies(&self, item: &ItemRef) -> bool {
        self.collection == item.collection && self.kinds.as_ref().is_none_or(|kinds| kinds.iter().any(|kind| kind == item.kind))
    }
}

/// Whether two kind scopes share a kind; none is every kind.
pub(crate) fn kinds_overlap(a: Option<&[String]>, b: Option<&[&str]>) -> bool {
    match (a, b) {
        (Some(a), Some(b)) => a.iter().any(|kind| b.contains(&kind.as_str())),
        _ => true,
    }
}

/// Whether `rules` give a data field of `schema` for `collection` and some of
/// `kinds`, in any vocabulary.
pub(crate) fn schema_defines(rules: &[DataRule], schema: &str, collection: Collection, kinds: Option<&[String]>, field: &str) -> bool {
    rules.iter().any(|rule| {
        rule.schema == schema
            && rule.collection == collection.name()
            && kinds_overlap(kinds, rule.kinds)
            && rule.fields.iter().any(|defined| defined.name == field)
    })
}

/// The presentation fields `rules` mark for `schema`, `collection` and some of
/// `kinds`, in its own rules and those of the `vocabularies` it declares.
pub(crate) fn schema_marks<'r>(
    rules: &'r [DataRule],
    schema: &'r str,
    vocabularies: &'r [&'static str],
    collection: Collection,
    kinds: Option<&'r [String]>,
) -> impl Iterator<Item = &'static str> + 'r {
    rules
        .iter()
        .filter(move |rule| {
            rule.schema == schema
                && rule.vocabulary.is_none_or(|vocabulary| vocabularies.contains(&vocabulary))
                && rule.collection == collection.name()
                && kinds_overlap(kinds, rule.kinds)
        })
        .flat_map(|rule| rule.fields.iter().filter(|field| field.presentation).map(|field| field.name))
}

/// The presentation fields of one extraction: its schema's marked fields that
/// apply to it (their vocabulary declared) and its own declarations.
#[derive(Debug, Clone, Default)]
pub(crate) struct Side {
    schema: &'static str,
    vocabularies: Vec<&'static str>,
    declared: Vec<Presentation>,
}

impl Side {
    pub(crate) fn of(extraction: &Extraction) -> Side {
        Side {
            schema: extraction.schema(),
            vocabularies: extraction.vocabularies().to_vec(),
            declared: extraction.presentation().to_vec(),
        }
    }

    /// The fields its schema marks for `item`.
    fn marked<'s>(&'s self, rules: &'s [DataRule], item: &'s ItemRef) -> impl Iterator<Item = &'static str> + 's {
        rules
            .iter()
            .filter(move |rule| {
                rule.schema == self.schema
                    && rule.vocabulary.is_none_or(|vocabulary| self.vocabularies.contains(&vocabulary))
                    && rule.collection == item.collection.name()
                    && rule.kinds.is_none_or(|kinds| kinds.contains(&item.kind))
            })
            .flat_map(|rule| rule.fields.iter().filter(|field| field.presentation).map(|field| field.name))
    }

    /// The fields it declares for `item`.
    fn declared<'s>(&'s self, item: &'s ItemRef) -> impl Iterator<Item = &'s str> + 's {
        self.declared
            .iter()
            .filter(|declaration| declaration.applies(item))
            .map(|declaration| declaration.field.as_str())
    }

    /// The presentation fields of `item`: marked or declared.
    fn fields(&self, rules: &[DataRule], item: &ItemRef) -> BTreeSet<String> {
        let marked = self.marked(rules, item).map(str::to_owned);
        marked.chain(self.declared(item).map(str::to_owned)).collect()
    }
}

/// Both extractions' presentation fields, applied together to matched pairs.
#[derive(Debug, Clone, Default)]
pub(crate) struct Fields {
    before: Side,
    after: Side,
}

impl Fields {
    pub(crate) fn of(before: &Extraction, after: &Extraction) -> Fields {
        Fields {
            before: Side::of(before),
            after: Side::of(after),
        }
    }

    /// Skips a matched pair's presentation fields: those presentation for
    /// both versions, each marked by the schema or declared by its own
    /// extraction. A field is never volatile where it is presentation, so no
    /// volatile rule of either side reaches a skipped field.
    pub(crate) fn skip(&self, skip: &mut Skip, before: &ItemRef, after: &ItemRef) {
        self.skip_with(DATA_RULES, skip, before, after);
    }

    pub(crate) fn skip_with(&self, rules: &[DataRule], skip: &mut Skip, before: &ItemRef, after: &ItemRef) {
        let old = self.before.fields(rules, before);
        for field in self.after.fields(rules, after).intersection(&old) {
            skip.insert(std::slice::from_ref(field));
        }
    }
}

#[cfg(test)]
mod tests;
