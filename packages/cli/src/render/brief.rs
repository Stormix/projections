//! A comparison in a few lines, for a reader who sees only them: the top of a pull request artifact's source, which
//! GitHub's Code view shows. Items are named as people know them (label, version, kind), never by ID.

use super::{document_no_changes, items, plural, printable, status_counts, text};
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// How many changes each group names before it says how many more there are.
const PER_GROUP: usize = 4;

/// Each group of changes the brief names, in order: its mark, the statuses in it and the word for the rest.
const GROUPS: &[(&str, &[&str], &str)] = &[
    ("−", &["removed"], "removed"),
    ("+", &["added"], "added"),
    ("~", &["modified", "unchanged"], "modified"),
];

/// The data attributes that hold an item's version, when the definition names none
/// (`presentation.versionAttributes`).
const VERSION_ATTRIBUTES: &[&str] = &["version"];

/// A document in a few lines: an extraction's counts; a comparison's counts, then up to [`PER_GROUP`] of its removed,
/// added and modified items each, in the comparator's order with items before relationships, and how many more. Each
/// line is [`printable`].
pub fn brief(document: &Value) -> Vec<String> {
    lines(document).iter().map(|line| printable(line).into_owned()).collect()
}

/// [`brief`]'s lines, as the document words them.
fn lines(document: &Value) -> Vec<String> {
    if document["format"] != "projections.comparison" {
        let extraction = &document["extraction"];
        return vec![format!(
            "{} and {}.",
            plural(items(extraction, "entities").len(), "entity", "entities"),
            plural(items(extraction, "relationships").len(), "relationship", "relationships")
        )];
    }
    if let Some(presence) = crate::artifact::presence_summary(document) {
        return vec![presence];
    }
    let comparison = &document["comparison"];
    let changes = comparison["changes"].as_array().cloned().unwrap_or_default();
    if changes.is_empty() {
        return vec![document_no_changes(document).sentence];
    }
    let by_id: HashMap<&str, &Value> = changes.iter().map(|change| (text(&change["id"]), change)).collect();
    let mut ordered: Vec<&Value> = comparison["steps"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|step| step["changes"].as_array().into_iter().flatten())
        .filter_map(|id| by_id.get(text(id)).copied())
        .collect();
    // A change no step lists still counts, so it comes last, and each group's "more" agrees with the counts.
    let listed: HashSet<&str> = ordered.iter().map(|change| text(&change["id"])).collect();
    ordered.extend(changes.iter().filter(|change| !listed.contains(text(&change["id"]))));
    // Stable, so each collection keeps the comparator's order.
    ordered.sort_by_key(|change| change["collection"] == "relationships");
    let names = Names::of(document);
    let mut lines = vec![format!(
        "{}: {}.",
        plural(changes.len(), "change", "changes"),
        status_counts(&changes)
    )];
    for (mark, statuses, word) in GROUPS {
        let group: Vec<&&Value> = ordered
            .iter()
            .filter(|change| statuses.contains(&text(&change["status"])))
            .collect();
        lines.extend(
            group
                .iter()
                .take(PER_GROUP)
                .map(|change| format!("  {mark} {}", names.change(change))),
        );
        if group.len() > PER_GROUP {
            lines.push(format!("    …and {} more {word}.", group.len() - PER_GROUP));
        }
    }
    lines
}

/// How a comparison's items read: by label, version and kind, from either side.
struct Names<'a> {
    before: &'a Value,
    after: &'a Value,
    definition: &'a Value,
}

impl<'a> Names<'a> {
    fn of(document: &'a Value) -> Self {
        Self {
            before: &document["before"]["extraction"],
            after: &document["after"]["extraction"],
            definition: &document["after"]["provenance"]["definition"],
        }
    }

    /// A change as its item reads: `ms 2.0.0 (package)`, `express 4.21.2 → 5.1.0 (package)`, `api → web (dependency)`.
    fn change(&self, change: &Value) -> String {
        let relationships = change["collection"] == "relationships";
        let find = |extraction: &'a Value, side: &str| -> Option<&'a Value> {
            let id = change[side].as_array()?.first()?;
            let collection = if relationships { "relationships" } else { "entities" };
            extraction[collection].as_array()?.iter().find(|item| item["id"] == *id)
        };
        let (was, now) = (find(self.before, "before"), find(self.after, "after"));
        let Some(item) = now.or(was) else {
            return text(&change["id"]).to_owned();
        };
        let name = |item: Option<&Value>| item.map(|item| self.name(item, relationships));
        let mut line = match (name(was), name(now)) {
            (Some(old), Some(new)) if old != new => format!("{old} → {new}"),
            (old, new) => new.or(old).unwrap_or_default(),
        };
        if !relationships {
            match (was.and_then(|item| self.version(item)), now.and_then(|item| self.version(item))) {
                (Some(old), Some(new)) if old != new => line.push_str(&format!(" {old} → {new}")),
                (old, new) => {
                    if let Some(version) = new.or(old) {
                        line.push_str(&format!(" {version}"));
                    }
                }
            }
        }
        format!("{line} ({})", self.kind(text(&item["kind"])))
    }

    /// An item's label (its ID without one); a relationship's, its ends' labels.
    fn name(&self, item: &Value, relationship: bool) -> String {
        if !relationship {
            return item["label"].as_str().unwrap_or_else(|| text(&item["id"])).to_owned();
        }
        let end = |id: &Value| {
            [self.after, self.before]
                .iter()
                .find_map(|extraction| items(extraction, "entities").into_iter().find(|entity| entity["id"] == *id))
                .map_or_else(|| text(id).to_owned(), |entity| self.name(&entity, false))
        };
        format!("{} → {}", end(&item["from"]), end(&item["to"]))
    }

    /// An item's version: the first of the definition's version attributes (else [`VERSION_ATTRIBUTES`]) it has.
    fn version(&self, item: &Value) -> Option<String> {
        let declared: Vec<&str> = self.definition["presentation"]["versionAttributes"]
            .as_array()
            .map(|names| names.iter().filter_map(Value::as_str).collect())
            .unwrap_or_else(|| VERSION_ATTRIBUTES.to_vec());
        declared.iter().find_map(|name| match &item["data"][name] {
            Value::String(version) if !version.is_empty() => Some(version.clone()),
            Value::Number(version) => Some(version.to_string()),
            other => exact_number(other).map(str::to_owned),
        })
    }

    /// A kind as people say it: the definition's noun for it, else the kind with its dashes and underscores as spaces.
    fn kind(&self, kind: &str) -> String {
        self.definition["presentation"]["kinds"][kind]["noun"]["singular"]
            .as_str()
            .map_or_else(|| kind.replace(['-', '_'], " "), str::to_owned)
    }
}

/// An exact number's text (`{"exactNumber": "9223372036854775807"}`, "Exact numbers" in the extractions contract): a
/// number past JavaScript's safe-integer range, written as its bare number. A saved extraction is normalized, so a
/// one-key `exactNumber` object in it is always one.
fn exact_number(value: &Value) -> Option<&str> {
    let object = value.as_object().filter(|object| object.len() == 1)?;
    object.get("exactNumber")?.as_str()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn package(id: &str, label: &str, version: &str) -> Value {
        json!({"id": id, "kind": "external-package", "label": label, "data": {"version": version}})
    }

    #[test]
    fn a_comparison_reads_as_counts_then_a_few_of_each_change_by_name_version_and_kind() {
        let before = json!({"entities": [package("p:a", "a", "1.0.0"), package("p:b", "b", "1.0.0"), package("p:x", "x", "4.21.2")], "relationships": [
            {"id": "r", "from": "p:a", "to": "p:b", "kind": "depends-on"}
        ]});
        let mut after_entities = vec![package("p:x", "x", "5.1.0")];
        after_entities.extend((0..7).map(|n| package(&format!("p:n{n}"), &format!("new-{n}"), "0.1.0")));
        let document = json!({
            "format": "projections.comparison",
            "before": {"extraction": before},
            "after": {"extraction": {"entities": after_entities, "relationships": []}, "provenance": {"definition": {
                "presentation": {"kinds": {"external-package": {"noun": {"singular": "package", "plural": "packages"}}}}
            }}},
            "comparison": {
                "changes": [
                    {"id": "c-r", "collection": "relationships", "status": "removed", "before": ["r"]},
                    {"id": "c-a", "collection": "entities", "status": "removed", "before": ["p:a"]},
                    {"id": "c-b", "collection": "entities", "status": "removed", "before": ["p:b"]},
                    {"id": "c-x", "collection": "entities", "status": "modified", "before": ["p:x"], "after": ["p:x"]},
                    {"id": "c-n0", "collection": "entities", "status": "added", "after": ["p:n0"]},
                    {"id": "c-n1", "collection": "entities", "status": "added", "after": ["p:n1"]},
                    {"id": "c-n2", "collection": "entities", "status": "added", "after": ["p:n2"]},
                    {"id": "c-n3", "collection": "entities", "status": "added", "after": ["p:n3"]},
                    {"id": "c-n4", "collection": "entities", "status": "added", "after": ["p:n4"]},
                    {"id": "c-n5", "collection": "entities", "status": "added", "after": ["p:n5"]},
                    // In no step: still counted, and among the "more".
                    {"id": "c-n6", "collection": "entities", "status": "added", "after": ["p:n6"]},
                ],
                "steps": [
                    {"changes": ["c-r", "c-a", "c-b"]},
                    {"changes": ["c-x"]},
                    {"changes": ["c-n0", "c-n1", "c-n2", "c-n3", "c-n4", "c-n5"]},
                ],
            },
        });
        assert_eq!(
            brief(&document),
            [
                "11 changes: 7 added, 3 removed, 1 modified.",
                "  − a 1.0.0 (package)",
                "  − b 1.0.0 (package)",
                "  − a → b (depends on)",
                "  + new-0 0.1.0 (package)",
                "  + new-1 0.1.0 (package)",
                "  + new-2 0.1.0 (package)",
                "  + new-3 0.1.0 (package)",
                "    …and 3 more added.",
                "  ~ x 4.21.2 → 5.1.0 (package)",
            ]
        );
    }

    #[test]
    fn a_version_past_javascripts_safe_integer_range_reads_as_its_number() {
        let item = |id: &str, version: Value| json!({"id": id, "kind": "build", "label": "x", "data": {"version": version}});
        let exact = json!({"exactNumber": "9007199254740993"});
        let document = json!({
            "format": "projections.comparison",
            "before": {"extraction": {"entities": [item("b:x", json!(9_007_199_254_740_991_u64))], "relationships": []}},
            "after": {"extraction": {"entities": [item("b:x", exact.clone()), item("b:y", json!({"~exactNumber": "1"}))], "relationships": []}},
            "comparison": {
                "changes": [
                    {"id": "c-x", "collection": "entities", "status": "modified", "before": ["b:x"], "after": ["b:x"]},
                    {"id": "c-y", "collection": "entities", "status": "added", "after": ["b:y"]},
                ],
                "steps": [{"changes": ["c-x", "c-y"]}],
            },
        });
        assert_eq!(
            brief(&document),
            [
                "2 changes: 1 added, 1 modified.",
                "  + x (build)",
                "  ~ x 9007199254740991 → 9007199254740993 (build)",
            ]
        );
    }
}
