//! spring-di's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and input,
//! byte for byte, so a change to how it is built can prove its output unchanged.
//!
//! The cases this crate answers itself, before the built-in's program runs (a snapshot, the trust running the
//! application requires, an invalid input, a revision without the project, a distribution without the program), always
//! run. The cases its program answers (the `projections-spring` Java library, run with the user's JDK) need the program
//! built (`node packages/extractors/sdk-java/scripts/publish.mjs`) and a JDK, and those that build the fixture
//! application with Gradle and Maven and run its context need them and the network for the application's dependencies,
//! so they run with `PROJECTIONS_NATIVE_SPRING=1` (or `PROJECTIONS_NATIVE_TESTS=1`), as
//! `packages/cli/tests/native_tools/spring.rs` does; the application's own logging (timestamps, process IDs) is their
//! diagnostics, so only their extraction or failure is pinned. How the program's own failures read, each tool answering
//! as the real one does, is the library's `LiveTest`'s to pin.

use projections_extractor_sdk::{Context, testing};
use projections_extractor_spring_di::{ID, collect};
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

fn goldens() -> PathBuf {
    fixtures().join("goldens")
}

/// Copies the directory `from` to `to`.
fn copy(from: &Path, to: &Path) {
    fs::create_dir_all(to).unwrap();
    for entry in fs::read_dir(from).unwrap() {
        let entry = entry.unwrap();
        if entry.file_type().unwrap().is_dir() {
            copy(&entry.path(), &to.join(entry.file_name()));
        } else {
            fs::copy(entry.path(), to.join(entry.file_name())).unwrap();
        }
    }
}

/// Compares `actual` with the file at `path`, byte for byte, or writes it there with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn golden(path: &Path, actual: &str) {
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, actual).unwrap();
        return;
    }
    let expected =
        fs::read_to_string(path).unwrap_or_else(|error| panic!("{}: {error}; set PROJECTIONS_UPDATE_GOLDEN=1 to write it", path.display()));
    assert!(
        expected == actual,
        "{} differs from the output; set PROJECTIONS_UPDATE_GOLDEN=1 to accept:\n{actual}",
        path.display()
    );
}

/// `text` without `root`'s spelling, so a golden doesn't depend on where the test ran.
fn portable(text: &str, root: &Path) -> String {
    let mut text = text.to_owned();
    for spelling in [root.canonicalize().unwrap_or_else(|_| root.to_path_buf()), root.to_path_buf()] {
        text = text.replace(&*spelling.to_string_lossy(), "<root>");
    }
    // The extraction's scratch directory, which a failure can name (a class file the build wrote there).
    let marker = std::env::temp_dir().join(SCRATCH).to_string_lossy().into_owned();
    while let Some(start) = text.find(&marker) {
        let name = start + marker.len();
        let end = text[name..].find(std::path::MAIN_SEPARATOR).map_or(text.len(), |at| name + at);
        text.replace_range(start..end, "<scratch>");
    }
    // A missing file, as the system says it (a build that wrote no report), spelled as Linux does.
    for code in MISSING_FILE_CODES {
        text = text.replace(&std::io::Error::from_raw_os_error(*code).to_string(), MISSING_FILE);
    }
    text
}

/// How Linux says a file is missing, as the goldens spell it.
const MISSING_FILE: &str = "No such file or directory (os error 2)";
/// The system's error codes for a missing file: Windows also says a missing directory on its path with its own.
#[cfg(windows)]
const MISSING_FILE_CODES: &[i32] = &[2, 3];
#[cfg(not(windows))]
const MISSING_FILE_CODES: &[i32] = &[2];

/// The start of an extraction's scratch directory's name, in the system's temporary directory.
const SCRATCH: &str = ".projections-spring-";

/// Pins what collecting with `cx` writes: the extraction as `<name>.json` (or the failure as `<name>.txt`), and, with
/// `diagnostics`, its diagnostics as `<name>.diagnostics.txt` when it has any.
fn check(name: &str, cx: &Context, root: &Path, diagnostics: bool) {
    match testing::extract(cx, collect) {
        Ok(extraction) => golden(
            &goldens().join(format!("{name}.json")),
            &portable(&format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap()), root),
        ),
        Err(error) => golden(&goldens().join(format!("{name}.txt")), &portable(&format!("{error:#}\n"), root)),
    }
    if !diagnostics {
        return;
    }
    let written = cx.diagnostics();
    let file = goldens().join(format!("{name}.diagnostics.txt"));
    if !written.is_empty() || file.exists() {
        golden(&file, &portable(&written, root));
    }
}

fn definition(inputs: Value) -> Value {
    json!({"id": "beans", "extractor": ID, "inputs": inputs})
}

/// A scratch revision under the workspace's `target/`, named for the case.
fn scratch(name: &str) -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/spring-di-output-tests")
        .join(format!("{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    root.canonicalize().unwrap()
}

#[test]
fn snapshots_inputs_and_trust() {
    let root = fixtures();
    let pinned = |name: &str, inputs: Value| check(name, &testing::trusted(&root, definition(inputs)), &root, true);
    pinned("snapshot", json!({"snapshot": "spring.json"}));
    pinned("snapshot-absent", json!({"snapshot": "missing.json"}));
    check(
        "untrusted",
        &testing::context(&root, definition(json!({"project": "app"}))),
        &root,
        true,
    );
    pinned("project-absent", json!({"project": "missing"}));
    pinned("build-invalid", json!({"project": "app", "build": "ant"}));
    pinned("include-invalid", json!({"project": "app", "include": "some"}));
    pinned("properties-not-strings", json!({"project": "app", "properties": {"a": 1}}));
    pinned("properties-multiline", json!({"project": "app", "properties": {"a": "x\ny"}}));
    // A carriage return would start a property of its own in the file the helper reads, overriding a default.
    let action = "spring.jpa.properties.jakarta.persistence.schema-generation.database.action";
    pinned(
        "properties-carriage-return",
        json!({"project": "app", "properties": {"zzz": format!("x\r{action}=create")}}),
    );
    pinned("profiles-invalid", json!({"project": "app", "profiles": "demo"}));
}

#[test]
fn a_snapshots_exact_numbers_are_written_as_it_wrote_them() {
    let root = scratch("snapshot-exact-numbers");
    let mut snapshot: Value = serde_json::from_str(&std::fs::read_to_string(fixtures().join("spring.json")).unwrap()).unwrap();
    let entity = snapshot["entities"].as_array_mut().unwrap().first_mut().unwrap();
    let id = entity["id"].clone();
    entity["data"]["limit"] = json!({"exactNumber": "9223372036854775807"});
    entity["data"]["note"] = json!({"~exactNumber": "12"});
    std::fs::write(root.join("snapshot.json"), serde_json::to_vec(&snapshot).unwrap()).unwrap();
    let extraction = testing::extract(&testing::trusted(&root, definition(json!({"snapshot": "snapshot.json"}))), collect).unwrap();
    let read = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap();
    assert_eq!(read["data"]["limit"], json!({"exactNumber": "9223372036854775807"}));
    assert_eq!(read["data"]["note"], json!({"~exactNumber": "12"}));
    let _ = fs::remove_dir_all(&root);
}

/// A distribution built without the program reports it, rather than run anything.
#[test]
fn a_distribution_without_the_program_says_so() {
    let root = fixtures();
    let empty = scratch("without-program");
    let installed = empty.clone();
    let cx = testing::trusted(&root, definition(json!({"project": "app"}))).with_helpers(move || Ok(Some(installed.clone())));
    let error = format!("{:#}", testing::extract(&cx, collect).unwrap_err());
    let error = error.replace(&*empty.to_string_lossy(), "<helpers>").replace('\\', "/");
    golden(&goldens().join("program-missing.txt"), &format!("{error}\n"));
    let _ = fs::remove_dir_all(&empty);
}

/// Whether the native suite is selected.
fn native() -> bool {
    ["PROJECTIONS_NATIVE_SPRING", "PROJECTIONS_NATIVE_TESTS"]
        .iter()
        .any(|name| std::env::var(name).is_ok_and(|value| value == "1"))
}

/// The fixture application (with `overlays` copied over it) built and run with the user's JDK, Gradle and Maven.
fn native_case(name: &str, overlays: &[&str], inputs: Value) {
    let root = scratch(name);
    copy(&fixtures().join("app"), &root);
    for overlay in overlays {
        copy(&fixtures().join(overlay), &root);
    }
    let cx = Context::new(ID, testing::request(&root, definition(inputs), true)).unwrap();
    check(name, &cx, &root, false);
    let _ = fs::remove_dir_all(&root);
}

#[test]
fn native_spring_boot_contexts() {
    if !native() {
        return;
    }
    // The program's own input failures, once the project is there: a file, and a directory without a build.
    let root = fixtures();
    let real = |inputs: Value| Context::new(ID, testing::request(&root, definition(inputs), true)).unwrap();
    check("project-file", &real(json!({"project": "spring.json"})), &root, false);
    check("no-build", &real(json!({})), &root, false);
    native_case("gradle", &[], json!({}));
    native_case("gradle-after", &["after"], json!({}));
    native_case(
        "gradle-all",
        &[],
        json!({"include": "all", "properties": {"spring.docker.compose.enabled": "true"}}),
    );
    native_case(
        "gradle-properties",
        &[],
        json!({"profiles": ["demo", "local"], "properties": {"orders.fraud-check.enabled": "false"}, "mainClass": "com.example.orders.OrdersApplication"}),
    );
    native_case("maven", &[], json!({"build": "maven"}));
    native_case("maven-after", &["after"], json!({"build": "maven"}));
    native_case("maven-all", &[], json!({"build": "maven", "include": "all"}));
    native_case(
        "unreachable",
        &["unreachable"],
        json!({"properties": {"spring.datasource.url": "jdbc:h2:tcp://127.0.0.1:1/orders"}}),
    );
    native_case("main-class-missing", &[], json!({"mainClass": "com.example.Missing"}));
}
