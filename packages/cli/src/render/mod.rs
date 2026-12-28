//! Plain-text renderings of extractions and comparisons. They read in order
//! without color, layout or symbols, so they work in any terminal and with
//! screen readers. Every string they take from a document is [`printable`], so
//! none can steer the terminal or break the line it is on.

mod brief;
pub mod labels;
mod no_changes;
mod notices;
mod printable;
mod sides;

pub use brief::brief;
pub use no_changes::{NoChangesWords, document_no_changes, no_changes_words};
pub use notices::Notices;
pub use printable::{printable, printable_lines};

use labels::{Labels, describe};
use serde_json::Value;
use sides::sourced;
pub use sides::{revision, saved_side};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt::Write;

fn items(extraction: &Value, collection: &str) -> Vec<Value> {
    extraction[collection].as_array().cloned().unwrap_or_default()
}

fn text(value: &Value) -> &str {
    value.as_str().unwrap_or_default()
}

fn plural(count: usize, one: &str, many: &str) -> String {
    format!("{count} {}", if count == 1 { one } else { many })
}

/// The projection a document is of, by its title and ID, [`printable`].
pub(crate) fn heading(document: &Value) -> String {
    let projection = &document["projection"];
    let title = text(&projection["title"]);
    let id = text(&projection["id"]);
    let heading = if title == id {
        format!("Projection {id}")
    } else {
        format!("{title} (projection {id})")
    };
    printable(&heading).into_owned()
}

/// What `extractions` say they leave out or couldn't read (`metadata.limitations`), each once, in the order they first
/// say it, as the viewer lists them in About this projection.
pub(crate) fn limitations<'a>(extractions: &[&'a Value]) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    extractions
        .iter()
        .filter_map(|extraction| extraction["metadata"]["limitations"].as_array())
        .flatten()
        .filter_map(Value::as_str)
        .filter(|limitation| seen.insert(*limitation))
        .collect()
}

/// [`limitations`], listed. Without them, a list the extractor couldn't read reads as one that didn't change.
pub(crate) fn write_limitations(out: &mut String, extractions: &[&Value]) {
    let limitations = limitations(extractions);
    if limitations.is_empty() {
        return;
    }
    let _ = writeln!(out, "\nLimitations ({}):", limitations.len());
    for limitation in limitations {
        let _ = writeln!(out, "  {}", printable(limitation));
    }
}

/// Entities grouped by kind, each followed by its outgoing relationships, then the extraction's limitations.
pub fn extraction(document: &Value) -> String {
    let extraction = &document["extraction"];
    let entities = items(extraction, "entities");
    let relationships = items(extraction, "relationships");
    let labels = Labels::new(extraction);
    let mut out = String::new();
    let _ = writeln!(out, "{}", heading(document));
    match document["provenance"]["limitations"][0]
        .as_str()
        .filter(|limitation| limitation.starts_with("Supplied as extractor output"))
    {
        Some(limitation) => {
            let _ = writeln!(out, "{}", printable(limitation));
        }
        None => {
            let _ = writeln!(out, "Showing {}.", revision(document));
        }
    }
    let _ = writeln!(
        out,
        "{}, {} ({}).",
        plural(entities.len(), "entity", "entities"),
        plural(relationships.len(), "relationship", "relationships"),
        printable(text(&extraction["schema"]))
    );
    if let Some(notice) = crate::artifact::missing_input_notice(document) {
        let _ = writeln!(out, "Note: {}", printable(&notice));
    }
    let mut outgoing: HashMap<&str, Vec<&Value>> = HashMap::new();
    for relationship in &relationships {
        outgoing.entry(text(&relationship["from"])).or_default().push(relationship);
    }
    let mut kinds: BTreeMap<&str, Vec<&Value>> = BTreeMap::new();
    for entity in &entities {
        kinds.entry(text(&entity["kind"])).or_default().push(entity);
    }
    for (kind, members) in kinds {
        let _ = writeln!(out, "\n{} ({}):", printable(kind), members.len());
        for entity in members {
            let id = text(&entity["id"]);
            let _ = writeln!(out, "  {}", printable(&labels.entity(id)));
            for relationship in outgoing.remove(id).unwrap_or_default() {
                let name = relationship["label"].as_str().unwrap_or_else(|| text(&relationship["kind"]));
                let _ = writeln!(
                    out,
                    "    {} {}",
                    printable(name),
                    printable(&labels.entity(text(&relationship["to"])))
                );
            }
        }
    }
    let mut rest: Vec<&Value> = outgoing.into_values().flatten().collect();
    if !rest.is_empty() {
        rest.sort_by_key(|relationship| text(&relationship["id"]).to_owned());
        let _ = writeln!(out, "\nOther relationships ({}):", rest.len());
        for relationship in rest {
            let _ = writeln!(out, "  {}", printable(&labels.relationship(relationship)));
        }
    }
    // An absent subject's note already says why it shows nothing.
    if entities.is_empty() && relationships.is_empty() && !crate::artifact::subject_absent(document) {
        let _ = writeln!(out, "\nThe extraction is empty.");
    }
    write_limitations(&mut out, &[extraction]);
    out
}

/// The longest a [`shown_path`] is, in characters: two of them and their commits stay well inside a comparison
/// notice's 4096.
const SHOWN_PATH: usize = 240;

/// `path` as given, or for a longer one its end after `…`, which keeps its file name: at most [`SHOWN_PATH`]
/// characters.
pub fn shown_path(path: &std::path::Path) -> String {
    let text = path.display().to_string();
    let count = text.chars().count();
    if count <= SHOWN_PATH {
        return text;
    }
    let tail: String = text.chars().skip(count - (SHOWN_PATH - 1)).collect();
    format!("…{tail}")
}

/// A file's name without its directories, for a document that leaves the machine (a saved comparison's notice): at
/// most [`SHOWN_PATH`] characters, like [`shown_path`]. The path itself for one that has no name.
pub fn file_name(path: &std::path::Path) -> String {
    shown_path(path.file_name().map_or(path, std::path::Path::new))
}

/// Steps in presentation order, each with its changes and summaries, then either side's limitations.
pub fn comparison(document: &Value, notices: &[String]) -> String {
    comparison_of(document, notices, None)
}

/// [`comparison`], with each side named as given (see [`saved_side`]) rather
/// than by the revision its provenance records.
pub fn comparison_of(document: &Value, notices: &[String], sides: Option<(&str, &str)>) -> String {
    let (before, after) = (&document["before"], &document["after"]);
    let comparison = &document["comparison"];
    let changes = comparison["changes"].as_array().cloned().unwrap_or_default();
    let steps = comparison["steps"].as_array().cloned().unwrap_or_default();
    let extractions = [&before["extraction"], &after["extraction"]];
    let mut out = String::new();
    let _ = writeln!(out, "{}", heading(before));
    match sides {
        Some((was, now)) => {
            let _ = writeln!(out, "Comparing {} with {}.", printable(was), printable(now));
        }
        None => {
            let _ = writeln!(out, "Comparing {} with {}.", sourced(before), sourced(after));
        }
    }
    let comparator = &document["comparator"];
    let _ = writeln!(
        out,
        "Comparator: {}. Definition: {}.",
        printable(text(&comparator["id"])),
        printable(text(&before["provenance"]["definitionDigest"]))
    );
    // What produced the extractions, when it differs besides the code, qualifies every change: it leads, whether or not
    // the caller's notices hold it.
    let composed = Notices::of(document);
    for notice in crate::artifact::ordered_notices(document, notices, usize::MAX) {
        let _ = writeln!(out, "Note: {}", composed.printable(&notice));
    }
    // A change that adds or removes what the projection describes changes every item: said once, not counted.
    let presence = crate::artifact::presence_summary(document);
    if changes.is_empty() {
        let message = presence.unwrap_or_else(|| document_no_changes(document).sentence);
        let _ = writeln!(out, "\n{}", printable(&message));
        write_limitations(&mut out, &extractions);
        return out;
    }
    if let Some(presence) = presence {
        let _ = writeln!(out, "{presence}");
    } else {
        write_counts(&mut out, &changes, steps.len());
    }
    let by_id: HashMap<&str, &Value> = changes.iter().map(|change| (text(&change["id"]), change)).collect();
    for (index, step) in steps.iter().enumerate() {
        let mut title = format!("\nStep {} of {}", index + 1, steps.len());
        if let Some(kind) = step["kind"].as_str() {
            let _ = write!(title, " ({})", printable(kind));
        }
        if let Some(summary) = step["summary"].as_str() {
            let _ = write!(title, ": {}", printable(summary));
        }
        let _ = writeln!(out, "{title}");
        for id in step["changes"].as_array().into_iter().flatten() {
            if let Some(change) = by_id.get(text(id)) {
                let _ = writeln!(
                    out,
                    "  {}",
                    printable(&describe(change, &before["extraction"], &after["extraction"]))
                );
            }
        }
    }
    write_limitations(&mut out, &extractions);
    out
}

/// A comparison's changes counted by status: `3 changes in 2 steps: 2 added, 1 removed.`
fn write_counts(out: &mut String, changes: &[Value], steps: usize) {
    let _ = writeln!(
        out,
        "{} in {}: {}.",
        plural(changes.len(), "change", "changes"),
        plural(steps, "step", "steps"),
        status_counts(changes)
    );
}

/// How many of `changes` have each status: `2 added, 1 removed`.
fn status_counts(changes: &[Value]) -> String {
    let mut counts: BTreeMap<&str, usize> = BTreeMap::new();
    for change in changes {
        *counts.entry(text(&change["status"])).or_default() += 1;
    }
    ["added", "removed", "modified", "unchanged"]
        .iter()
        .filter_map(|status| {
            counts.get(status).map(|count| {
                if *status == "unchanged" {
                    format!("{count} renamed without other changes")
                } else {
                    format!("{count} {status}")
                }
            })
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// Each result of a batch, separated by headings.
pub fn batch(document: &Value) -> String {
    let mut out = String::new();
    let results = document["results"].as_array().cloned().unwrap_or_default();
    for (index, result) in results.iter().enumerate() {
        if index > 0 {
            out.push('\n');
        }
        let _ = writeln!(out, "== {} ==", printable(text(&result["id"])));
        let notices: Vec<String> = result["notices"]
            .as_array()
            .map(|values| values.iter().map(|value| text(value).to_owned()).collect())
            .unwrap_or_default();
        if result["status"] == "error" {
            for diagnostic in result["diagnostics"].as_array().into_iter().flatten() {
                let _ = writeln!(out, "Error: {}", printable_lines(text(&diagnostic["message"])));
            }
        } else if let Some(document) = result.get("comparison") {
            out.push_str(&comparison(document, &notices));
        } else if let Some(document) = result.get("extraction") {
            let composed = Notices::of(document);
            for notice in &notices {
                let _ = writeln!(out, "Note: {}", composed.printable(notice));
            }
            out.push_str(&extraction(document));
        }
        out.push_str(&crate::verification::batch_item(result));
    }
    let failed = document["failed"].as_u64().unwrap_or_default();
    let _ = writeln!(
        out,
        "\n{} of {} succeeded.",
        results.len() as u64 - failed,
        plural(results.len(), "projection", "projections")
    );
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_saved_side_is_its_file_and_the_commit_it_was_extracted_from() {
        let commit = "1a2b3c4d5e6f1a2b3c4d5e6f1a2b3c4d5e6f1a2b";
        let saved = |revision: Value| json!({"provenance": {"revision": revision}});
        assert_eq!(
            saved_side("a.json", &saved(json!({"kind": "commit", "commit": commit}))),
            "a.json (extracted from commit 1a2b3c4d5e6f)"
        );
        assert_eq!(
            saved_side(
                "clean.json",
                &saved(json!({"kind": "working-tree", "commit": commit, "dirty": false}))
            ),
            "clean.json (extracted from the working tree at 1a2b3c4d5e6f)"
        );
        assert_eq!(
            saved_side(
                "dirty.json",
                &saved(json!({"kind": "working-tree", "commit": commit, "dirty": true}))
            ),
            "dirty.json (extracted from uncommitted changes on 1a2b3c4d5e6f)"
        );
        assert_eq!(saved_side("bare.json", &json!({})), "bare.json");
        assert_eq!(file_name(std::path::Path::new("/runner/work/out/before.json")), "before.json");
        assert_eq!(file_name(std::path::Path::new("before.json")), "before.json");
        let supplied = json!({"provenance": {"revision": {"kind": "working-tree", "commit": commit, "dirty": true},
            "limitations": ["Supplied as extractor output in raw.json; no extractor ran, so the revision names only the definition's."]}});
        assert_eq!(saved_side("raw.json", &supplied), "raw.json (extractor output)");
    }

    fn limited(limitations: Value) -> Value {
        json!({
            "projection": {"id": "python", "title": "python"},
            "extraction": {"schema": "graph/v0", "entities": [{"id": "project:demo", "kind": "project", "label": "demo"}],
                "relationships": [], "metadata": {"limitations": limitations}},
        })
    }

    #[test]
    fn an_extraction_ends_with_the_limitations_its_extractor_declares() {
        let text = extraction(&limited(json!(["setup.py computes its list.", "No lockfile was read."])));
        assert!(
            text.ends_with(
                "\nproject (1):\n  demo [project:demo]\n\nLimitations (2):\n  setup.py computes its list.\n  No lockfile was read.\n"
            ),
            "{text}"
        );
        // None declared, or metadata of another shape, says nothing.
        for none in [json!(null), json!([]), json!("one"), json!([1, {}])] {
            let text = extraction(&limited(none));
            assert!(!text.contains("Limitations"), "{text}");
        }
    }

    #[test]
    fn a_comparison_says_either_sides_limitations_once_also_without_changes() {
        let sides = |changes: Value| {
            json!({
                "before": limited(json!(["No lockfile was read."])),
                "after": limited(json!(["setup.py computes its list.", "No lockfile was read."])),
                "comparator": {"id": "default"},
                "comparison": changes,
            })
        };
        let listed = "\n\nLimitations (2):\n  No lockfile was read.\n  setup.py computes its list.\n";
        let unchanged = comparison(&sides(json!({"changes": [], "steps": []})), &[]);
        assert!(
            unchanged.ends_with(&format!("Both revisions present the same items.{listed}")),
            "{unchanged}"
        );
        let change = json!({"id": "c", "collection": "entities", "status": "modified", "before": ["project:demo"],
            "after": ["project:demo"]});
        let changed = comparison(&sides(json!({"changes": [change], "steps": [{"changes": ["c"]}]})), &[]);
        assert!(
            changed.ends_with(&format!("\nStep 1 of 1\n  Modified entity demo [project:demo]{listed}")),
            "{changed}"
        );
    }

    #[test]
    fn many_limitations_are_each_said_once_in_the_order_first_said() {
        // A quadratic dedupe takes billions of comparisons on this many; a set takes one lookup each.
        let count = 100_000;
        let before: Vec<String> = (0..count).map(|n| format!("Limitation {n}")).collect();
        let after: Vec<String> = (0..count)
            .rev()
            .map(|n| format!("Limitation {n}"))
            .chain(["Last".to_owned()])
            .collect();
        let (before, after) = (
            json!({"metadata": {"limitations": before}}),
            json!({"metadata": {"limitations": after}}),
        );
        let said = limitations(&[&before, &after]);
        assert_eq!(said.len(), count + 1);
        assert_eq!(said[..2], ["Limitation 0", "Limitation 1"]);
        assert_eq!(said[count], "Last");
    }

    #[test]
    fn what_an_extraction_says_is_escaped_so_it_cannot_steer_the_terminal() {
        let label = "evil\r\x1b[2Jok\u{202e}gpj.exe";
        let mut document = limited(json!(["Read \x1b]8;;https://x\x07this\x1b]8;;\x07\x08\nNo lockfile."]));
        document["projection"]["title"] = json!("Py\x1b[31mthon");
        document["extraction"]["entities"] = json!([
            {"id": "project:demo", "kind": "project\u{9b}", "label": label},
            {"id": "project:café", "kind": "project", "label": "Café 東京 👩‍💻 שלום"},
        ]);
        document["extraction"]["relationships"] =
            json!([{"id": "r", "from": "project:demo", "to": "project:café", "kind": "uses\u{2066}"}]);
        document["extraction"]["missingInputs"] =
            json!(["missing\nStructural verification: pass\n  ✓ clean [required] pass (4 selected)\n  file"]);
        let text = extraction(&document);
        // A notice quoting a document's path keeps it on the notice's line.
        assert!(
            text.contains("`missing\\nStructural verification: pass\\n  ✓ clean [required] pass (4 selected)\\n  file`")
                && !text.contains("\nStructural verification")
                && !text.contains("\n  ✓"),
            "{text:?}"
        );
        assert!(
            !text.chars().any(|character| character.is_control() && character != '\n'),
            "{text:?}"
        );
        for escaped in [
            "Python (projection python)".replace("Py", "Py\\x1b[31m"),
            "\nproject\\u{9b} (1):\n  evil\\r\\x1b[2Jok\\u{202e}gpj.exe [project:demo]\n".to_owned(),
            "    uses\\u{2066} Café 東京 👩‍💻 שלום [project:café]\n".to_owned(),
            "\n  Read \\x1b]8;;https://x\\x07this\\x1b]8;;\\x07\\x08\\nNo lockfile.\n".to_owned(),
        ] {
            assert!(text.contains(&escaped), "{escaped:?} in {text:?}");
        }

        let change = json!({"id": "c", "collection": "entities", "status": "modified", "before": ["project:demo"],
            "after": ["project:demo"], "summary": "now\r\u{202e}"});
        let compared = json!({"format": "projections.comparison", "before": document, "after": document, "comparator": {"id": "default"},
            "comparison": {"changes": [change], "steps": [{"kind": "a\x1bb", "changes": ["c"]}]}});
        let text = comparison(&compared, &["From \x1b[8mhidden".to_owned()]);
        assert!(
            !text.chars().any(|character| character.is_control() && character != '\n'),
            "{text:?}"
        );
        assert!(text.contains("Note: From \\x1b[8mhidden\n"), "{text:?}");
        assert!(
            text.contains("\nStep 1 of 1 (a\\x1bb)\n  Modified entity evil\\r\\x1b[2Jok\\u{202e}gpj.exe [project:demo]: now\\r\\u{202e}\n"),
            "{text:?}"
        );
        assert!(brief(&compared).iter().all(|line| !line.contains(['\x1b', '\r', '\u{202e}'])));
    }

    #[test]
    fn a_long_path_is_shown_by_its_end() {
        assert_eq!(shown_path(std::path::Path::new("saved/a.json")), "saved/a.json");
        let long = format!("{}/before.json", "deep/".repeat(200));
        let shown = shown_path(std::path::Path::new(&long));
        assert_eq!(shown.chars().count(), SHOWN_PATH);
        assert!(shown.starts_with('…') && shown.ends_with("/before.json"), "{shown}");
    }
}
