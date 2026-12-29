use super::*;
use crate::artifact::validate_definition;

const TEXT: &str = "{\n  \"id\": \"legacy\",\n  \"tags\": [\"a\", {\"b\": 1}],\n  \"comparator\": {\n    \"options\": {\"x\": \"}\"},\n    \"module\": \"dist/order.wasm\"\n  }\n}\n";

#[test]
fn pointers_locate_their_member() {
    assert_eq!(locate(TEXT, "/comparator/module"), Some((6, 5)));
    assert_eq!(locate(TEXT, "/comparator"), Some((4, 3)));
    assert_eq!(locate(TEXT, "/tags/1/b"), Some((3, 18)));
    // A member that isn't there: the deepest one that is.
    assert_eq!(locate(TEXT, "/comparator/rules"), Some((4, 3)));
    assert_eq!(locate(TEXT, ""), Some((1, 1)));
    assert_eq!(locate("{\"a\" 1}", "/a/b"), None);
}

#[test]
fn validation_errors_name_their_field() {
    let error = validate_definition(&json!({"id": "x", "extractor": "repository-map", "renderer": "graph",
            "comparator": {"module": "dist/order.wasm"}}))
    .unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/comparator/module"));
    assert!(error.to_string().starts_with(
        "Module comparators were removed; name a comparator file instead: `\"comparator\": \"<path>.comparator.yaml\"`. See https://"
    ));
    let error = validate_definition(&json!({"id": "x", "extractor": "repository-map", "renderer": "graph",
            "comparator": {"rules": "x.rules.yaml"}}))
    .unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/comparator/rules"));
    assert!(
        error
            .to_string()
            .starts_with("`comparator.rules` was renamed: name the file directly")
    );
    let error = validate_definition(&json!({"id": "x", "extractor": "repository-map", "renderer": "graph",
            "comparator": {"file": "x.yaml"}}))
    .unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/comparator/file"));
    assert!(error.to_string().contains("for example `x.comparator.yaml`"));
    let error = validate_definition(&json!({"id": "x", "extractor": "repository-map", "renderer": "graph",
            "comparator": "x.rules.yaml"}))
    .unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/comparator"));
    for (comparator, normalized) in [
        (json!("a/x.comparator.yaml"), json!({"file": "a/x.comparator.yaml"})),
        (
            json!({"file": "x.comparator.yml", "options": {"a": 1}}),
            json!({"file": "x.comparator.yml", "options": {"a": 1}}),
        ),
        (
            json!({"options": {"order": {"by": "dependents"}}}),
            json!({"options": {"order": {"by": "dependents"}}}),
        ),
        // A built-in comparator's ID stays as written, as a built-in renderer's name does.
        (json!("api-compatibility"), json!("api-compatibility")),
        (
            json!({"builtin": "api-compatibility", "options": {"ecosystem": "go"}}),
            json!({"builtin": "api-compatibility", "options": {"ecosystem": "go"}}),
        ),
    ] {
        let definition =
            validate_definition(&json!({"id": "x", "extractor": "repository-map", "renderer": "graph", "comparator": comparator})).unwrap();
        assert_eq!(definition["comparator"], normalized);
    }
    for (comparator, pointer) in [
        (json!({"builtin": "no-such-comparator"}), "/comparator/builtin"),
        (
            json!({"builtin": "api-compatibility", "file": "x.comparator.yaml"}),
            "/comparator/file",
        ),
        (json!("no-such-comparator"), "/comparator"),
    ] {
        let error = validate_definition(&json!({"id": "x", "extractor": "repository-map", "renderer": "graph", "comparator": comparator}))
            .unwrap_err();
        assert_eq!(error_pointer(&error).as_deref(), Some(pointer), "{comparator}: {error:#}");
    }
    let error = validate_definition(&json!({"id": "x", "extractor": "repository-map", "renderer": "graph", "colour": 1})).unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/colour"));
}

#[test]
fn an_invalid_id_is_named_in_its_error() {
    let id = format!("dotnet-public-api-{}", "tools-packaging-projects-reference".repeat(4));
    let error = validate_definition(&json!({"id": id, "extractor": "dotnet-public-api", "renderer": "api"})).unwrap_err();
    assert_eq!(
        error.to_string(),
        format!(
            "projection.id must be 1-100 filename-safe ASCII characters, but \"{}\" is {} characters",
            &id[..120],
            id.len()
        )
    );
}

#[test]
fn a_definition_may_name_its_schema_for_editors() {
    let schema = "https://schemas.projections.githubnext.com/definition/v0.json";
    let bare = json!({"id": "x", "extractor": "repository-map", "renderer": "graph"});
    let mut named = bare.clone();
    named["$schema"] = json!(schema);
    // Accepted, and left out of the normalized definition, so the digest is the same with or without it.
    assert_eq!(validate_definition(&named).unwrap(), validate_definition(&bare).unwrap());
}

#[test]
fn a_new_extraction_records_its_built_ins_default_noun_unless_the_definition_declares_one() {
    let recorded = |extractor: &str, presentation: Value| {
        let mut definition = json!({"id": "x", "extractor": extractor, "renderer": "graph"});
        if !presentation.is_null() {
            definition["presentation"] = presentation;
        }
        let definition = validate_definition(&definition).unwrap();
        // Validating keeps what the definition declares: a saved document's definition reads as it was recorded.
        assert_eq!(validate_definition(&definition).unwrap(), definition);
        crate::artifact::recorded_definition(&definition)["presentation"].clone()
    };
    let flow = json!({"singular": "request flow", "plural": "request flows"});
    assert_eq!(recorded("go-request-flows", Value::Null), json!({"noun": flow}));
    // Its other presentation settings stay beside the default.
    assert_eq!(
        recorded("go-request-flows", json!({"mode": "diff"})),
        json!({"mode": "diff", "noun": flow})
    );
    // The definition's own noun replaces the default.
    let endpoint = json!({"singular": "endpoint", "plural": "endpoints"});
    assert_eq!(recorded("go-request-flows", json!({"noun": endpoint})), json!({"noun": endpoint}));
    // A built-in without a default, and a command, have none.
    assert_eq!(recorded("repository-map", Value::Null), Value::Null);
    let command = validate_definition(&json!({"id": "x", "extractor": {"command": ["node", "x.mjs"]}, "renderer": "graph"})).unwrap();
    assert!(crate::artifact::recorded_definition(&command).get("presentation").is_none());
    // Validating a definition never adds the default.
    assert!(
        validate_definition(&json!({"id": "x", "extractor": "go-request-flows", "renderer": "graph"}))
            .unwrap()
            .get("presentation")
            .is_none()
    );
}

#[test]
fn a_new_extraction_records_its_built_ins_field_phrases_where_the_definition_declares_none() {
    let recorded = |extractor: &str, presentation: Value| {
        let mut definition = json!({"id": "x", "extractor": extractor, "renderer": "dependencies"});
        if !presentation.is_null() {
            definition["presentation"] = presentation;
        }
        let definition = validate_definition(&definition).unwrap();
        assert_eq!(validate_definition(&definition).unwrap(), definition);
        crate::artifact::recorded_definition(&definition)["presentation"]["kinds"].clone()
    };
    let requires = json!({"version": {"phrase": "requires"}});
    let npm = recorded("workspace-dependencies", Value::Null);
    for kind in ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] {
        assert_eq!(npm[kind], json!({"fields": requires}), "{kind}");
    }
    assert_eq!(
        recorded("go-dependencies", Value::Null),
        json!({"depends-on": {"fields": requires}})
    );
    assert_eq!(
        recorded("composer-dependencies", Value::Null)["replaces"],
        json!({"fields": {"version": {"phrase": "replaces"}}})
    );
    // The definition's own phrase wins, and its other settings for the kind and field stay beside the default.
    let own = recorded(
        "workspace-dependencies",
        json!({"kinds": {
            "dependencies": {"color": "blue", "fields": {"version": {"phrase": "wants"}}},
            "devDependencies": {"color": "teal", "fields": {"resolved": {}}},
        }}),
    );
    assert_eq!(
        own["dependencies"],
        json!({"color": "blue", "fields": {"version": {"phrase": "wants"}}})
    );
    assert_eq!(
        own["devDependencies"],
        json!({"color": "teal", "fields": {"resolved": {}, "version": {"phrase": "requires"}}})
    );
    // Dependencies that carry no requirement have none.
    for extractor in [
        "cargo-dependencies",
        "nuget-dependencies",
        "swift-package-dependencies",
        "repository-map",
    ] {
        assert_eq!(recorded(extractor, Value::Null), Value::Null, "{extractor}");
    }
    // A definition that presents as many kinds as it may gets no more.
    let full: serde_json::Map<String, Value> = (0..64).map(|index| (format!("kind{index}"), json!({"color": "blue"}))).collect();
    let kinds = recorded("go-dependencies", json!({"kinds": full}));
    assert_eq!(kinds.as_object().unwrap().len(), 64);
    assert!(kinds.get("depends-on").is_none());
}

#[test]
fn a_kinds_field_phrases_are_validated() {
    let presenting = |fields: Value| {
        validate_definition(&json!({
            "id": "x", "extractor": "repository-map", "renderer": "graph",
            "presentation": {"kinds": {"depends-on": {"fields": fields}}},
        }))
    };
    let accepted = presenting(json!({"version": {"phrase": "requires"}})).unwrap();
    assert_eq!(
        accepted["presentation"]["kinds"]["depends-on"]["fields"],
        json!({"version": {"phrase": "requires"}})
    );
    for (fields, message) in [
        (json!({"version": {"phrase": " "}}), "phrase must be text of 1 to 64 characters"),
        (
            json!({"version": {"phrase": "x".repeat(65)}}),
            "phrase must be text of 1 to 64 characters",
        ),
        (json!({"version": {"noun": "range"}}), "noun"),
        (json!({"": {"phrase": "requires"}}), "invalid field"),
        (
            Value::Object((0..17).map(|index| (format!("f{index}"), json!({"phrase": "requires"}))).collect()),
            "at most 16 fields",
        ),
    ] {
        let error = presenting(fields.clone()).unwrap_err();
        assert!(format!("{error:#}").contains(message), "{fields}: {error:#}");
    }
}

#[test]
fn a_built_ins_conventions_are_checked_when_its_definition_loads() {
    let definition = |extractor: &str, conventions: Value| {
        validate_definition(&json!({"id": "x", "extractor": extractor, "renderer": "database",
            "inputs": {"conventions": conventions}}))
    };
    let tagged = json!({"fields": {"pii": {"on": ["column"], "tag": "pii"}}});
    assert_eq!(
        definition("prisma-schema", tagged.clone()).unwrap()["inputs"]["conventions"],
        tagged
    );
    let error = definition(
        "prisma-schema",
        json!({"fields": {"pii": {"on": ["column"], "value": "has(field.tags.pii)"}}}),
    )
    .unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/inputs/conventions/fields/pii/value"));
    assert!(error.to_string().contains("use a stage"), "{error}");
    // Every problem is reported; the error points at the first.
    let error = definition("prisma-schema", json!({"naming": {}, "columns": {}})).unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/inputs/conventions/columns"));
    assert!(error.to_string().contains("/inputs/conventions/naming: "), "{error}");
    let error = definition("repository-map", json!({})).unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/inputs/conventions"));
    assert!(error.to_string().contains("`repository-map` reads no conventions yet"), "{error}");
    // `extractor.upstream` is gone, and says what replaced it.
    let error = validate_definition(&json!({"id": "x", "renderer": "graph",
        "extractor": {"command": ["node", "x.mjs"], "upstream": {"map": {"extractor": "repository-map"}}}}))
    .unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/extractor/upstream"));
    assert!(error.to_string().contains("composing its stages"), "{error}");
}

#[test]
fn a_definition_names_a_script_with_the_built_in_it_composes() {
    let scripted = |extractor: Value| {
        validate_definition(&json!({"id": "x", "renderer": "api", "extractor": extractor,
        "inputs": {"document": "openapi.yaml", "includeInternal": true}}))
    };
    let normalized = scripted(json!({"builtin": "openapi-spec", "script": "api/extract.star"})).unwrap();
    assert_eq!(
        normalized["extractor"],
        json!({"builtin": "openapi-spec", "script": "api/extract.star"})
    );
    // The script's own inputs pass through.
    assert_eq!(normalized["inputs"]["includeInternal"], true);
    assert_eq!(crate::artifact::extraction_sources(&normalized), vec!["api/extract.star"]);
    let error = scripted(json!({"builtin": "rust-public-api", "script": "x.star"})).unwrap_err();
    assert_eq!(error_pointer(&error).as_deref(), Some("/extractor/builtin"));
    assert!(
        error
            .to_string()
            .contains("these do: openapi-spec, kubernetes-resources, sql-schema, graphql-schema, terraform-modules"),
        "{error}"
    );
    assert!(scripted(json!({"builtin": "openapi-spec"})).is_err());
    assert!(scripted(json!({"builtin": "openapi-spec", "script": "/etc/x.star"})).is_err());
    assert!(scripted(json!({"builtin": "openapi-spec", "script": "x.star", "command": ["node"]})).is_err());
}

#[test]
fn a_command_names_the_distinct_operating_systems_it_wants_a_link_free_copy_on() {
    let definition = |link_free: serde_json::Value| {
        validate_definition(&json!({"id": "x", "renderer": "graph",
            "extractor": {"command": ["java", "-jar", "x.jar"], "linkFree": link_free}}))
    };
    let normalized = definition(json!(["windows", "macos"])).unwrap();
    assert_eq!(normalized["extractor"]["linkFree"], json!(["windows", "macos"]));
    for (link_free, message) in [
        (json!("windows"), "must be an array"),
        (json!(["darwin"]), "not darwin"),
        (json!(["linux", "linux"]), "lists linux twice"),
    ] {
        let error = definition(link_free).unwrap_err();
        assert!(format!("{error:#}").contains(message), "{error:#}");
    }
}
