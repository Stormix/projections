//! Prisma 8 projects: prisma-schema reads the `contract.json` Prisma emits from a schema marked `// use prisma-8`, which
//! the project commits, with the IDs prisma-schema gives the same tables in a Prisma 7 schema.
//!
//! `tests/fixtures/contracts` holds contracts Prisma 8.0.0-rc.28 emitted (`prisma contract emit`) from the schema beside each,
//! with its `prisma.config.ts`: `prisma7` and `prisma7-indexes` from a Prisma 7 schema through `prisma7Schema`, the
//! others from Prisma 8 schemas. Two are edited by hand into the form Prisma emits from 8.0.0-rc.29 on, an index
//! column with an order as `{name, direction?, nulls?}`, since rc.28 emits none: `prisma7-indexes`' `createdAt(sort:
//! Desc)` index, and `sorted-indexes` (whose index name hashes and storageHash Prisma wouldn't compute; nothing reads
//! them for identity). They are @githubnext/projections-prisma's fixtures, whose reader gives these indexes the same IDs;
//! `prisma7-indexes/prisma-schema.json` is its pin of prisma-schema's extraction of that schema.prisma.

use projections_extractor_prisma_schema::collect;
use projections_extractor_sdk::{percent, repository_files, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

fn contracts() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/contracts")
}

/// Each item's semantic content (without evidence), keyed by ID.
fn semantic(extraction: &Value) -> BTreeMap<String, Value> {
    let normalized = projections_engine::normalize(extraction, "").unwrap();
    projections_engine::COLLECTIONS
        .iter()
        .flat_map(|c| normalized[*c].as_array().unwrap().clone())
        .map(|item| (item["id"].as_str().unwrap().to_owned(), projections_engine::semantic(&item)))
        .collect()
}

fn write(root: &Path, path: &str, text: &str) {
    let path = root.join(path);
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

/// Collects the project at `root` with `inputs`.
fn run(root: &Path, inputs: Value) -> anyhow::Result<Value> {
    let files = repository_files(root).unwrap();
    let cx = testing::context(root, json!({"id":"database","extractor":"prisma-schema","inputs":inputs})).with_files(files);
    collect(&cx).and_then(|extraction| cx.finish(extraction))
}

/// The extraction of the fixture `name`'s contract, its project moved to Prisma 8: its schema marked `// use
/// prisma-8`, beside the contract.
fn moved(name: &str) -> Value {
    let root = tempfile::tempdir().unwrap();
    let contract = fs::read_to_string(contracts().join(name).join("prisma/contract.json")).unwrap();
    write(root.path(), "prisma/contract.json", &contract);
    write(root.path(), "prisma/contract.prisma", "// use prisma-8\n");
    run(root.path(), json!({})).unwrap()
}

/// The extraction of the fixture `name` as committed.
fn committed(name: &str, inputs: Value) -> anyhow::Result<Value> {
    run(&contracts().join(name), inputs)
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == id)
        .unwrap_or_else(|| panic!("no {id}"))
}

fn has(extraction: &Value, id: &str) -> bool {
    ["entities", "relationships"]
        .iter()
        .any(|list| extraction[*list].as_array().unwrap().iter().any(|item| item["id"] == id))
}

fn indexes(extraction: &Value) -> usize {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["kind"] == "constraint" && item["data"]["type"] == "index")
        .count()
}

#[test]
fn a_prisma_7_schema_and_the_contract_prisma_8_emits_from_it_extract_the_same_items() {
    for name in ["prisma7", "prisma7-indexes"] {
        let schema = committed(name, json!({"schema": "prisma/schema.prisma"})).unwrap();
        let contract = moved(name);
        assert!(semantic(&schema).len() > 20, "{name}");
        assert_eq!(semantic(&contract), semantic(&schema), "{name}");
        assert_eq!(contract["metadata"]["sources"], json!(["prisma/contract.json"]));
        assert_eq!(
            contract["metadata"]["authority"],
            "Prisma 8 contract (formatVersion 1), as Prisma emitted it"
        );
        assert_eq!(
            contract["entities"][0]["evidence"],
            json!([{"kind":"prisma-contract","source":"prisma/contract.json"}])
        );
    }
}

/// Each item's ID and, for a key, its fields.
fn keyed(extraction: &Value) -> BTreeMap<String, Value> {
    ["entities", "relationships"]
        .iter()
        .flat_map(|list| extraction[*list].as_array().unwrap())
        .map(|item| (item["id"].as_str().unwrap().to_owned(), item["data"]["fields"].clone()))
        .collect()
}

#[test]
fn a_contract_emitted_from_a_prisma_7_schema_gives_the_ids_projections_prisma_is_tested_against() {
    // `prisma-schema.json` is @githubnext/projections-prisma's fixture: prisma-schema's extraction of the same
    // schema.prisma, which that reader's IDs are tested against.
    let golden: Value = serde_json::from_str(&fs::read_to_string(contracts().join("prisma7-indexes/prisma-schema.json")).unwrap()).unwrap();
    assert_eq!(keyed(&moved("prisma7-indexes")), keyed(&golden));
}

/// The extraction of the fixture `name`'s contract, edited by `edit`, its project moved to Prisma 8.
fn edited(name: &str, edit: impl FnOnce(&mut Value)) -> Value {
    let mut contract: Value =
        serde_json::from_str(&fs::read_to_string(contracts().join(name).join("prisma/contract.json")).unwrap()).unwrap();
    edit(&mut contract);
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "prisma/contract.json", &contract.to_string());
    write(root.path(), "prisma/contract.prisma", "// use prisma-8\n");
    run(root.path(), json!({})).unwrap()
}

#[test]
fn a_column_is_a_list_only_with_a_list_descriptor_and_a_json_lists_default_stays_a_list() {
    let extraction = edited("prisma7", |contract| {
        let columns = contract
            .pointer_mut("/storage/namespaces/public/entries/table/users/columns")
            .unwrap();
        // Prisma's schema accepts `many: false` for a column that isn't a list.
        columns["nickname"]["many"] = json!(false);
        columns["meta"]["many"] = json!({"elementNullable": false});
        columns["meta"]["default"] = json!({"kind": "literal", "value": [{"a": 1}]});
    });
    let nickname = entity(&extraction, "column:table%3A%2Fusers/nickname");
    assert_eq!(nickname["data"]["list"], false);
    assert_eq!(nickname["data"]["default"], "anon");
    let meta = entity(&extraction, "column:table%3A%2Fusers/meta");
    assert_eq!(meta["data"]["list"], true);
    assert_eq!(meta["data"]["default"], json!(["{\"a\":1}"]));
}

#[test]
fn an_enum_columns_default_is_its_stored_value_mapped_once() {
    // Members `USER @map("ADMIN")` and `ADMIN @map("ROOT")`, and `@default(USER)`, which the contract stores as "ADMIN".
    let extraction = edited("prisma7", |contract| {
        let public = contract.pointer_mut("/storage/namespaces/public/entries").unwrap();
        public["native_enum"]["roles"]["members"] = json!(["ADMIN", "ROOT"]);
        public["valueSet"]["Role"]["values"] = json!(["ADMIN", "ROOT"]);
        public["table"]["users"]["columns"]["role"]["default"]["value"] = json!("ADMIN");
        contract["domain"]["namespaces"]["public"]["enum"] =
            json!({"Role": {"members": [{"name": "USER", "value": "ADMIN"}, {"name": "ADMIN", "value": "ROOT"}]}});
    });
    assert_eq!(entity(&extraction, "column:table%3A%2Fusers/role")["data"]["default"], "ADMIN");
}

#[test]
fn review_value_set_defaults_keep_their_stored_json_types() {
    let extraction = edited("prisma7", |contract| {
        let public = contract.pointer_mut("/storage/namespaces/public/entries").unwrap();
        public["valueSet"]["JsonChoices"] = json!({"values": ["foo", "bar"]});
        public["valueSet"]["DecimalChoices"] = json!({"values": ["1"]});
        let columns = &mut public["table"]["users"]["columns"];
        columns["meta"]["valueSet"] = json!({"namespaceId": "public", "entityName": "JsonChoices"});
        columns["meta"]["default"] = json!({"kind": "literal", "value": "foo"});
        columns["balance"]["valueSet"] = json!({"namespaceId": "public", "entityName": "DecimalChoices"});
        columns["balance"]["default"] = json!({"kind": "literal", "value": "1"});
        columns["nickname"]["codecId"] = json!("pg/jsonb@1");
        columns["nickname"]["dataType"] = json!("pg/jsonb");
        columns["nickname"]["valueSet"] = json!({"namespaceId": "public", "entityName": "JsonChoices"});
        columns["nickname"]["many"] = json!({"elementNullable": false});
        columns["nickname"]["default"] = json!({"kind": "literal", "value": ["foo", "bar"]});
    });
    assert_eq!(entity(&extraction, "column:table%3A%2Fusers/meta")["data"]["default"], "foo");
    assert_eq!(entity(&extraction, "column:table%3A%2Fusers/balance")["data"]["default"], "1");
    assert_eq!(
        entity(&extraction, "column:table%3A%2Fusers/nickname")["data"]["default"],
        json!(["foo", "bar"])
    );

    let array_value = edited("prisma7", |contract| {
        let public = contract.pointer_mut("/storage/namespaces/public/entries").unwrap();
        public["valueSet"]["JsonChoices"] = json!({"values": [["DOMAIN"], "stored"]});
        let meta = &mut public["table"]["users"]["columns"]["meta"];
        meta["valueSet"] = json!({"namespaceId": "public", "entityName": "JsonChoices"});
        meta["default"] = json!({"kind": "literal", "value": ["DOMAIN"]});
        contract["domain"]["namespaces"]["public"]["enum"]["JsonChoices"] = json!({"members": [{"name": "DOMAIN", "value": "stored"}]});
    });
    assert_eq!(
        entity(&array_value, "column:table%3A%2Fusers/meta")["data"]["default"],
        json!(["DOMAIN"])
    );
}

#[test]
fn an_implicit_many_to_many_relation_is_a_relationship_not_its_join_table() {
    let extraction = moved("prisma7");
    assert!(has(&extraction, "many-to-many:table%3A%2FGroup/table%3A%2Fusers/GroupToUser"));
    assert!(!has(&extraction, "table:/_GroupToUser"));
    let email = entity(&extraction, "column:table%3A%2Fusers/email_address");
    assert_eq!(email["data"]["nativeType"], json!(["VarChar", ["160"]]));
    assert_eq!(email["data"]["databaseType"], "varchar(160)");
    assert_eq!(
        entity(&extraction, "column:table%3A%2Fusers/publicId")["data"]["default"],
        json!({"name": "uuid", "args": [4]})
    );
    assert_eq!(entity(&extraction, "column:table%3A%2Fusers/updated_at")["data"]["updatedAt"], true);
}

#[test]
fn an_index_prisma_8_named_itself_carries_its_columns_orders_in_its_id_and_one_with_a_prisma_7_name_does_not() {
    let extraction = committed("sorted-indexes", json!({})).unwrap();
    let plain = entity(&extraction, "constraint:table%3A%2Forders/index/%5B%22placed_at%22%5D");
    assert_eq!(plain["label"], "index (placed_at)");
    assert_eq!(plain["data"]["fields"], json!([{"name": "placed_at"}]));
    let placed = entity(
        &extraction,
        "constraint:table%3A%2Forders/index/%5B%22placed_at%22%20desc%20nulls%20last%5D",
    );
    assert_eq!(placed["label"], "index (placed_at desc nulls last)");
    assert_eq!(
        placed["data"]["fields"],
        json!([{"name": "placed_at", "sortOrder": "desc nulls last"}])
    );
    let lines = entity(
        &extraction,
        "constraint:table%3A%2Forder_lines/index/%5B%22order_id%22%2C%22quantity%22%20desc%5D",
    );
    assert_eq!(lines["label"], "index (order_id, quantity desc)");
    assert_eq!(
        lines["data"]["fields"],
        json!([{"name": "order_id"}, {"name": "quantity", "sortOrder": "desc"}])
    );
    // `customers_name_idx` is Prisma 7's name for its column: identified by the column alone, as prisma-schema
    // identifies an unnamed Prisma 7 index, beside the sorted index Prisma 8 named on the same column.
    let name = entity(&extraction, "constraint:table%3A%2Fcustomers/index/%5B%22name%22%5D");
    assert_eq!(name["label"], "index (name)");
    assert_eq!(name["data"]["fields"], json!([{"name": "name", "sortOrder": "nulls first"}]));
    assert_eq!(name["data"]["databaseName"], Value::Null);
    let desc = entity(&extraction, "constraint:table%3A%2Fcustomers/index/%5B%22name%22%20desc%5D");
    assert_eq!(desc["data"]["fields"], json!([{"name": "name", "sortOrder": "desc"}]));
    assert_eq!(desc["data"]["databaseName"], "customers_name_idx_8e41b7d2");
    assert_eq!(indexes(&extraction), 7);
}

#[test]
fn an_index_prisma_8_named_itself_carries_its_type_options_and_predicate_in_its_id() {
    let extraction = committed("qualified-indexes", json!({})).unwrap();
    let article = |part: &str| entity(&extraction, &format!("constraint:table%3A%2Farticles/index/{}", percent(part))).clone();
    assert_eq!(article(r#"["slug"]"#)["label"], "index (slug)");
    let hash = article(r#"["slug"] using hash"#);
    assert_eq!(hash["label"], "index (slug) using hash");
    assert_eq!(hash["data"]["algorithm"], "Hash");
    // Two btree indexes on one column that differ only in their options.
    let seventy = article(r#"["slug"] using btree with {"fillfactor":"70"}"#);
    assert_eq!(seventy["label"], r#"index (slug) using btree with {"fillfactor":"70"}"#);
    assert_eq!(seventy["data"]["options"], json!({"fillfactor": "70"}));
    assert_eq!(
        article(r#"["slug"] using btree with {"fillfactor":"90"}"#)["data"]["options"],
        json!({"fillfactor": "90"})
    );
    assert_eq!(article(r#"["email"]"#)["label"], "index (email)");
    let partial = article(r#"["email"] where deleted_at IS NULL"#);
    assert_eq!(partial["label"], "index (email) where deleted_at IS NULL");
    assert_eq!(partial["data"]["where"], "deleted_at IS NULL");
    // A column named `slug desc` is its name, quoted; a column sorted descending has its order outside the quotes.
    assert_eq!(article(r#"["slug desc"]"#)["label"], "index (slug desc)");
    assert_eq!(indexes(&extraction), 7);
}

#[test]
fn an_index_prisma_8_named_itself_keeps_its_id_however_its_sql_and_options_are_spelled_as_prisma_does() {
    let original = committed("qualified-indexes", json!({})).unwrap();
    // Prisma compares SQL with its whitespace collapsed, and an option's value as text: one index each to Prisma.
    let respelled = edited("qualified-indexes", |contract| {
        let indexes = contract
            .pointer_mut("/storage/namespaces/public/entries/table/articles/indexes")
            .unwrap();
        for index in indexes.as_array_mut().unwrap() {
            if index.get("where").is_some() {
                index["where"] = json!("deleted_at   IS NULL");
            } else if index.pointer("/options/fillfactor") == Some(&json!("70")) {
                index["options"] = json!({"fillfactor": 70});
            }
        }
    });
    let ids = |extraction: &Value| keyed(extraction).into_keys().collect::<Vec<_>>();
    assert_eq!(ids(&respelled), ids(&original));
    // Options without keys are none to Prisma: `options: {}` and no options give one ID.
    let unset = |options: Option<Value>| {
        let extraction = edited("qualified-indexes", |contract| {
            let indexes = contract
                .pointer_mut("/storage/namespaces/public/entries/table/articles/indexes")
                .unwrap();
            indexes.as_array_mut().unwrap().retain(|index| index.get("options").is_none());
            let mut btree = json!({"columns": ["slug"], "name": "articles_slug_idx_0b7c2e11", "prefix": "articles_slug_idx", "type": "btree", "unique": false});
            if let Some(options) = options {
                btree["options"] = options;
            }
            indexes.as_array_mut().unwrap().push(btree);
        });
        let btree = extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"].as_str().unwrap().contains("using%20btree"))
            .unwrap();
        (btree["id"].clone(), btree["label"].clone(), btree["data"]["options"].clone())
    };
    let id = format!("constraint:table%3A%2Farticles/index/{}", percent(r#"["slug"] using btree"#));
    assert_eq!(unset(None), (json!(id), json!("index (slug) using btree"), Value::Null));
    // Its data keeps the contract's `{}`.
    assert_eq!(unset(Some(json!({}))), (json!(id), json!("index (slug) using btree"), json!({})));
    // Its label and data keep the contract's spelling.
    let article = |part: &str| entity(&respelled, &format!("constraint:table%3A%2Farticles/index/{}", percent(part))).clone();
    let partial = article(r#"["email"] where deleted_at IS NULL"#);
    assert_eq!(partial["label"], "index (email) where deleted_at   IS NULL");
    assert_eq!(partial["data"]["where"], "deleted_at   IS NULL");
    assert_eq!(
        article(r#"["slug"] using btree with {"fillfactor":"70"}"#)["data"]["options"],
        json!({"fillfactor": 70})
    );
}

#[test]
fn nested_integer_option_keys_give_the_typescript_readers_index_id() {
    let extraction = edited("qualified-indexes", |contract| {
        let indexes = contract
            .pointer_mut("/storage/namespaces/public/entries/table/articles/indexes")
            .unwrap()
            .as_array_mut()
            .unwrap();
        indexes.retain(|index| index.get("options").is_none());
        indexes.push(json!({
            "columns": ["slug"], "name": "articles_slug_idx_0b7c2e11", "prefix": "articles_slug_idx",
            "type": "btree", "unique": false, "options": {"config": {"10": "ten", "2": "two"}}
        }));
    });
    let qualifier = r#"["slug"] using btree with {"config":"{\"2\":\"two\",\"10\":\"ten\"}"}"#;
    let id = format!("constraint:table%3A%2Farticles/index/{}", percent(qualifier));
    assert_eq!(
        entity(&extraction, &id)["data"]["options"],
        json!({"config": {"10": "ten", "2": "two"}})
    );
}

#[test]
fn a_prisma_7_name_beside_an_unqualified_index_prisma_8_named_on_the_same_columns_keeps_the_first() {
    let mut contract: Value =
        serde_json::from_str(&fs::read_to_string(contracts().join("qualified-indexes/prisma/contract.json")).unwrap()).unwrap();
    let indexes_ = contract
        .pointer_mut("/storage/namespaces/public/entries/table/articles/indexes")
        .unwrap();
    indexes_.as_array_mut().unwrap().insert(
        0,
        json!({"columns": ["slug"], "name": "articles_slug_idx", "type": "brin", "unique": false}),
    );
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "prisma/contract.prisma", "// use prisma-8\n");
    write(root.path(), "prisma/contract.json", &contract.to_string());
    let extraction = run(root.path(), json!({})).unwrap();
    let slug = entity(&extraction, "constraint:table%3A%2Farticles/index/%5B%22slug%22%5D");
    assert_eq!(slug["data"]["algorithm"], "Brin");
    assert_eq!(indexes(&extraction), 7);
}

#[test]
fn an_expression_index_prisma_8_named_is_identified_by_its_sql_as_prisma_identifies_it_with_no_columns() {
    let extraction = committed("expression-indexes", json!({})).unwrap();
    let account = |kind: &str, part: &str| entity(&extraction, &format!("constraint:table%3A%2Faccounts/{kind}/{}", percent(part))).clone();
    // Two with one `name:` (so one prefix) and different SQL, which Prisma keeps apart.
    let lower = account("unique", r#""lower(handle)""#);
    assert_eq!(lower["label"], "unique (lower(handle))");
    assert_eq!(
        lower["data"],
        json!({"table":"table:/accounts","type":"unique","fields":[],"expression":"lower(handle)","databaseName":"accounts_handle_lower_7b5f591a"})
    );
    assert_eq!(
        account("unique", r#""upper(handle)""#)["data"]["databaseName"],
        "accounts_handle_lower_822ac4ea"
    );
    // `map:` is identified by the exact name it sets.
    let email = account("index", "accounts_email_lower_idx");
    assert_eq!(email["label"], "accounts_email_lower_idx");
    let expressions: Vec<&Value> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["kind"] == "constraint" && item["data"]["expression"].is_string())
        .map(|item| &item["id"])
        .collect();
    assert_eq!(expressions.len(), 3);
    assert!(
        !extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|item| item["kind"] == "constrains" && expressions.contains(&&item["from"]))
    );
}

#[test]
fn a_late_bound_namespace_is_the_default_schema_and_codecs_read_as_prisma_scalars() {
    let extraction = committed("mysql", json!({"schema": "prisma/contract.prisma"})).unwrap();
    assert_eq!(
        entity(&extraction, "table:/Account")["data"],
        json!({"namespace": null, "provider": "mysql"})
    );
    let handle = entity(&extraction, "column:table%3A%2FAccount/handle");
    assert_eq!(handle["data"]["type"], "String");
    assert_eq!(handle["data"]["nativeType"], Value::Null);
    assert_eq!(entity(&extraction, "column:table%3A%2FAccount/kind")["data"]["type"], "enum:Kind");
    assert!(has(&extraction, "enum:Kind"));
    // A foreign key without actions has the SQL default, NO ACTION.
    let key = entity(
        &extraction,
        "constraint:table%3A%2FPost/foreign-key/%5B%22accountId%22%5D/table%3A%2FAccount",
    );
    assert_eq!(key["data"]["onDelete"], "NoAction");
    // Prisma 8 spells the late-bound namespace `unbound` now, `__unbound__` before: either is the default schema,
    // on PostgreSQL too, where a namespace other than `public` is a schema of its own.
    let contract = fs::read_to_string(contracts().join("qualified-indexes/prisma/contract.json")).unwrap();
    let schema = |namespace: &str| {
        let root = tempfile::tempdir().unwrap();
        write(root.path(), "prisma/contract.prisma", "// use prisma-8\n");
        write(
            root.path(),
            "prisma/contract.json",
            &contract.replace("\"public\"", &format!("\"{namespace}\"")),
        );
        semantic(&run(root.path(), json!({})).unwrap())
    };
    let public = schema("public");
    assert_eq!(schema("unbound"), public);
    assert_eq!(schema("__unbound__"), public);
    assert_ne!(schema("audit"), public);
}

#[test]
fn a_mongodb_contract_is_refused_with_what_is_supported() {
    let message = format!("{:#}", committed("mongo", json!({})).unwrap_err());
    assert!(message.contains("MongoDB contracts aren't supported"), "{message}");
    assert!(message.contains("prisma/contract.json"), "{message}");
}

#[test]
fn a_contract_is_found_beside_its_schema_else_as_the_revisions_only_one() {
    let contract = fs::read_to_string(contracts().join("qualified-indexes/prisma/contract.json")).unwrap();
    let root = tempfile::tempdir().unwrap();
    // A config's `output` puts it elsewhere: the revision's only contract.json, outside migration snapshots.
    write(root.path(), "db/schema.prisma", "// use prisma-8\n");
    write(root.path(), "generated/contract.json", &contract);
    write(root.path(), "migrations/snapshots/abc/contract.json", &contract);
    let found = run(root.path(), json!({})).unwrap();
    assert_eq!(found["metadata"]["sources"], json!(["generated/contract.json"]));
    // Two, neither beside it: it names the one it expects.
    write(root.path(), "other/contract.json", &contract);
    let message = format!("{:#}", run(root.path(), json!({})).unwrap_err());
    assert!(message.contains("db/schema.json, isn't committed"), "{message}");
    // Beside it, by Prisma's default: the schema's own name.
    write(root.path(), "db/schema.json", &contract);
    let beside = run(root.path(), json!({})).unwrap();
    assert_eq!(beside["metadata"]["sources"], json!(["db/schema.json"]));
    // A Prisma 7 schema read with it is another schema.
    write(root.path(), "legacy/schema.prisma", "model A {\n  id Int @id\n}\n");
    let message = format!("{:#}", run(root.path(), json!({})).unwrap_err());
    assert!(message.contains("name the schema to read with inputs.schema"), "{message}");
}

#[test]
fn a_contract_prisma_8_can_read_but_this_reader_cant_is_refused_with_what_to_do() {
    let root = tempfile::tempdir().unwrap();
    write(root.path(), "prisma/contract.prisma", "// use prisma-8\n");
    for (contract, expected) in [
        ("{", "It isn't JSON"),
        ("{\"targetFamily\":\"sql\"}", "It has no formatVersion"),
        ("{\"formatVersion\":2,\"targetFamily\":\"sql\"}", "update Projections"),
    ] {
        write(root.path(), "prisma/contract.json", contract);
        let message = format!("{:#}", run(root.path(), json!({})).unwrap_err());
        assert!(message.contains(expected), "{message}");
        assert!(message.contains("prisma/contract.json"), "{message}");
    }
}
