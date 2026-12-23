use projections_extractor_sdk::{Failed, Output, Summaries, normalize_extraction, testing};
use projections_extractor_swift_public_api::{ID, collect, requires_trust};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
        .canonicalize()
        .unwrap()
}

fn fixtures() -> PathBuf {
    fixture("compatibility")
}

/// The extraction of `{graphs}.symbols` in a fixture, which the Engine must accept.
fn import(fixture: &Path, graphs: &str, module: &str) -> Value {
    let definition = json!({"id": "api", "extractor": ID, "inputs": {"symbolGraphPath": format!("{graphs}.symbols"), "modules": [module]}});
    let extraction = testing::extract(&testing::context(fixture, definition), collect).unwrap();
    if let Err(error) = normalize_extraction(&extraction) {
        panic!("{}/{graphs}.symbols: {error:#}", fixture.display());
    }
    extraction
}

fn imported(side: &str) -> Value {
    import(&fixtures(), side, "Ledger")
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
        .unwrap_or_else(|| panic!("no {id}"))
}

#[test]
fn imports_symbol_graphs_as_public_declarations_with_contracts() {
    let (before, after) = (imported("before"), imported("after"));
    projections_extractor_sdk::testing::golden(&fixtures().join("after.expected.json"), &after);
    assert_eq!(after["metadata"]["ecosystem"], "swift");
    let ledger = |extraction: &Value| entity(extraction, "swift:Ledger.Ledger")["data"]["contract"].clone();
    assert_eq!(ledger(&before).get("sealed"), None, "open class");
    assert_eq!(ledger(&after)["sealed"], true);
    assert_eq!(
        ledger(&after)["typeParameters"],
        json!([{"name": "Store", "constraints": ["RangeReplaceableCollection"]}])
    );
    assert_eq!(ledger(&after)["native"]["where"], json!(["Store.Element == Entry"]));
    let record = |extraction: &Value| entity(extraction, "swift:Ledger.Ledger.record(_:)")["data"]["contract"].clone();
    assert_eq!(record(&before)["native"]["open"], true);
    assert_eq!(record(&after)["native"]["async"], true);
    assert_eq!(record(&after)["signatures"][0]["returns"]["text"], "Int");
    // A protocol requirement without a default implementation must be implemented.
    assert_eq!(entity(&after, "swift:Ledger.Account.owner")["data"]["contract"]["abstract"], true);
    assert_eq!(
        entity(&after, "swift:Ledger.Account.post(_:)")["data"]["contract"].get("abstract"),
        None
    );
    let init = &entity(&after, "swift:Ledger.Entry.init(amount:kind:memo:)")["data"]["contract"]["signatures"][0];
    assert_eq!(init["returns"]["text"], "Entry");
    assert_eq!(
        init["parameters"][2],
        json!({"name": "memo", "type": {"text": "String?"}, "optional": true, "default": "nil", "variadic": false, "passing": "value"})
    );
    let add = &entity(&after, "swift:Ledger.Ledger.add(_:)")["data"]["contract"];
    assert_eq!(add["attributes"], json!(["@available(*, deprecated, message: \"Use record(_:)\")"]));
    // LedgerCore's Amount, re-exported, with the conformance Ledger adds.
    let amount = &entity(&after, "swift:Ledger.Amount")["data"]["contract"];
    assert!(
        amount["supertypes"]
            .as_array()
            .unwrap()
            .contains(&json!({"relation": "implements", "type": "Swift.Comparable"}))
    );
    entity(&after, "swift:Ledger.EntryKind.adjustment");
    entity(&after, "swift:Ledger.Amount.<(_:_:)");
}

#[test]
fn dump_symbol_graph_runs_with_trust_for_the_library_products_modules() {
    let root = fixtures().join("after");
    let definition = json!({"id": "api", "extractor": ID, "inputs": {"swiftPath": "/opt/swift/bin/swift"}});
    // Untrusted, it says so in its own words; the SDK's refusal is its first error.
    let untrusted = Failed::summarized(&collect(&testing::context(&root, definition.clone())).unwrap_err(), Summaries::Sdk);
    assert_eq!(
        untrusted.summary,
        "Building the package's symbol graphs runs the project's code, so it needs trust: review the projection, then pass --trust"
    );
    let runs: Arc<Mutex<Vec<Vec<String>>>> = Arc::default();
    let recorded = Arc::clone(&runs);
    let cx = testing::trusted(&root, definition).with_tools(move |call| {
        recorded.lock().unwrap().push(call.argv.to_vec());
        let stdout = if call.argv.iter().any(|arg| arg == "dump-package") {
            json!({"name": "Ledger", "products": [{"name": "Ledger", "type": {"library": ["automatic"]}, "targets": ["Ledger"]}], "dependencies": [], "targets": []}).to_string()
        } else {
            format!("Build complete!\nFiles written to {}\n", fixtures().join("after.symbols").display())
        };
        Ok(Output { stdout, stderr: String::new() })
    });
    let extraction = collect(&cx).unwrap();
    entity(&extraction, "swift:Ledger.Ledger");
    assert!(
        !extraction["entities"]
            .as_array()
            .unwrap()
            .iter()
            .any(|e| e["id"] == "swift:LedgerCore"),
        "only the library product's module"
    );
    let runs = runs.lock().unwrap();
    assert_eq!(runs[1][..3], ["/opt/swift/bin/swift", "package", "--package-path"]);
    assert!(runs[1].contains(&"--scratch-path".to_owned()));
    assert!(
        runs[1].ends_with(
            &[
                "dump-symbol-graph",
                "--skip-synthesized-members",
                "--minimum-access-level",
                "public",
                "--skip-inherited-docs"
            ]
            .map(str::to_owned)
        )
    );
}

#[test]
fn a_dump_that_fails_after_writing_the_librarys_graphs_still_counts() {
    let root = fixtures().join("after");
    let dump = |modules: Option<Value>| {
        let mut definition = json!({"id": "api", "extractor": ID, "inputs": {"swiftPath": "/opt/swift/bin/swift"}});
        if let Some(modules) = modules {
            definition["inputs"]["modules"] = modules;
        }
        let cx = testing::trusted(&root, definition).with_tools(move |call| {
            if call.argv.iter().any(|arg| arg == "dump-package") {
                let stdout = json!({"name": "Ledger", "products": [{"name": "Ledger", "type": {"library": ["automatic"]}, "targets": ["Ledger"]}], "dependencies": [], "targets": []}).to_string();
                return Ok(Output { stdout, stderr: String::new() });
            }
            // SwiftPM on Linux: the library's graphs, then a failure for the synthesized test runner.
            Err(projections_extractor_sdk::Failure {
                message: "swift exited with exit code 1".into(),
                stdout: format!("Files written to {}\n", fixtures().join("after.symbols").display()).into_bytes(),
                stderr: b"error: LedgerPackageTests: cannot emit a symbol graph".to_vec(),
            }
            .into())
        });
        let result = collect(&cx);
        (result, cx.diagnostics())
    };
    let (extraction, diagnostics) = dump(None);
    entity(&extraction.unwrap(), "swift:Ledger.Ledger");
    assert!(
        diagnostics.contains("warning:") && diagnostics.contains("LedgerPackageTests"),
        "{diagnostics}"
    );
    // A module the extraction reads without a graph is still a failure.
    let (extraction, _) = dump(Some(json!(["Ledger", "Reports"])));
    assert!(format!("{:#}", extraction.unwrap_err()).contains("exit code 1"));
}

#[test]
fn importing_symbol_graphs_needs_no_trust() {
    assert!(!requires_trust(&json!({"symbolGraphPath": "graphs"})));
    assert!(requires_trust(&json!({})));
}

#[test]
fn imported_graphs_are_the_revisions_files_and_each_module_keeps_its_own_symbols() {
    // A copy of the graphs with a stale one on disk that isn't one of the revision's files.
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/swift-public-api-tests")
        .join(std::process::id().to_string());
    let folder = root.join("graphs");
    let _ = std::fs::remove_dir_all(&root);
    std::fs::create_dir_all(&folder).unwrap();
    for entry in std::fs::read_dir(fixtures().join("after.symbols")).unwrap() {
        let entry = entry.unwrap();
        std::fs::copy(entry.path(), folder.join(entry.file_name())).unwrap();
    }
    std::fs::write(folder.join("Stale.symbols.json"), "not json").unwrap();
    let files = vec!["graphs/Ledger.symbols.json".to_owned(), "graphs/LedgerCore.symbols.json".to_owned()];
    let definition = json!({"id": "api", "extractor": ID, "inputs": {"symbolGraphPath": "graphs"}});
    let extraction = collect(&testing::context(&root.canonicalize().unwrap(), definition).with_files(files));
    std::fs::remove_dir_all(&root).unwrap();
    let extraction = extraction.unwrap();
    // Ledger re-exports Amount and adds Comparable; LedgerCore's Amount doesn't have it.
    let supertypes = |id: &str| entity(&extraction, id)["data"]["contract"]["supertypes"].clone();
    assert!(
        supertypes("swift:Ledger.Amount")
            .as_array()
            .unwrap()
            .contains(&json!({"relation": "implements", "type": "Swift.Comparable"}))
    );
    assert!(
        !supertypes("swift:LedgerCore.Amount")
            .as_array()
            .unwrap()
            .contains(&json!({"relation": "implements", "type": "Swift.Comparable"}))
    );
    entity(&extraction, "swift:Ledger.Amount.<(_:_:)");
    let readonly = |id: &str| entity(&extraction, id)["data"]["contract"].get("readonly").cloned();
    assert_eq!(readonly("swift:LedgerCore.Amount.minorUnits"), None, "a stored var");
    assert_eq!(readonly("swift:LedgerCore.Amount.currency"), Some(json!(true)), "a let");
    assert_eq!(readonly("swift:Ledger.Account.id"), Some(json!(true)), "{{ get }}");
}

#[test]
fn declarations_sharing_a_path_are_one_valid_entity_that_tells_them_apart() {
    let root = fixture("constrained-extensions");
    let extraction = import(&root, "package", "Repro");
    projections_extractor_sdk::testing::golden(&root.join("package.expected.json"), &extraction);
    let data = |id: &str| entity(&extraction, id)["data"].clone();
    let wheres = |contract: &Value| -> Vec<Value> {
        contract["native"]["declarations"]
            .as_array()
            .unwrap()
            .iter()
            .map(|declaration| declaration["native"]["where"].clone())
            .collect()
    };
    // #290: the same static property in two constrained extensions.
    let required = data("swift:Repro.Validation.required");
    assert_eq!(
        required["signature"],
        "static let required: Validation<Bool> where Value == Bool\nstatic let required: Validation<Int> where Value == Int"
    );
    let contract = &required["contract"];
    assert_eq!(contract["static"], true);
    assert_eq!(contract.get("type"), None, "the declarations' types differ");
    let types: Vec<&Value> = contract["native"]["declarations"]
        .as_array()
        .unwrap()
        .iter()
        .map(|declaration| &declaration["type"]["text"])
        .collect();
    assert_eq!(types, ["Validation<Bool>", "Validation<Int>"]);
    assert_eq!(wheres(contract), [json!(["Value == Bool"]), json!(["Value == Int"])]);
    // Each kind of member, and a conformance constraint.
    for (id, lines) in [
        // The clause goes before accessors, and joins a declaration's own.
        (
            "swift:Repro.Box.subscript(_:)",
            "subscript(index: Int) -> Bool where Value == Bool { get }\nsubscript(index: Int) -> Int where Value == Int { get }\n\
             subscript<K>(key: K) -> Bool where K : Hashable, Value == Bool { get }\n\
             subscript<K>(key: K) -> Int where K : Hashable, Value == Int { get }",
        ),
        (
            "swift:Repro.Box.count(_:)",
            "func count<S>(_ items: S) -> Int where S : Sequence, S.Element == Bool, Value == Bool\n\
             func count<S>(_ items: S) -> Int where S : Sequence, S.Element == Int, Value == Int",
        ),
        (
            "swift:Repro.Box.Element",
            "typealias Element = Bool where Value == Bool\ntypealias Element = Int where Value == Int",
        ),
        (
            "swift:Repro.Box.describe()",
            "func describe() -> String where Value == Bool\nfunc describe() -> String where Value == Int",
        ),
        (
            "swift:Repro.Box.comparable",
            "var comparable: Bool where Value : Equatable { get }\nvar comparable: Bool where Value : Hashable { get }",
        ),
        // A static and an instance property: no extension tells them apart.
        ("swift:Repro.Box.shared", "static var shared: Int { get }\nvar shared: Int { get }"),
        // Overloads in the type itself.
        (
            "swift:Repro.Box.describe(_:)",
            "func describe(_ other: Int) -> String\nfunc describe(_ other: String) -> String",
        ),
        // Members of constrained extensions of another module's type.
        (
            "swift:Repro/extension Swift.Array.total",
            "var total: Int where Element == Int { get }\nvar total: Double where Element == Double { get }",
        ),
    ] {
        assert_eq!(data(id)["signature"], lines, "{id}");
    }
    let describe = &data("swift:Repro.Box.describe()")["contract"];
    assert_eq!(describe["signatures"].as_array().unwrap().len(), 2);
    assert_eq!(wheres(describe), [json!(["Value == Bool"]), json!(["Value == Int"])]);
    let comparable = &data("swift:Repro.Box.comparable")["contract"];
    assert_eq!(comparable["type"], json!({"text": "Bool"}), "a fact they share");
    assert_eq!(wheres(comparable), [json!(["Value: Equatable"]), json!(["Value: Hashable"])]);
    // One declaration keeps its contract as it was.
    assert_eq!(data("swift:Repro.Validation.isValid")["contract"]["native"], Value::Null);
}

/// The failure, and the diagnostics, of a dump whose stand-in `swift` fails after writing `stderr`.
fn failed_dump(stderr: &str) -> (Failed, String) {
    let definition = json!({"id": "api", "extractor": ID, "inputs": {"swiftPath": "swift"}});
    let said = stderr.to_owned();
    let cx = testing::trusted(&fixtures().join("after"), definition).with_tools(move |call| {
        if call.argv.iter().any(|arg| arg == "dump-package") {
            let stdout = json!({"name": "Ledger", "products": [{"name": "Ledger", "type": {"library": ["automatic"]}, "targets": ["Ledger"]}], "dependencies": [], "targets": []}).to_string();
            return Ok(Output { stdout, stderr: String::new() });
        }
        Err(projections_extractor_sdk::Failure {
            message: "swift exited with exit code 1".into(),
            stdout: Vec::new(),
            stderr: said.clone().into_bytes(),
        }
        .into())
    });
    let error = collect(&cx).unwrap_err();
    (Failed::summarized(&error, Summaries::Sdk), cx.diagnostics())
}

#[test]
fn a_failed_build_names_its_first_compiler_error_and_logs_all_it_said() {
    let source = fixtures().join("after/Sources/Ledger/Ledger.swift");
    // SwiftPM on Linux: the compiler's error after its progress, then the failed command line and more, then its own.
    let stderr = format!(
        "Building for debugging...\n[9 / 13] Ledger{}:3:8: error: no such module 'Network'\n 3 | import Network\n   |        `- error: no such module 'Network'\nFailed frontend command:\n/usr/bin/swift-frontend {}\n{}error: Build failed\nerror: fatalError\n",
        source.display(),
        "-Xcc -I/scratch/include ".repeat(400),
        "[Compiling] Ledger.swift\n".repeat(100),
    );
    let (failed, diagnostics) = failed_dump(&stderr);
    assert_eq!(
        failed.summary,
        "The package's build failed with 1 compiler error: a module it imports isn't available with this toolchain (an Apple framework on Linux, say): guard the import with #if canImport, or extract where the module is available"
    );
    // The first error in the extractor's words: the missing module, by its name.
    let first = failed.first.unwrap();
    assert_eq!(
        (first.path.as_deref(), first.line, first.column, first.message.as_str()),
        (Some("Sources/Ledger/Ledger.swift"), Some(3), Some(8), "no such module Network")
    );
    // The run's log holds all it said, the compiler's error and the noise after it included.
    assert!(diagnostics.contains(stderr.trim_end()), "{diagnostics}");

    // Any other error is only a compiler error, and one outside the project isn't located.
    let stderr = "/scratch/checkouts/Dep/Sources/Dep/Dep.swift:1:5: error: cannot find 'token-s3cr3t' in scope\nerror: Build failed\n";
    let (failed, diagnostics) = failed_dump(stderr);
    assert_eq!(
        failed.summary,
        "The package's build failed with 1 compiler error: make it build with this swift where extraction runs"
    );
    let first = failed.first.unwrap();
    assert_eq!(
        (first.path.as_deref(), first.line, first.message.as_str()),
        (None, None, "a compiler error")
    );
    assert!(!format!("{}{first:?}", failed.summary).contains("s3cr3t"));
    assert!(diagnostics.contains("cannot find 'token-s3cr3t' in scope"), "{diagnostics}");
}
