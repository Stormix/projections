use super::*;
use projections_extractor_sdk::{Summaries, repository_files, testing};
use std::path::Path;

/// An untrusted run over `root` with `inputs`, which never starts Java.
fn context(root: &Path, inputs: Value) -> Context {
    let definition = json!({"id": "schema", "extractor": ID, "inputs": inputs});
    testing::context(root, definition)
        .with_files(repository_files(root).unwrap())
        .with_tools(|call| unreachable!("{:?} runs", call.argv))
}

/// A schema with one table and one column, as a team exports it.
fn schema() -> Value {
    json!({"protocolVersion": 0, "schema": "database/v0",
        "entities": [
            {"id": "table:/rooms", "kind": "table", "label": "rooms", "data": {"name": "rooms"}},
            {"id": "column:table%3A%2Frooms/id", "kind": "column", "label": "id",
                "data": {"table": "table:/rooms", "type": "Long", "default": {"exactNumber": "9223372036854775807"},
                    "note": {"~exactNumber": "12"}}}
        ],
        "relationships": [],
        "metadata": {"authority": "pre-exported database schema"}})
}

/// A pre-exported snapshot is read as it is, exact numbers and all, without Java; one the revision lacks is a missing
/// input.
#[test]
fn a_snapshot_is_read_without_java() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    std::fs::write(root.join("schema.json"), serde_json::to_vec(&schema()).unwrap()).unwrap();
    let extraction = testing::extract(&context(&root, json!({"snapshot": "schema.json"})), collect).unwrap();
    assert_eq!(extraction["metadata"]["authority"], "pre-exported database schema");
    let column = &extraction["entities"][1]["data"];
    assert_eq!(column["default"], json!({"exactNumber": "9223372036854775807"}));
    assert_eq!(column["note"], json!({"~exactNumber": "12"}));
    let missing = testing::extract(&context(&root, json!({"snapshot": "exports/gone.json"})), collect).unwrap();
    assert_eq!(missing["presence"], "absent");
    assert_eq!(missing["missingInputs"], json!(["exports/gone.json"]));
    std::fs::write(root.join("broken.json"), "{").unwrap();
    let failed = Failed::summarized(
        &testing::extract(&context(&root, json!({"snapshot": "broken.json"})), collect).unwrap_err(),
        Summaries::Sdk,
    );
    assert_eq!(failed.summary, UNREADABLE);
    assert_eq!(failed.first.unwrap().path.as_deref(), Some("broken.json"));
}

/// An invalid input fails as the library fails on it, in its order and words, without Java: a snapshot alone when it's
/// given, then the naming, the excluded globs, then the sources.
#[test]
fn invalid_inputs_fail_without_java() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    for (inputs, summary, first) in [
        (json!({"snapshot": 42}), SNAPSHOT, "inputs.snapshot"),
        (
            json!({"naming": "snake", "sources": 42}),
            "inputs.naming isn't a naming strategy: set it to jpa or spring-boot",
            "inputs.naming must be \"jpa\" or \"spring-boot\"",
        ),
        (json!({"exclude": [""], "sources": 42}), INVALID_EXCLUDE, "JPA exclude"),
        (json!({"exclude": "**/*.kt", "sources": []}), INVALID_EXCLUDE, "JPA exclude"),
        (json!({"sources": [1]}), INVALID_SOURCES, "JPA sources"),
        (json!({"sources": ["src", " "]}), INVALID_SOURCES, "JPA sources"),
        (
            json!({"sources": []}),
            INVALID_SOURCES,
            "inputs.sources must name at least one file, folder or glob",
        ),
        // A selection with `..` is refused, whether it comes back into the project (a folder, which once selected
        // nothing; a file, which was once read under a path with `..` in it; a glob, which matched nothing) or leaves it.
        (
            json!({"sources": ["src/../src/main/java"]}),
            INVALID_SOURCES,
            "The anchor \"src/../src/main/java\" isn't within the project",
        ),
        (
            json!({"sources": "./src/main/../main/java/Order.java"}),
            INVALID_SOURCES,
            "The anchor \"src/main/../main/java/Order.java\" isn't within the project",
        ),
        (
            json!({"sources": ["src/main/java", "src/../src/**/*.java"]}),
            INVALID_SOURCES,
            "The anchor \"src/../src/**/*.java\" isn't within the project",
        ),
        (
            json!({"sources": ["../elsewhere/"]}),
            INVALID_SOURCES,
            "The anchor \"../elsewhere\" isn't within the project",
        ),
        (
            json!({"sources": "/srv/app"}),
            INVALID_SOURCES,
            "The anchor \"/srv/app\" isn't within the project",
        ),
        // A root, a Windows drive and a `..` behind a backslash leave it too.
        (
            json!({"sources": ["///"]}),
            INVALID_SOURCES,
            "The anchor \"///\" isn't within the project",
        ),
        (
            json!({"sources": ["C:/app"]}),
            INVALID_SOURCES,
            "The anchor \"C:/app\" isn't within the project",
        ),
        // Rooted once the program strips its `./`.
        (
            json!({"sources": [".//src/main/java"]}),
            INVALID_SOURCES,
            "isn't within the project",
        ),
        (json!({"sources": ["./C:/app"]}), INVALID_SOURCES, "isn't within the project"),
        (json!({"sources": ["src\\..\\app"]}), INVALID_SOURCES, "isn't within the project"),
    ] {
        let error = testing::extract(&context(&root, inputs.clone()), collect).unwrap_err();
        let failed = Failed::summarized(&error, Summaries::Sdk);
        assert_eq!(failed.summary, summary, "{inputs}");
        let message = failed.first.unwrap().message;
        assert!(message.contains(first), "{inputs}: {message}");
    }
}

/// Doctor's question, `starts_java`, is the extraction's: Java only for sources it selects or discovers.
#[test]
fn it_starts_java_only_for_sources() {
    let definition = |inputs: Value| json!({"id": "schema", "extractor": ID, "inputs": inputs});
    let sources = ["src/main/java/Order.java".to_owned()];
    let nothing = ["README.md".to_owned(), "src/test/java/Fixture.java".to_owned()];
    assert!(starts_java(&definition(json!({})), &sources));
    assert!(!starts_java(&definition(json!({})), &nothing));
    assert!(starts_java(&definition(json!({"sources": ["src"]})), &nothing));
    assert!(!starts_java(&definition(json!({"snapshot": "schema.json"})), &sources));
    assert!(!starts_java(&definition(json!({"naming": "snake"})), &sources));
}

/// It never needs trust, and needs Java only to read sources.
#[test]
fn it_needs_java_only_for_sources() {
    assert!(!requires_trust(&json!({})));
    assert_eq!(programs(&json!({"naming": "spring-boot"}))[0].program, JAVA);
    assert!(programs(&json!({"snapshot": "schema.json"})).is_empty());
}

/// A revision without a source to discover is absent, as the program writes it, without Java; one with a source needs
/// the program.
#[test]
fn a_revision_without_sources_is_absent_without_java() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path().canonicalize().unwrap();
    std::fs::write(root.join("README.md"), "No sources yet\n").unwrap();
    std::fs::create_dir_all(root.join("src/test/java")).unwrap();
    std::fs::write(root.join("src/test/java/Fixture.java"), "class Fixture {}\n").unwrap();
    let extraction = testing::extract(&context(&root, json!({"naming": "spring-boot"})), collect).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["**/*.java", "**/*.kt"]));
    assert_eq!(extraction["metadata"]["naming"], "spring-boot");
    assert_eq!(extraction["metadata"]["sources"], json!([]));
    // A source to discover needs the program, which tools that never run here can't start.
    std::fs::write(root.join("Main.java"), "class Main {}\n").unwrap();
    assert!(testing::extract(&context(&root, json!({})), collect).is_err());
}

/// What it writes for a revision without sources is the library's: its authority and limitations, word for word.
#[test]
fn its_words_are_the_librarys() {
    let library = Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-java/jpa/src/main/java/com/githubnext/projections/extractors/jpa");
    let schema = std::fs::read_to_string(library.join("JpaSchema.java")).unwrap();
    for limitation in LIMITATIONS {
        assert!(schema.contains(&json!(limitation).to_string()), "{limitation}");
    }
    let database = std::fs::read_to_string(library.join("JpaDatabase.java")).unwrap();
    assert!(database.contains(&json!(AUTHORITY).to_string()));
}
