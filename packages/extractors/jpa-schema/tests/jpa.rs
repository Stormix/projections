//! The extractor against `fixtures/clinic`, a synthetic veterinary clinic's
//! Java and Kotlin entities: `jakarta.persistence` and `javax.persistence`,
//! mapped superclasses, an embeddable, enums, every relationship kind, joined and
//! single-table inheritance, element collections and a table name held in a
//! constant. Regenerate the golden extraction with
//! `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-jpa-schema`.

use anyhow::Result;
use projections_extractor_jpa::{Naming, extract_sources};
use projections_extractor_jpa_schema::collect;
use projections_extractor_sdk::testing::{self, golden};
use projections_extractor_sdk::{Context, Diagnostic, Failed, Summaries, repository_files};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").canonicalize().unwrap()
}

fn context(root: &Path, inputs: Value) -> Context {
    let files = repository_files(root).unwrap();
    let definition = json!({"id": "schema", "extractor": "jpa-schema", "inputs": inputs});
    testing::context(root, definition).with_files(files)
}

/// The extraction of `sources` with the naming `naming` names.
fn extract(sources: &[(String, String)], naming: &str) -> Result<Value> {
    extract_sources(sources, &Naming::from_input(Some(&json!(naming)))?)
}

fn clinic(inputs: Value) -> Value {
    let root = fixtures().join("clinic");
    testing::extract(&context(&root, inputs), collect).unwrap()
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap_or_else(|| panic!("no {id}"))
}

fn ids(extraction: &Value, kind: &str) -> Vec<String> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|entity| entity["kind"] == kind)
        .map(|entity| entity["id"].as_str().unwrap().to_owned())
        .collect()
}

fn has_relationship(extraction: &Value, kind: &str, from: &str, to: &str) -> bool {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["kind"] == kind && r["from"] == from && r["to"] == to)
}

#[test]
fn reads_the_clinic_mapping() {
    let extraction = clinic(json!({}));
    golden(&fixtures().join("clinic.expected.json"), &extraction);
    assert_eq!(extraction["presence"], "present");
    assert!(extraction["metadata"].get("unresolved").is_none(), "{}", extraction["metadata"]);
}

#[test]
fn foreign_keys_connect_columns_and_enums_their_cards() {
    let extraction = clinic(json!({}));
    let constraint = "constraint:table%3A%2Fanimals/foreign-key/%5B%22guardian_id%22%5D/table%3A%2Fguardians";
    assert_eq!(
        entity(&extraction, constraint)["data"],
        json!({"table": "table:/animals", "type": "foreign-key", "columns": ["guardian_id"], "target": "table:/guardians",
            "references": ["id"], "databaseName": null, "onDelete": null, "onUpdate": null})
    );
    assert!(has_relationship(&extraction, "references", constraint, "table:/guardians"));
    assert!(has_relationship(
        &extraction,
        "foreign-key",
        "column:table%3A%2Fanimals/guardian_id",
        "column:table%3A%2Fguardians/id"
    ));
    assert!(has_relationship(
        &extraction,
        "enum-type",
        "column:table%3A%2Fanimals/sex",
        "enum:Sex"
    ));
    assert_eq!(
        entity(&extraction, "enum:Sex")["data"],
        json!({"values": ["FEMALE", "MALE", "UNKNOWN"]})
    );
    // A unidirectional one-to-many with a join column puts the foreign key in the target's table.
    assert_eq!(
        entity(&extraction, "column:table%3A%2Fcheckups/animal_id")["data"]["nullable"],
        false
    );
    // The test source set's entity isn't discovered.
    assert!(!ids(&extraction, "table").iter().any(|id| id.contains("FixtureEntity")));
}

#[test]
fn spring_boot_naming_converts_every_name_to_snake_case() {
    let extraction = clinic(json!({"naming": "spring-boot"}));
    assert_eq!(extraction["metadata"]["naming"], "spring-boot");
    let tables = ids(&extraction, "table");
    for table in [
        "table:/appointment",
        "table:/appointment_clinicians",
        "table:/invoice_tags",
        "table:/billing_payments",
    ] {
        assert!(tables.contains(&table.to_owned()), "{table}: {tables:?}");
    }
    entity(&extraction, "column:table%3A%2Fcheckups/follow_up");
    entity(&extraction, "column:table%3A%2Finvoice_tags/invoice_number");
    entity(&extraction, "column:table%3A%2Fappointment_clinicians/appointment_id");
}

#[test]
fn sources_select_files_folders_and_globs() {
    let kotlin = clinic(json!({"sources": ["src/main/kotlin"]}));
    let tables = ids(&kotlin, "table");
    assert!(
        tables.contains(&"table:/rooms".to_owned()) && !tables.contains(&"table:/animals".to_owned()),
        "{tables:?}"
    );
    // The Java entities it refers to aren't scanned, so those relationships are named, not guessed.
    let unresolved = kotlin["metadata"]["unresolved"].to_string();
    assert!(
        unresolved.contains("Appointment.kt") && unresolved.contains("Animal"),
        "{unresolved}"
    );

    let globbed = clinic(json!({"sources": "src/main/java/**/billing/*.java", "exclude": ["**/Cash*.java"]}));
    let tables = ids(&globbed, "table");
    assert!(tables.contains(&"table:/card_payments".to_owned()), "{tables:?}");
    assert!(!tables.contains(&"table:/cash_payments".to_owned()), "{tables:?}");
    assert_eq!(entity(&globbed, "table:/billing_payments")["label"], "billing_payments");

    let file = clinic(json!({"sources": "src/main/kotlin/com/example/clinic/scheduling/Room.kt"}));
    assert_eq!(ids(&file, "table"), ["table:/rooms"]);
}

#[test]
fn a_revision_without_entities_is_absent() {
    let missing = clinic(json!({"sources": ["services/api/src/main/java"]}));
    assert_eq!(missing["presence"], "absent");
    assert_eq!(missing["missingInputs"], json!(["services/api/src/main/java"]));
    assert!(missing["entities"].as_array().unwrap().is_empty());

    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    std::fs::write(root.join("README.md"), "No sources yet\n").unwrap();
    let empty = testing::extract(&context(&root, json!({})), collect).unwrap();
    assert_eq!(empty["presence"], "absent");
    assert_eq!(empty["missingInputs"], json!(["**/*.java", "**/*.kt"]));

    // Java sources without an entity: present files, absent subject, missing as a revision without sources is.
    std::fs::write(root.join("Main.java"), "class Main { public static void main(String[] args) {} }\n").unwrap();
    let plain = testing::extract(&context(&root, json!({})), collect).unwrap();
    assert_eq!(plain["presence"], "absent");
    assert_eq!(plain["missingInputs"], json!(["**/*.java", "**/*.kt"]));
    assert!(plain["entities"].as_array().unwrap().is_empty());
    golden(&fixtures().join("goldens/entityless.json"), &plain);

    // A source the inputs select is the subject: it exists, so the schema is present, though empty.
    let selected = testing::extract(&context(&root, json!({"sources": "Main.java"})), collect).unwrap();
    assert_eq!(selected["presence"], "present");
    assert!(selected.get("missingInputs").is_none(), "{selected}");
    assert!(selected["entities"].as_array().unwrap().is_empty());
}

#[test]
fn a_pre_exported_snapshot_is_read_without_parsing() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let schema = extract(&[("Room.kt".to_owned(), ROOM.to_owned())], "jpa").unwrap();
    std::fs::write(root.join("schema.json"), serde_json::to_vec(&schema).unwrap()).unwrap();
    let extraction = testing::extract(&context(&root, json!({"snapshot": "schema.json"})), collect).unwrap();
    assert_eq!(extraction["metadata"]["authority"], "pre-exported database schema");
    assert_eq!(extraction["entities"], schema["entities"]);
}

#[test]
fn a_snapshots_exact_numbers_are_written_as_it_wrote_them() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    let mut schema = extract(&[("Room.kt".to_owned(), ROOM.to_owned())], "jpa").unwrap();
    let column = schema["entities"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|entity| entity["kind"] == "column")
        .unwrap();
    column["data"]["default"] = json!({"exactNumber": "9223372036854775807"});
    column["data"]["note"] = json!({"~exactNumber": "12"});
    let id = column["id"].clone();
    std::fs::write(root.join("schema.json"), serde_json::to_vec(&schema).unwrap()).unwrap();
    let extraction = testing::extract(&context(&root, json!({"snapshot": "schema.json"})), collect).unwrap();
    let read = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap();
    assert_eq!(read["data"]["default"], json!({"exactNumber": "9223372036854775807"}));
    assert_eq!(read["data"]["note"], json!({"~exactNumber": "12"}));
}

#[test]
fn invalid_mapping_sources_fail_with_their_location() {
    let error = extract(
        &[(
            "Broken.java".to_owned(),
            "import jakarta.persistence.Entity;\n@Entity class Broken { String name = \"x;\n}\n".to_owned(),
        )],
        "jpa",
    )
    .unwrap_err();
    // Its summary is the built-in's own words; the parser's problem is its first error, at its line.
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "A JPA source doesn't parse: fix its syntax, or leave it out with inputs.exclude"
    );
    assert_eq!(failed.first, Some(Diagnostic::new("unclosed string").at("Broken.java", Some(2))));
    // A file without a mapping that this reader can't parse is skipped.
    let skipped = extract(&[("Odd.java".to_owned(), "class Odd { String s = \"x;\n}\n".to_owned())], "jpa").unwrap();
    assert!(skipped["entities"].as_array().unwrap().is_empty(), "{skipped}");
    assert!(extract(&[], "snake").is_err());
}

const ROOM: &str = "import jakarta.persistence.*\n@Entity class Room(@Id var id: Long? = null)\n";
