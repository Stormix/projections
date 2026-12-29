use serde_json::Map;

use super::{
    authoring::describe::describe_part,
    read::{summarize_comparison, summarize_sweep},
    *,
};

#[test]
fn every_tool_is_described_with_a_valid_schema_and_hints() {
    let tools = catalog();
    let mut names = std::collections::BTreeSet::new();
    for tool in &tools {
        assert!(names.insert(tool.name), "{} is listed twice", tool.name);
        assert!(
            tool.name.bytes().all(|byte| byte.is_ascii_lowercase() || byte == b'_'),
            "{}",
            tool.name
        );
        assert!(tool.description.len() > 80, "{} needs a description", tool.name);
        assert!(!tool.title.is_empty());
        assert!(!(tool.read_only && tool.destructive), "{}", tool.name);
        let schema = &tool.input_schema;
        assert_eq!(schema["type"], "object", "{}", tool.name);
        assert_eq!(schema["additionalProperties"], false, "{}", tool.name);
        let properties = schema["properties"].as_object().unwrap();
        for required in schema["required"].as_array().unwrap() {
            assert!(properties.contains_key(required.as_str().unwrap()), "{}", tool.name);
        }
        for (name, property) in properties {
            assert!(
                property["description"].as_str().is_some_and(|text| !text.is_empty()),
                "{}.{name} needs a description",
                tool.name
            );
            assert!(property.get("type").is_some(), "{}.{name}", tool.name);
        }
        // Writes preview first: each takes a confirm token, and nothing else
        // does. A tool that only runs repository code (prepare) changes the
        // checkout's ignored files without a preview.
        let writes = tool.trust == Trust::Write || tool.trust == Trust::Onboarding;
        assert_eq!(properties.contains_key("confirm"), writes, "{}", tool.name);
        assert!(!writes || !tool.read_only, "{}", tool.name);
        assert!(tool.read_only || writes || tool.name == "prepare", "{}", tool.name);
        let listed = tool.json();
        assert_eq!(listed["annotations"]["readOnlyHint"], tool.read_only);
        assert_eq!(listed["annotations"]["destructiveHint"], tool.destructive);
        // A schema accepts the arguments it requires.
        let minimal: Map<String, Value> = schema["required"]
            .as_array()
            .unwrap()
            .iter()
            .map(|key| {
                let key = key.as_str().unwrap();
                let value = match &properties[key] {
                    property if property["type"] == "array" => json!(["a"]),
                    property if property["enum"].is_array() => property["enum"][0].clone(),
                    _ => json!("a"),
                };
                (key.to_owned(), value)
            })
            .collect();
        validate(schema, &Value::Object(minimal), "").unwrap();
    }
    // Every host lists every tool; the view tools are marked, answered by the surface showing the view.
    let listed: Vec<Value> = list()["tools"].as_array().unwrap().clone();
    assert_eq!(listed.len(), tools.len());
    let views: Vec<&str> = listed
        .iter()
        .filter(|tool| tool["view"] == true)
        .filter_map(|tool| tool["name"].as_str())
        .collect();
    assert_eq!(views, ["open_projection", "current_view", "refresh"]);
}

#[test]
fn arguments_are_validated_against_the_schema() {
    let schema = catalog().into_iter().find(|tool| tool.name == "compare").unwrap().input_schema;
    assert!(validate(&schema, &json!({"projection": "map", "maxChanges": 5}), "").is_ok());
    for (arguments, message) in [
        (json!({"projection": ""}), "projection must not be empty"),
        (json!({"projection": 3}), "projection must be string"),
        (json!({"projection": "map", "maxChanges": 0}), "maxChanges must be at least 1"),
        (json!({"projection": "map", "maxChanges": 1.5}), "maxChanges must be integer"),
        (json!({"projection": "map", "definition": "tip"}), "definition must be one of"),
        (json!({"projection": "map", "pair": "x"}), "have no pair"),
        (json!([]), "must be object"),
    ] {
        let error = validate(&schema, &arguments, "").unwrap_err();
        assert!(error.contains(message), "{arguments}: {error}");
    }
    let set_part = catalog().into_iter().find(|tool| tool.name == "set_part").unwrap().input_schema;
    assert!(validate(&set_part, &json!({"projection": "map", "comparator": null, "renderer": "dag"}), "").is_ok());
    assert!(validate(&set_part, &json!({"projection": "map", "renderer": 3}), "").is_err());
    let sweep = catalog().into_iter().find(|tool| tool.name == "sweep").unwrap().input_schema;
    assert!(validate(&sweep, &json!({"projections": []}), "").is_err());
    assert!(
        validate(&sweep, &json!({"projections": ["a", 1]}), "")
            .unwrap_err()
            .contains("projections[1]")
    );
}

#[test]
fn long_text_is_cut_at_a_line_and_says_so() {
    let text = (0..1000).map(|line| format!("line {line}\n")).collect::<String>();
    let cut = bounded(text.clone(), 100);
    assert!(cut.len() < 200, "{cut}");
    assert!(cut.contains("line 0\n") && cut.contains("more bytes"));
    assert_eq!(bounded("short".to_owned(), 100), "short");
    assert!(bounded("é".repeat(100), 51).contains("more bytes"));
}

#[test]
fn diffs_show_changed_lines_with_their_context() {
    let before = "{\n  \"id\": \"map\",\n  \"a\": 1,\n  \"b\": 2,\n  \"c\": 3,\n  \"d\": 4,\n  \"e\": 5,\n  \"renderer\": \"graph\"\n}\n";
    let after = before.replace("\"graph\"", "\"dag\"");
    let diff = line_diff(before, &after);
    assert!(diff.contains("-   \"renderer\": \"graph\"\n+   \"renderer\": \"dag\""), "{diff}");
    assert!(diff.starts_with("  …\n"), "{diff}");
    assert!(!diff.contains("\"a\": 1"), "{diff}");
    assert_eq!(line_diff("a\n", "a\n"), "  …\n");
    assert_eq!(line_diff("", "a\nb\n"), "+ a\n+ b\n");
}

#[test]
fn confirm_tokens_name_what_is_written() {
    let one = token("set_part", &["sha256:1", "a.json", "{}"]);
    assert_eq!(one.len(), 20);
    assert_eq!(one, token("set_part", &["sha256:1", "a.json", "{}"]));
    assert_ne!(one, token("set_part", &["sha256:2", "a.json", "{}"]));
    assert_ne!(one, token("set_part", &["sha256:1", "a.json", "{ }"]));
    assert_ne!(one, token("adopt", &["sha256:1", "a.json", "{}"]));
    assert!(confirm_hint(Host::Agent, "adopt", &one).contains(&format!("confirm: \"{one}\"")));
    assert!(!confirm_hint(Host::Editor, "adopt", &one).contains(&one));
}

#[test]
fn a_comparison_is_told_in_steps_with_its_compatibility_levels() {
    let side = |commit: &str, entities: Value| {
        json!({"projection": {"id": "api", "title": "Public API"},
            "provenance": {"revision": {"kind": "commit", "commit": commit}, "definitionDigest": "sha256:d"},
            "extraction": {"schema": "api/v0", "entities": entities, "relationships": []}})
    };
    let document = json!({
        "before": side("1111111111111111111111111111111111111111", json!([{"id": "send", "kind": "method", "label": "Send"}])),
        "after": side("2222222222222222222222222222222222222222", json!([{"id": "add", "kind": "method", "label": "Add"}])),
        "comparator": {"id": "api-compatibility.comparator.yaml"},
        "comparison": {
            "changes": [
                {"id": "c1", "collection": "entities", "status": "removed", "before": ["send"], "after": [], "summary": "Breaking: removed"},
                {"id": "c2", "collection": "entities", "status": "added", "before": [], "after": ["add"]},
            ],
            "steps": [{"kind": "breaking", "summary": "What breaks", "changes": ["c1"]}, {"changes": ["c2"]}],
            "metadata": {
                "compatibility": {"rules": "ApiCompat, reproduced", "counts": {"additive": 1, "breaking": 1},
                    "changes": {"c1": {"level": "breaking", "reason": "Removed"}, "c2": {"level": "additive", "reason": "Added"}}},
                "verdict": "major",
            },
        },
    });
    let outcome = summarize_comparison(&document, &[], ("v1", "v2", Some("v1 → v2")), 1);
    let text = &outcome.text;
    assert!(text.contains("Public API (projection api)"), "{text}");
    assert!(text.contains("2 changes in 2 steps: 1 added, 1 removed."), "{text}");
    assert!(
        text.contains("Compatibility (ApiCompat, reproduced): 1 breaking, 1 additive."),
        "{text}"
    );
    assert!(text.contains("Comparator metadata: verdict \"major\"."), "{text}");
    assert!(text.contains("Step 1 of 2 (breaking): What breaks"), "{text}");
    assert!(text.contains("Removed entity Send [send]: Breaking: removed [breaking]"), "{text}");
    assert!(
        text.contains("1 change more not described") || text.contains("1 change more"),
        "{text}"
    );
    let structured = &outcome.structured;
    assert_eq!(structured["counts"], json!({"added": 1, "removed": 1}));
    assert_eq!(structured["changes"][0]["entities"], json!(["send"]));
    assert_eq!(structured["changes"][0]["level"], "breaking");
    assert_eq!(structured["steps"][1]["changes"], json!(["c2"]));
    assert_eq!(structured["truncated"], true);
    assert_eq!(structured["pair"], "v1 → v2");
    assert!(structured.get("presence").is_none());
}

#[test]
fn a_comparison_that_adds_or_removes_the_subject_says_so_rather_than_counting_every_change() {
    let side = |commit: &str, presence: Option<&str>, entities: Value| {
        let mut extraction = json!({"protocolVersion": 0, "schema": "dag/v0", "entities": entities, "relationships": []});
        if entities.as_array().is_some_and(Vec::is_empty) {
            extraction["missingInputs"] = json!([".github/workflows/ci.yml"]);
        }
        if let Some(presence) = presence {
            extraction["presence"] = json!(presence);
        }
        json!({"projection": {"id": "ci", "title": "CI"},
            "provenance": {"revision": {"kind": "commit", "commit": commit}, "definitionDigest": "sha256:d"},
            "extraction": extraction})
    };
    let jobs = json!([{"id": "job:build", "kind": "job", "label": "build"}, {"id": "job:test", "kind": "job", "label": "test"}]);
    let added = |before: Value| {
        json!({
            "before": before,
            "after": side("2222222222222222222222222222222222222222", Some("present"), jobs.clone()),
            "comparator": {"id": "default"},
            "comparison": {
                "changes": [
                    {"id": "c1", "collection": "entities", "status": "added", "before": [], "after": ["job:build"]},
                    {"id": "c2", "collection": "entities", "status": "added", "before": [], "after": ["job:test"]},
                ],
                "steps": [{"changes": ["c1", "c2"]}],
            },
        })
    };
    let absent = side("1111111111111111111111111111111111111111", Some("absent"), json!([]));
    let outcome = summarize_comparison(&added(absent), &[], ("v1", "v2", None), 10);
    assert!(outcome.text.contains("Added in this change: 2 items.\n"), "{}", outcome.text);
    assert!(!outcome.text.contains("2 changes in 1 step"), "{}", outcome.text);
    assert_eq!(outcome.structured["presence"], "added");
    assert_eq!(
        crate::render::comparison(&added(side("1111111111111111111111111111111111111111", None, json!([]))), &[])
            .lines()
            .nth(3),
        Some("Added in this change: 2 items."),
        "an extraction that omits its presence is inferred absent, as before"
    );
    // Reported present wins: an empty extraction that lacks an auxiliary input counts its changes as before.
    let empty = side("1111111111111111111111111111111111111111", Some("present"), json!([]));
    let outcome = summarize_comparison(&added(empty), &[], ("v1", "v2", None), 10);
    assert!(outcome.text.contains("2 changes in 1 step: 2 added."), "{}", outcome.text);
    assert!(outcome.structured.get("presence").is_none());
}

#[test]
fn a_comparison_summary_escapes_its_text_keeps_its_structure_raw_and_lists_limitations() {
    let side = |commit: &str, limitations: Value| {
        json!({"projection": {"id": "deps", "title": "deps"},
            "provenance": {"revision": {"kind": "commit", "commit": commit}},
            "extraction": {"schema": "graph/v0", "metadata": {"limitations": limitations}, "relationships": [],
                "entities": [{"id": "p", "kind": "package", "label": "evil\r\x1b[2Jok\u{202e}"}]}})
    };
    let document = json!({
        "before": side("1111111111111111111111111111111111111111", json!(["No lockfile was read."])),
        "after": side("2222222222222222222222222222222222222222", json!(["Read \x1b[8mhidden", "No lockfile was read."])),
        "comparator": {"id": "default"},
        "comparison": {"changes": [{"id": "c", "collection": "entities", "status": "modified", "before": ["p"], "after": ["p"]}],
            "steps": [{"summary": "Step\x07", "changes": ["c"]}]},
    });
    let outcome = summarize_comparison(&document, &["Note\x1b]0;title\x07".to_owned()], ("v1", "v2", None), 10);
    let text = &outcome.text;
    assert!(
        !text.chars().any(|character| character.is_control() && character != '\n'),
        "{text:?}"
    );
    assert!(text.contains("Note: Note\\x1b]0;title\\x07\n"), "{text:?}");
    assert!(
        text.contains("Step 1 of 1: Step\\x07\n  Modified entity evil\\r\\x1b[2Jok\\u{202e} [p]\n"),
        "{text:?}"
    );
    assert!(
        text.ends_with("\nLimitations (2):\n  No lockfile was read.\n  Read \\x1b[8mhidden\n"),
        "{text:?}"
    );
    let structured = &outcome.structured;
    assert_eq!(
        structured["changes"][0]["description"],
        "Modified entity evil\r\x1b[2Jok\u{202e} [p]"
    );
    assert_eq!(structured["limitations"], json!(["No lockfile was read.", "Read \x1b[8mhidden"]));
}

#[test]
fn a_sweep_is_summarized_per_projection() {
    let changes: Vec<Value> = (1..=4)
        .map(|number| json!({"before": format!("b{number}"), "after": format!("a{number}"), "title": format!("Change {number}"), "number": number}))
        .collect();
    let mut cells = Vec::new();
    for (index, change) in changes.iter().enumerate() {
        cells.push(
            json!({"projection": "map", "before": change["before"], "after": change["after"], "status": "changed",
            "changes": index + 1, "steps": 1, "counts": {"entities": {"added": index + 1}, "relationships": {}}}),
        );
        cells.push(json!({"projection": "deps", "before": change["before"], "after": change["after"],
            "status": if index == 3 { "changed" } else { "unchanged" }, "changes": if index == 3 { 2 } else { 0 }, "steps": 1,
            "counts": {"entities": {"modified": 1}, "relationships": {"modified": 1}}}));
        cells.push(json!({"projection": "routes", "before": change["before"], "after": change["after"],
            "status": if index < 3 { "failed" } else { "unchanged" }, "error": "Extractor routes exited with exit status: 1"}));
        cells.push(json!({"projection": "schema", "before": change["before"], "after": change["after"],
            "status": "failed", "error": "Extractor schema exited with exit status: 1"}));
    }
    let sweep = json!({"id": "s", "status": "completed", "changes": changes, "cells": cells, "projections": [
        {"projection": "map", "status": "ready"}, {"projection": "deps", "status": "ready"},
        {"projection": "routes", "status": "ready"}, {"projection": "schema", "status": "ready"},
        {"projection": "flags", "status": "trust", "error": "It runs repository code"}]});
    let outcome = summarize_sweep(&sweep);
    let text = &outcome.text;
    assert!(text.contains("Swept 4 recent changes with 5 projections"), "{text}");
    // Failures lead, with their counts: never read as quiet or unknown.
    assert!(
        text.contains(
            "- routes: partial, failed 3/4 (first: Extractor routes exited with exit status: 1); changed in 0 of the 1 it ran on;"
        ),
        "{text}"
    );
    assert!(
        text.contains("- schema: blocked: Extractor schema exited with exit status: 1; every one of its 4 extractions failed"),
        "{text}"
    );
    assert!(
        text.contains("- map: changed in 4 of 4 (median 3 changes); most on #4 Change 4 (4 added), #3 Change 3"),
        "{text}"
    );
    assert!(text.contains("likely noise"), "{text}");
    assert!(
        text.contains("- deps: changed in 1 of 4 (median 2 changes); most on #4 Change 4 (1 modified, 1 relationship modified)"),
        "{text}"
    );
    assert!(text.contains("- flags: skipped. It runs repository code"), "{text}");
    assert!(
        text.contains("Changes where several projections changed: #4 Change 4 (2 projections)"),
        "{text}"
    );
    assert!(
        text.contains("Worth a look: deps.\nLikely noise (changed on nearly every change): map."),
        "{text}"
    );
    // The structural one first, then the partly failed, noisy and blocked ones, then the skipped one.
    let projections = &outcome.structured["projections"];
    assert_eq!(projections[0]["projection"], "deps");
    assert_eq!(projections[0]["signal"], "rare");
    assert_eq!(projections[0]["median"], 2);
    assert_eq!(
        (&projections[1]["projection"], &projections[1]["signal"]),
        (&json!("routes"), &json!("partial"))
    );
    assert_eq!(projections[1]["failed"], 3);
    assert_eq!(projections[2]["projection"], "map");
    assert_eq!(projections[2]["signal"], "noisy");
    assert_eq!(projections[2]["changed"], 4);
    assert_eq!(
        (&projections[3]["projection"], &projections[3]["status"]),
        (&json!("schema"), &json!("blocked"))
    );
    assert!(projections[3].get("signal").is_none());
    assert_eq!(projections[4]["projection"], "flags");
}

#[test]
fn a_sweep_summary_says_how_many_changes_bots_made() {
    let changes: Vec<Value> = (1..=4)
        .map(|number| json!({"before": format!("b{number}"), "after": format!("a{number}"), "number": number, "bot": number == 2}))
        .collect();
    let sweep = json!({"id": "s", "status": "completed", "changes": changes, "cells": [], "projections": []});
    let outcome = summarize_sweep(&sweep);
    assert!(outcome.text.contains("1 of 4 changes was a bot update "), "{}", outcome.text);
    assert_eq!(outcome.structured["botChanges"], 1);
}

#[test]
fn built_in_parts_are_described() {
    let extractor = describe_part(&json!({"part": "extractor", "id": "repository-map"})).unwrap();
    assert!(
        extractor.text.contains("[repository-map]") && extractor.text.contains("Definition template"),
        "{}",
        extractor.text
    );
    let all = describe_part(&json!({"part": "extractor"})).unwrap();
    assert!(all.text.contains("- prisma-schema:"), "{}", all.text);
    // Trust is conditional on what a definition runs, in the reference docs' words.
    assert!(
        all.text
            .contains("(schema architecture/v0; needs trust when it runs ecosystem tools or repository code)"),
        "{}",
        all.text
    );
    let kubernetes = describe_part(&json!({"part": "extractor", "id": "kubernetes-resources"})).unwrap();
    assert!(
        kubernetes
            .text
            .contains("Needs trust: when it runs ecosystem tools or repository code (the definition template below doesn't)."),
        "{}",
        kubernetes.text
    );
    assert!(describe_part(&json!({"part": "extractor", "id": "nothing"})).is_err());
    let comparator = describe_part(&json!({"part": "comparator", "id": "default"})).unwrap();
    assert!(comparator.text.contains("\"order\""), "{}", comparator.text);
    assert!(describe_part(&json!({"part": "comparator", "id": "module"})).is_err());
    let builtin = describe_part(&json!({"part": "comparator", "id": "api-compatibility"})).unwrap();
    assert!(builtin.text.contains("\"comparator\": \"api-compatibility\""), "{}", builtin.text);
    // Renderers come from the embedded Inspector build, which a test build may lack.
    let renderers = describe_part(&json!({"part": "renderer"})).unwrap();
    assert!(renderers.text.contains("Built-in renderers"), "{}", renderers.text);
}

fn shown() -> ViewDefaults {
    ViewDefaults {
        projection: "map".into(),
        title: "Map".into(),
        compared: "Branch changes".into(),
        pair: Some((Some("a".repeat(40)), "working-tree".into())),
        scenario: None,
        parts: json!({"extractor": "workspace-dependencies", "comparator": null, "renderer": "graph"}),
        mode: Some("swipe".into()),
        progress: Some(0.5),
        theme: Some("dark".into()),
        width: Some(5000),
        height: Some(600),
        definition_revision: None,
        ..Default::default()
    }
}

#[test]
fn a_screenshot_of_a_shown_document_renders_the_document() {
    let view = ViewDefaults {
        document: Some("/run/documents/map.json".into()),
        document_bundle: Some("/run/projections/map/dist".into()),
        ..shown()
    };
    let (input, note) = with_view_defaults("screenshot", json!({}), Some(&view)).unwrap();
    assert_eq!(input["savedDocument"], "/run/documents/map.json");
    assert_eq!(input["savedBundle"], "/run/projections/map/dist");
    let note = note.unwrap();
    assert!(
        note.contains("the saved document the viewer shows") && !note.contains("Revisions:"),
        "{note}"
    );
    // Revisions asked for are the repository's, not the document's.
    let (input, _) = with_view_defaults("screenshot", json!({"before": "main"}), Some(&view)).unwrap();
    assert!(input.get("savedDocument").is_none());
}

#[test]
fn omitted_projections_and_revisions_come_from_the_viewer_and_say_so() {
    let view = shown();
    let (input, note) = with_view_defaults("compare", json!({}), Some(&view)).unwrap();
    assert_eq!(input["projection"], "map");
    assert_eq!(
        (input["before"].as_str().unwrap().len(), input["after"].as_str()),
        (40, Some("working-tree"))
    );
    let note = note.unwrap();
    assert!(note.contains("Projection: map, the one the viewer shows."), "{note}");
    assert!(
        note.contains(
            "aaaaaaaa → working-tree, the ones the viewer shows (Branch changes). This is the comparison on the person's screen."
        ),
        "{note}"
    );
    // The viewer's pair compares with the definition the viewer applies.
    assert_eq!(input["definitionRevision"], "working-tree");
    let committed = ViewDefaults {
        definition_revision: Some("HEAD".into()),
        ..shown()
    };
    let (input, _) = with_view_defaults("compare", json!({}), Some(&committed)).unwrap();
    assert_eq!(input["definitionRevision"], "HEAD");
    let (input, _) = with_view_defaults("compare", json!({"definition": "head"}), Some(&committed)).unwrap();
    assert!(input.get("definitionRevision").is_none(), "a chosen definition stands");
    let (input, note) = with_view_defaults("compare", json!({"before": "HEAD"}), Some(&view)).unwrap();
    assert!(note.unwrap().contains("Not the comparison the viewer shows"));
    assert!(
        input.get("definitionRevision").is_none(),
        "given revisions use their own definition"
    );
    let (input, _) = with_view_defaults("compare", json!({"projection": "other"}), Some(&committed)).unwrap();
    assert_eq!(input["after"], "working-tree", "revisions apply to any projection");
    assert_eq!(
        input["definitionRevision"], "working-tree",
        "the view's definition is its projection's"
    );
    let (input, _) = with_view_defaults("screenshot", json!({"projection": "other"}), Some(&view)).unwrap();
    assert!(
        input.get("colorMode").is_none(),
        "the view's color mode and size are its projection's"
    );
    let (input, note) = with_view_defaults("check", json!({}), Some(&view)).unwrap();
    assert_eq!(input["projections"], json!(["map"]));
    assert!(note.unwrap().starts_with("Checked the projection the viewer shows (map)"));
    let (_, note) = with_view_defaults("describe_part", json!({"part": "renderer"}), Some(&view)).unwrap();
    assert!(note.unwrap().contains("uses the renderer graph"));
    assert!(with_view_defaults("compare", json!({}), None).is_err());
    assert_eq!(with_view_defaults("check", json!({}), None).unwrap(), (json!({}), None));
    // A SHA-256 repository's commits are shortened as SHA-1's are.
    let sha256 = ViewDefaults {
        pair: Some((Some("b".repeat(64)), "working-tree".into())),
        ..shown()
    };
    let (_, note) = with_view_defaults("compare", json!({}), Some(&sha256)).unwrap();
    assert!(note.unwrap().contains("bbbbbbbb → working-tree, the ones the viewer shows"));
}

#[test]
fn screenshots_default_to_what_the_viewer_shows() {
    let (input, _) = with_view_defaults("screenshot", json!({"colorMode": "light"}), Some(&shown())).unwrap();
    assert_eq!(input["colorMode"], "light", "given values win");
    assert_eq!(input["progress"], 0.5);
    assert_eq!((input["width"].as_u64(), input["maxHeight"].as_u64()), (Some(2560), Some(600)));
    // A request that sizes an axis itself, either way, keeps the view's size off that axis.
    let (sized, _) = with_view_defaults("screenshot", json!({"maxWidth": 900, "height": 500}), Some(&shown())).unwrap();
    assert!(sized.get("width").is_none() && sized.get("maxHeight").is_none(), "{sized}");
    assert!(input.get("mode").is_none(), "swipe has no image of its own");
    validate(
        &catalog().into_iter().find(|tool| tool.name == "screenshot").unwrap().input_schema,
        &input,
        "",
    )
    .unwrap();
    // A viewer showing a renderer scenario: the screenshot renders it, unless given revisions.
    let scenario = ViewDefaults {
        scenario: Some("core-edit".into()),
        pair: None,
        ..shown()
    };
    let (input, note) = with_view_defaults("screenshot", json!({}), Some(&scenario)).unwrap();
    assert_eq!(input["scenario"], "core-edit");
    assert!(input.get("before").is_none() && input.get("after").is_none(), "{input}");
    assert!(note.unwrap().contains("Scenario: core-edit, the one the viewer shows."));
    validate(
        &catalog().into_iter().find(|tool| tool.name == "screenshot").unwrap().input_schema,
        &input,
        "",
    )
    .unwrap();
    let (input, _) = with_view_defaults("screenshot", json!({"before": "HEAD"}), Some(&scenario)).unwrap();
    assert!(input.get("scenario").is_none());
    let (input, _) = with_view_defaults("screenshot", json!({"projection": "other"}), Some(&scenario)).unwrap();
    assert!(input.get("scenario").is_none(), "the scenario is its projection's");
}

#[test]
fn results_round_trip_with_their_image() {
    let mut outcome = Outcome::new("Rendered".into(), json!({"bytes": 3}));
    outcome.image = Some(vec![1, 2, 3]);
    let json = outcome.json();
    assert_eq!(json["content"][1]["mimeType"], "image/png");
    let back = Outcome::from_json(&json);
    assert_eq!(
        (back.text.as_str(), back.image, back.error),
        ("Rendered", Some(vec![1, 2, 3]), false)
    );
}

#[test]
fn a_swept_projection_names_the_changes_that_added_or_removed_its_subject() {
    let changes: Vec<Value> = (1..=4)
        .map(|number| json!({"before": format!("b{number}"), "after": format!("a{number}"), "title": format!("Change {number}"), "number": number}))
        .collect();
    let presence = ["absent", "added", "unchanged", "removed"];
    let cells: Vec<Value> = changes
        .iter()
        .zip(presence)
        .map(|(change, presence)| {
            let mut cell = json!({"projection": "ci", "before": change["before"], "after": change["after"],
                "status": if presence == "absent" || presence == "unchanged" { "unchanged" } else { "changed" },
                "changes": if presence == "added" || presence == "removed" { 40 } else { 0 }, "steps": 1});
            if presence != "unchanged" {
                cell["presence"] = json!(presence);
            }
            cell
        })
        .collect();
    let sweep = json!({"id": "s", "status": "completed", "changes": changes, "cells": cells,
        "projections": [{"projection": "ci", "status": "ready"}]});
    let text = summarize_sweep(&sweep).text;
    assert!(
        text.contains("- ci: changed in 0 of 4; what it describes was added on #2 Change 2, removed on #4 Change 4, absent on 1"),
        "{text}"
    );
}
