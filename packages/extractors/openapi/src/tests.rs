use crate::document::{Document, Specification};
use crate::schemas::schemas;
use crate::types::type_of;
use serde_json::json;

#[test]
fn references_resolve_locally_and_name_schemas() {
    let root = json!({
        "openapi": "3.1.0",
        "components": {
            "schemas": {"Pet": {"type": "object"}, "a/b": {"type": "string"}},
            "parameters": {"limit": {"$ref": "#/components/parameters/max"}, "max": {"name": "max", "in": "query"}},
        },
    });
    let document = Document::new(&root, "openapi.json").unwrap();
    assert_eq!(document.specification, Specification::OpenApi3);
    assert_eq!(document.schema_name("#/components/schemas/Pet"), "Pet");
    assert_eq!(document.schema_name("#/components/schemas/a~1b"), "a/b");
    assert_eq!(document.schema_name("common.yaml#/components/schemas/Error"), "Error");
    assert_eq!(document.schema_name("#/components/schemas/Missing"), "Missing");
    let limit = json!({"$ref": "#/components/parameters/limit"});
    assert_eq!(document.resolve(&limit).unwrap()["name"], "max");
    let cycle = json!({"$ref": "#/components/parameters/cycle"});
    let cyclic = json!({"openapi": "3.0.0", "components": {"parameters": {"cycle": {"$ref": "#/components/parameters/cycle"}}}});
    let looping = Document::new(&cyclic, "openapi.json").unwrap();
    assert!(looping.resolve(&cycle).is_none());
    assert_eq!(
        document.notes(),
        [
            "$ref #/components/schemas/Missing points at nothing in the document",
            "$ref common.yaml#/components/schemas/Error names another file, which isn't read",
        ]
    );

    // YAML's unquoted `swagger: 2.0` is a number.
    let swagger = json!({"swagger": 2.0});
    assert_eq!(Document::new(&swagger, "swagger.yaml").unwrap().version, "2.0");
    assert!(Document::new(&json!({"openapi": "4.0.0"}), "a.json").is_err());
    assert!(Document::new(&json!({"name": "pkg"}), "package.json").is_err());
}

#[test]
fn schemas_read_as_type_expressions() {
    let root = json!({"openapi": "3.1.0"});
    let document = Document::new(&root, "openapi.yaml").unwrap();
    let read = |schema: serde_json::Value| type_of(&document, &schema, 1);
    assert_eq!(read(json!({"$ref": "#/components/schemas/Pet", "description": "ignored"})), "Pet");
    // `format` and `pattern` are details apart from the type, so a changed pattern leaves the type as it was.
    document.take_details();
    assert_eq!(
        read(json!({"type": "string", "format": "uuid", "pattern": "^[0-9a-f-]+$", "maxLength": 36})),
        "string(maxLength: 36)"
    );
    assert_eq!(
        document.take_details(),
        [
            ("format".to_owned(), "uuid".to_owned()),
            ("pattern".to_owned(), "^[0-9a-f-]+$".to_owned())
        ]
    );
    // An inline object's members' details are named by where they are.
    assert_eq!(
        read(
            json!({"properties": {"id": {"type": "string", "format": "uuid"}, "tags": {"type": "array", "items": {"type": "string", "pattern": "^[a-z]+$"}}}})
        ),
        "{ id?: string, tags?: string[] }"
    );
    assert_eq!(
        document.take_details(),
        [
            ("id format".to_owned(), "uuid".to_owned()),
            ("tags pattern".to_owned(), "^[a-z]+$".to_owned())
        ]
    );
    // 3.0's boolean exclusiveMinimum makes minimum exclusive; 3.1's is the bound itself.
    assert_eq!(
        read(json!({"type": "integer", "minimum": 0, "exclusiveMinimum": true, "maximum": 10})),
        "integer(exclusiveMinimum: 0, maximum: 10)"
    );
    assert_eq!(
        read(json!({"type": "number", "exclusiveMinimum": 0})),
        "number(exclusiveMinimum: 0)"
    );
    assert_eq!(read(json!({"type": ["string", "null"]})), "string | null");
    assert_eq!(read(json!({"type": "string", "nullable": true})), "string | null");
    assert_eq!(read(json!({"const": "cat"})), "\"cat\"");
    assert_eq!(
        read(json!({"enum": ["available", "sold", null]})),
        "\"available\" | \"sold\" | null"
    );
    assert_eq!(
        read(
            json!({"type": "array", "items": {"oneOf": [{"$ref": "#/components/schemas/Cat"}, {"$ref": "#/components/schemas/Dog"}]}, "uniqueItems": true})
        ),
        "(Cat | Dog)[](uniqueItems)"
    );
    assert_eq!(
        read(json!({"anyOf": [{"$ref": "#/components/schemas/Pet"}, {"type": "null"}]})),
        "Pet | null"
    );
    assert_eq!(
        read(json!({"anyOf": [{"$ref": "#/components/schemas/Cat"}, {"$ref": "#/components/schemas/Dog"}]})),
        "anyOf(Cat, Dog)"
    );
    assert_eq!(
        read(json!({"type": "object", "allOf": [{"$ref": "#/components/schemas/Pet"}, {"$ref": "#/components/schemas/Named"}]})),
        "Pet & Named"
    );
    assert_eq!(
        read(
            json!({"type": "object", "required": ["id"], "properties": {"id": {"type": "integer", "readOnly": true}, "first name": {"type": "string", "default": "x"}}})
        ),
        "{ \"first name\"?: string = \"x\", readonly id: integer }"
    );
    assert_eq!(
        read(json!({"type": "object", "additionalProperties": {"type": "integer"}})),
        "{[key: string]: integer}"
    );
    assert_eq!(read(json!({"type": "object"})), "object");
    assert_eq!(read(json!({})), "any");
    assert_eq!(read(json!({"not": {"type": "string"}})), "not string");
    // Deep inline objects are elided.
    let deep = json!({"properties": {"a": {"properties": {"b": {"properties": {"c": {"type": "string"}}}}}}});
    assert_eq!(read(deep), "{ a?: { b?: {…} } }");
}

#[test]
fn an_enum_schema_is_its_values() {
    let root = json!({
        "openapi": "3.1.0",
        "components": {"schemas": {
            "Level": {"type": "integer", "enum": [1, 2, 3]},
            "Mode": {"enum": ["on", "off", null], "deprecated": true},
            "Size": {"type": "string", "nullable": true, "enum": ["s", "m"]},
            "Pet": {"type": "object", "properties": {"kind": {"type": "string", "enum": ["cat", "dog"]}}},
        }},
    });
    let document = Document::new(&root, "openapi.yaml").unwrap();
    let (entities, relationships) = schemas(&document, "openapi.yaml");
    let rows: Vec<String> = entities
        .iter()
        .map(|declaration| {
            let entity = &declaration.entity;
            format!(
                "{} {} {} {}",
                entity["kind"], entity["id"], entity["label"], entity["data"]["signature"]
            )
        })
        .collect();
    assert_eq!(
        rows,
        [
            r#""schema" "schema:Level" "Level" "enum(integer)""#,
            r#""value" "schema:Level 1" "1" "1""#,
            r#""value" "schema:Level 2" "2" "2""#,
            r#""value" "schema:Level 3" "3" "3""#,
            r#""schema" "schema:Mode" "Mode" "deprecated enum""#,
            r#""value" "schema:Mode \"on\"" "on" "\"on\"""#,
            r#""value" "schema:Mode \"off\"" "off" "\"off\"""#,
            r#""value" "schema:Mode null" "null" "null""#,
            r#""schema" "schema:Pet" "Pet" "object""#,
            // An inline enum stays its property's type.
            r#""property" "schema:Pet kind" "kind" "kind?: \"cat\" | \"dog\"""#,
            r#""schema" "schema:Size" "Size" "enum(string | null)""#,
            r#""value" "schema:Size \"s\"" "s" "\"s\"""#,
            r#""value" "schema:Size \"m\"" "m" "\"m\"""#,
        ]
    );
    assert!(
        relationships
            .iter()
            .any(|relationship| relationship["from"] == "schema:Level" && relationship["to"] == "schema:Level 2")
    );
}

#[test]
fn a_constraint_is_named_for_the_member_it_constrains() {
    let root = json!({"openapi": "3.1.0"});
    let document = Document::new(&root, "openapi.yaml").unwrap();
    let details = |schema: serde_json::Value| {
        document.take_details();
        type_of(&document, &schema, 1);
        document.take_details()
    };
    // Swapping the patterns of a schema and its `not` is a change, so each is named for where it is.
    let one = details(json!({"type": "string", "pattern": "^a", "not": {"pattern": "^b"}}));
    let other = details(json!({"type": "string", "pattern": "^b", "not": {"pattern": "^a"}}));
    assert_eq!(
        one,
        [("not pattern".to_owned(), "^b".to_owned()), ("pattern".to_owned(), "^a".to_owned())]
    );
    assert_ne!(one, other);
    assert_eq!(
        details(json!({"oneOf": [{"type": "string", "format": "uuid"}, {"type": "string", "format": "uri"}]})),
        [
            ("oneOf[0] format".to_owned(), "uuid".to_owned()),
            ("oneOf[1] format".to_owned(), "uri".to_owned())
        ]
    );
}

#[test]
fn a_kept_extension_reads_differently_when_its_type_changes() {
    let root = json!({"openapi": "3.1.0"});
    let document = Document::new(&root, "openapi.yaml")
        .unwrap()
        .with_extensions(vec!["x-*".to_owned()]);
    let read = |value: serde_json::Value| document.extensions(&json!({"x-flag": value}))[0].1.clone();
    assert_eq!(read(json!("beta")), "beta");
    assert_eq!(read(json!(true)), "true");
    assert_eq!(read(json!("true")), "\"true\"");
    assert_eq!(read(json!(10)), "10");
    assert_eq!(read(json!("10")), "\"10\"");
    assert_eq!(read(json!(["a"])), "[\"a\"]");
    // A string that reads as a JSON string is quoted too, so it differs from the string it spells.
    assert_eq!(read(json!("\"true\"")), "\"\\\"true\\\"\"");
}

#[test]
fn a_kept_extension_that_starts_with_the_integer_mark_is_written_as_its_document_wrote_it() {
    let json = "{\"openapi\": \"3.0.3\", \"info\": {\"title\": \"Marked\", \"version\": \"1\"}, \"paths\": {}, \
                \"components\": {\"schemas\": {\"Id\": {\"type\": \"string\", \"x-one\": \"\u{E000}123\", \"x-two\": \"\\ue000\\ue000x\"}}}}";
    let root = crate::parse("openapi.json", json).unwrap();
    let (extraction, _) = crate::extract(&root, "openapi.json", &["x-*".to_owned()]).unwrap();
    let directory = std::env::temp_dir();
    let request = projections_extractor_sdk::testing::request(&directory, json!({"id": "api"}), true);
    let written = projections_extractor_sdk::Context::new("openapi", request)
        .unwrap()
        .finish(extraction)
        .unwrap();
    assert_eq!(
        written["entities"][0]["data"]["attributes"],
        json!([{"name": "x-one", "value": "\u{E000}123"}, {"name": "x-two", "value": "\u{E000}\u{E000}x"}])
    );
}

#[test]
fn a_swagger_operation_carries_a_shared_response_or_body_in_its_own_media_types() {
    let root = json!({
        "swagger": "2.0",
        "info": {"title": "Media", "version": "1"},
        "produces": ["application/json"],
        "consumes": ["application/json"],
        "paths": {"/items": {
            "get": {"operationId": "list", "responses": {"404": {"$ref": "#/responses/NotFound"}}},
            "put": {
                "operationId": "replace",
                "produces": ["application/xml"],
                "consumes": ["application/xml"],
                "parameters": [{"$ref": "#/parameters/Item"}],
                "responses": {"404": {"$ref": "#/responses/NotFound"}},
            },
        }},
        "parameters": {"Item": {"name": "item", "in": "body", "required": true, "schema": {"type": "string"}}},
        "responses": {"NotFound": {"description": "missing", "schema": {"type": "string"}}},
    });
    let (extraction, _) = crate::extract(&root, "swagger.json", &[]).unwrap();
    let signature = |id: &str| {
        let entities = extraction["entities"].as_array().unwrap();
        entities.iter().find(|entity| entity["id"] == id).unwrap()["data"]["signature"].clone()
    };
    assert_eq!(signature("operation:list"), json!("list() → 404: NotFound"));
    assert_eq!(
        signature("operation:replace"),
        json!("replace(Item (application/xml)) → 404: NotFound (application/xml)")
    );
}

#[test]
fn a_shared_declaration_that_refers_to_another_reads_as_its_name() {
    let root = json!({
        "openapi": "3.0.3",
        "info": {"title": "Aliases", "version": "1"},
        "paths": {},
        "components": {
            "responses": {
                "Problem": {"description": "a problem", "content": {"application/json": {"schema": {"type": "string"}}}},
                "NotFound": {"$ref": "#/components/responses/Problem"},
            },
            "parameters": {
                "limit": {"name": "limit", "in": "query", "schema": {"type": "integer"}},
                "pageSize": {"$ref": "#/components/parameters/limit"},
            },
        },
    });
    let (extraction, _) = crate::extract(&root, "openapi.json", &[]).unwrap();
    let signature = |id: &str| {
        let entities = extraction["entities"].as_array().unwrap();
        entities.iter().find(|entity| entity["id"] == id).unwrap()["data"]["signature"].clone()
    };
    assert_eq!(signature("response:Problem"), json!("string"));
    assert_eq!(signature("response:NotFound"), json!("Problem"));
    assert_eq!(signature("parameter:pageSize"), json!("limit"));
}

#[test]
fn integers_past_javascripts_safe_range_are_read_exactly() {
    let json = r#"{"openapi": "3.0.3", "info": {"title": "Big", "version": "1"}, "paths": {}, "components": {"schemas": {
        "Id": {"type": "integer", "format": "int64", "minimum": -9223372036854775808, "maximum": 9223372036854775807},
        "Huge": {"type": "integer", "minimum": 18446744073709551615, "maximum": 123456789012345678901234567890},
        "Ratio": {"type": "number", "maximum": 1.5e300, "description": "\"9223372036854775807\" in a string stays a string"}
    }}}"#;
    let yaml = "openapi: 3.0.3\ninfo: {title: Big, version: '1'}\npaths: {}\ncomponents:\n  schemas:\n    Id: {type: integer, format: int64, minimum: -9223372036854775808, maximum: 9223372036854775807}\n";
    for (path, source) in [("openapi.json", json), ("openapi.yaml", yaml)] {
        let root = crate::parse(path, source).unwrap();
        let (extraction, _) = crate::extract(&root, path, &[]).unwrap();
        let signature = |id: &str| {
            let entities = extraction["entities"].as_array().unwrap();
            entities
                .iter()
                .find(|entity| entity["id"] == id)
                .map(|entity| entity["data"]["signature"].clone())
        };
        assert_eq!(
            signature("schema:Id"),
            Some(json!("integer(minimum: -9223372036854775808, maximum: 9223372036854775807)")),
            "{path}"
        );
        if path.ends_with(".json") {
            assert_eq!(
                signature("schema:Huge"),
                Some(json!(
                    "integer(minimum: 18446744073709551615, maximum: 123456789012345678901234567890)"
                ))
            );
            assert_eq!(signature("schema:Ratio"), Some(json!("number(maximum: 1.5e+300)")));
        }
    }
}

#[test]
fn an_integer_past_64_bits_stays_a_number() {
    let json = r#"{"openapi": "3.0.3", "info": {"title": "Big", "version": "1"}, "paths": {}, "components": {"schemas": {
        "Limit": {"enum": [18446744073709551616, "18446744073709551616"], "x-max": 18446744073709551616, "x-text": "18446744073709551616"},
        "Range": {"enum": [{"to": [18446744073709551616]}], "x-range": {"to": 18446744073709551616}}
    }}}"#;
    let root = crate::parse("openapi.json", json).unwrap();
    let (extraction, _) = crate::extract(&root, "openapi.json", &["x-*".to_owned()]).unwrap();
    let rows: Vec<String> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| format!("{} {} {}", entity["id"], entity["label"], entity["data"]))
        .collect();
    assert_eq!(
        rows,
        [
            r#""schema:Limit" "Limit" {"attributes":[{"name":"x-max","value":"18446744073709551616"},{"name":"x-text","value":"\"18446744073709551616\""}],"signature":"enum"}"#,
            r#""schema:Limit 18446744073709551616" "18446744073709551616" {"signature":"18446744073709551616"}"#,
            r#""schema:Limit \"18446744073709551616\"" "18446744073709551616" {"signature":"\"18446744073709551616\""}"#,
            // Inside an object or array too.
            r#""schema:Range" "Range" {"attributes":[{"name":"x-range","value":"{\"to\":18446744073709551616}"}],"signature":"enum"}"#,
            r#""schema:Range {\"to\":[18446744073709551616]}" "{\"to\":[18446744073709551616]}" {"signature":"{\"to\":[18446744073709551616]}"}"#,
        ]
    );
}

#[test]
fn constraints_are_named_for_the_media_type_they_constrain_and_a_parameter_has_its_own() {
    let root = json!({
        "openapi": "3.0.3",
        "info": {"title": "Places", "version": "1"},
        "paths": {"/items": {"post": {
            "operationId": "create",
            "parameters": [
                {"name": "id", "in": "query", "schema": {"type": "string", "pattern": "^a"}},
                {"name": "id", "in": "header", "schema": {"type": "string", "pattern": "^b"}},
            ],
            "requestBody": {"content": {
                "application/json": {"schema": {"type": "string", "pattern": "^c"}},
                "text/plain": {"schema": {"type": "string", "pattern": "^d"}},
            }},
            "responses": {"204": {"description": "done"}},
        }}},
    });
    let (extraction, _) = crate::extract(&root, "openapi.json", &[]).unwrap();
    let attributes = |id: &str| -> Vec<(String, String)> {
        let entity = extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entity| entity["id"] == id)
            .unwrap();
        entity["data"]["attributes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|attribute| {
                (
                    attribute["name"].as_str().unwrap().to_owned(),
                    attribute["value"].as_str().unwrap().to_owned(),
                )
            })
            .collect()
    };
    let named = |pairs: &[(&str, &str)]| -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(name, value)| ((*name).to_owned(), (*value).to_owned()))
            .collect()
    };
    // The body's, by media type, on the operation; each of its own parameters' on that parameter, a member of its own.
    assert_eq!(
        attributes("operation:create"),
        named(&[("body.application/json pattern", "^c"), ("body.text/plain pattern", "^d")])
    );
    assert_eq!(attributes("operation:create header id"), named(&[("pattern", "^b")]));
    assert_eq!(attributes("operation:create query id"), named(&[("pattern", "^a")]));
}

/// An operation's members: each at the line that declares it, one set of properties for media types that carry the
/// same object whatever their descriptions, and the object's own semantics kept in the operation's signature.
#[test]
fn inline_members_are_where_they_are_declared_and_the_object_keeps_what_it_says() {
    let source = r#"openapi: "3.0.3"
info: {title: Items, version: "1"}
paths:
  /items/{itemId}:
    parameters:
      - name: itemId
        in: path
        required: true
        schema: {type: string}
    get:
      operationId: getItem
      parameters:
        - name: verbose
          in: query
          schema: {type: boolean}
      responses:
        "200":
          description: ok
          content:
            application/json:
              schema:
                type: object
                nullable: true
                additionalProperties: false
                properties:
                  id: {type: string}
            application/xml:
              schema:
                type: object
                nullable: true
                additionalProperties: false
                description: The item, as XML
                properties:
                  id: {type: string, example: abc}
"#;
    let (extraction, _) = crate::extract_source("openapi.yaml", source, &[]).unwrap();
    let entity = |id: &str| {
        extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entity| entity["id"] == id)
            .unwrap_or_else(|| panic!("no {id}"))
            .clone()
    };
    let line = |id: &str| entity(id)["evidence"][0]["location"]["line"].as_u64().unwrap();
    // The path item's parameter at its own name, not the operation's; the operation's own at its name.
    assert_eq!(line("operation:getItem path itemId"), 6);
    assert_eq!(line("operation:getItem query verbose"), 13);
    // JSON and XML carry the same members (a description and an example aside): one set, not one per media type.
    assert_eq!(entity("operation:getItem 200 id")["data"]["signature"], json!("id?: string"));
    assert_eq!(line("operation:getItem 200 id"), 26);
    // The object's own semantics stay on the operation: what else it allows, and that it may be null.
    assert_eq!(
        entity("operation:getItem")["data"]["signature"],
        json!("getItem(itemId, verbose) → 200: {…}(additionalProperties: false) | null (application/json, application/xml)")
    );
}
