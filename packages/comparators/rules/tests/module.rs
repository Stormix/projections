//! The interpreter runs in the engine's WebAssembly build: compiled as a
//! comparator module (zero imports, the comparator ABI) and run in the
//! sandboxed comparator runtime (wasmi, with fuel and memory bounds), it
//! produces the same comparisons as natively, and the runtime's bounds stop
//! rules that would compute without end or grow without bound.

mod common;

use common::{canonicalize, read, root, rules_text};
use projections_comparator_rules::compare;
use projections_comparator_runtime::{ComparatorError, ComparatorModule, Limits, MEMORY_PER_INPUT_BYTE};
use serde_json::{Value, json};
use std::path::PathBuf;
use std::process::Command;

fn build() -> PathBuf {
    let target = root().join("target/comparator-module-test");
    let status = Command::new(std::env::var("CARGO").unwrap_or_else(|_| "cargo".into()))
        .current_dir(root())
        .args([
            "rustc",
            "--locked",
            "--release",
            "-p",
            "projections-comparator-rules",
            "--target",
            "wasm32-unknown-unknown",
            "--lib",
            "--crate-type",
            "cdylib",
            "--target-dir",
        ])
        .arg(&target)
        .args(["--", "-C", "link-arg=--max-memory=4294967296"])
        .env_remove("RUSTC_WORKSPACE_WRAPPER")
        .env_remove("RUSTC_WRAPPER")
        .env_remove("CARGO_ENCODED_RUSTFLAGS")
        .env_remove("RUSTFLAGS")
        .status()
        .expect("run cargo");
    assert!(status.success(), "build the rules comparator module");
    target.join("wasm32-unknown-unknown/release/projections_comparator_rules.wasm")
}

fn run(module: &ComparatorModule, rules: &str, before: &Value, after: &Value, limits: &Limits) -> Result<Value, ComparatorError> {
    let input = json!({"protocolVersion": 0, "before": before, "after": after,
        "baseline": {"protocolVersion": 0, "changes": [], "steps": []}, "options": {"rules": rules}});
    module.compare(&input, limits)
}

/// `f0(s) = s + s`, `f1(s) = f0(s + s)`, ...: an acyclic call graph whose
/// result is 2^depth times its input.
pub fn doubling(depth: usize) -> String {
    let mut functions = serde_json::Map::new();
    functions.insert("f0".into(), json!({"params": ["s"], "body": "s + s"}));
    for level in 1..depth {
        functions.insert(
            format!("f{level}"),
            json!({"params": ["s"], "body": format!("f{}(s + s)", level - 1)}),
        );
    }
    // JSON is YAML, too.
    json!({"format": "projections.comparator", "version": 0, "functions": functions,
        "metadata": {"values": {"size": format!("size(f{}('x'))", depth - 1)}}})
    .to_string()
}

#[test]
fn the_module_runs_the_rules_in_the_sandbox() {
    common::with_stack(the_module_runs_the_rules_in_the_sandbox_);
}

fn the_module_runs_the_rules_in_the_sandbox_() {
    let bytes = std::fs::read(build()).unwrap();
    eprintln!("rules.wasm: {} bytes", bytes.len());
    // Loading checks zero imports and the comparator ABI exports.
    let module = ComparatorModule::load(&bytes).unwrap();
    // Editors' language service is a separate module (`rules-editor.wasm`),
    // so viewers don't download it.
    assert!(
        !bytes
            .windows(b"projections_rules_editor".len())
            .any(|window| window == b"projections_rules_editor"),
        "rules.wasm must not carry the editor language service"
    );
    let limits = Limits::default();
    let fixtures = root().join("packages/renderers");
    let pairs = [
        (
            "priority-order",
            fixtures.join("graph/fixtures/platform-before.json"),
            fixtures.join("graph/fixtures/platform-after.json"),
        ),
        (
            "priority-order",
            fixtures.join("file-packing/fixtures/opensource-before.json"),
            fixtures.join("file-packing/fixtures/opensource-after.json"),
        ),
        (
            "moved-components",
            root().join("examples/comparators/moved-components/fixtures/before.json"),
            root().join("examples/comparators/moved-components/fixtures/after.json"),
        ),
        (
            "runtime-policy",
            root().join("packages/extractors/tetragon-policies/tests/fixtures/credentials/before.expected.json"),
            root().join("packages/extractors/tetragon-policies/tests/fixtures/credentials/after.expected.json"),
        ),
        (
            "agentic-workflows",
            root().join("packages/extractors/github-agentic-workflows/tests/fixtures/docs-bot/before.expected.json"),
            root().join("packages/extractors/github-agentic-workflows/tests/fixtures/docs-bot/after.expected.json"),
        ),
        (
            "api-compatibility",
            fixtures.join("api/fixtures/go-before.json"),
            fixtures.join("api/fixtures/go-after.json"),
        ),
        (
            "api-compatibility",
            fixtures.join("api/fixtures/typescript-before.json"),
            fixtures.join("api/fixtures/typescript-after.json"),
        ),
    ];
    for (name, before, after) in pairs {
        // A quick run (debug builds) interprets the module in an unoptimized
        // runtime: it leaves out the largest fixture and the API rules.
        let large = before.to_string_lossy().contains("file-packing");
        if common::quick() && (large || name == "api-compatibility") {
            continue;
        }
        let (text, before, after) = (rules_text(name), read(&before), read(&after));
        let native = compare(&text, &before, &after, &json!({})).unwrap();
        let sandboxed = run(&module, &text, &before, &after, &limits).unwrap();
        assert_eq!(canonicalize(&sandboxed), canonicalize(&native), "{name}");
        // The runtime runs the same module for a rules file, and identifies it
        // by the digest this crate defines.
        let rules = ComparatorModule::load_rules(&bytes, text.as_bytes()).unwrap();
        assert!(rules.is_rules());
        let canonical = projections_comparator_rules::Comparator::from_yaml(&text).unwrap();
        assert_eq!(
            rules.digest(),
            projections_comparator_rules::digest(&projections_comparator_runtime::interpreter_digest(&bytes), canonical.canonical())
        );
        let input = json!({"protocolVersion": 0, "before": before, "after": after,
            "baseline": {"protocolVersion": 0, "changes": [], "steps": []}, "options": {}});
        assert_eq!(
            canonicalize(&rules.compare(&input, &Limits::rules()).unwrap()),
            canonicalize(&native),
            "{name}"
        );
    }

    // CEL terminates, but not cheaply: a quadratic comprehension over its range
    // limit is 10^12 steps. The cost budget, or before it the runtime's fuel, stops it.
    let busy = json!({"format": "projections.comparator", "version": 0,
        "metadata": {"values": {"busy": "lists.range(1000000).filter(i, lists.range(1000000).exists(j, j == i + 1000000)).size()"}}})
    .to_string();
    let empty = json!({"protocolVersion": 0, "schema": "graph/v0", "entities": [], "relationships": []});
    let fuel = Limits {
        fuel: 2_000_000_000,
        ..Limits::default()
    };
    let result = run(&module, &busy, &empty, &empty, &fuel);
    assert!(
        matches!(&result, Err(ComparatorError::OutOfFuel { .. }))
            || matches!(&result, Err(ComparatorError::Comparator(message)) if message.contains("cost-limit")),
        "{result:?}"
    );

    // Acyclic functions can still build a value exponential in the rules' size:
    // 2^32 bytes from 32 functions. The runtime's memory bound (here 32 MiB)
    // stops it.
    let small_memory = Limits {
        max_memory_bytes: 32 * 1024 * 1024,
        ..Limits::default()
    };
    let result = run(&module, &doubling(32), &empty, &empty, &small_memory);
    assert!(
        matches!(result, Err(ComparatorError::MemoryLimit { .. } | ComparatorError::Trap(_)))
            || matches!(&result, Err(ComparatorError::Comparator(message)) if message.contains("cost-limit")),
        "{result:?}"
    );
    // Problems in a rules file are found when it loads, with their lines.
    let invalid = ComparatorModule::load_rules(
        &bytes,
        b"format: projections.comparator\nversion: 0\nmetadata:\n  values:\n    x: nope(1)\n",
    )
    .unwrap_err();
    assert!(
        invalid.to_string().contains("Line 5, column 8: Undeclared function `nope`"),
        "{invalid}"
    );
    // The same shape at a harmless depth runs.
    let small = run(&module, &doubling(4), &empty, &empty, &limits).unwrap();
    assert_eq!(small["metadata"]["size"], 16);
}

/// Loose regression ceilings for rules in the sandbox, the way every host runs
/// them: they catch pathological regressions, not small slowdowns. Each is the
/// best of three runs on a loaded machine; typical times are well below them
/// (docs/design/declarative-comparators.md, Performance). They need optimized
/// code (`cargo test --release`, or `DECLARATIVE_FULL`): an unoptimized wasmi
/// is 50-100 times slower.
#[test]
fn rules_stay_within_their_sandboxed_regression_ceilings() {
    if cfg!(debug_assertions) {
        eprintln!("Regression ceilings are measured in optimized builds: cargo test --release");
        return;
    }
    common::with_stack(rules_stay_within_their_sandboxed_regression_ceilings_);
}

fn rules_stay_within_their_sandboxed_regression_ceilings_() {
    use std::time::{Duration, Instant};
    let interpreter = ComparatorModule::load(&std::fs::read(build()).unwrap()).unwrap();
    let fixtures = root().join("packages/renderers");
    let ceilings = [
        // The largest fixture: 1,600 entities on each side.
        (
            "priority-order",
            fixtures.join("file-packing/fixtures/opensource-before.json"),
            fixtures.join("file-packing/fixtures/opensource-after.json"),
            Duration::from_secs(2),
        ),
        (
            "api-compatibility",
            fixtures.join("api/fixtures/typescript-before.json"),
            fixtures.join("api/fixtures/typescript-after.json"),
            Duration::from_millis(500),
        ),
        (
            "api-compatibility",
            fixtures.join("api/fixtures/go-before.json"),
            fixtures.join("api/fixtures/go-after.json"),
            Duration::from_millis(500),
        ),
        (
            "runtime-policy",
            root().join("packages/extractors/tetragon-policies/tests/fixtures/credentials/before.expected.json"),
            root().join("packages/extractors/tetragon-policies/tests/fixtures/credentials/after.expected.json"),
            Duration::from_millis(500),
        ),
    ];
    for (name, before, after, ceiling) in ceilings {
        let fixture = before.display().to_string();
        let input = json!({"protocolVersion": 0, "before": read(&before), "after": read(&after),
            "baseline": {"protocolVersion": 0, "changes": [], "steps": []}, "options": {}});
        // Checked once per content, as hosts cache it; each comparison then
        // runs in a fresh sandboxed instance.
        let rules = ComparatorModule::rules(&interpreter, rules_text(name).as_bytes()).unwrap();
        let best = (0..3)
            .map(|_| {
                let start = Instant::now();
                rules.compare(&input, &Limits::rules()).unwrap();
                start.elapsed()
            })
            .min()
            .unwrap();
        eprintln!("{name} on {fixture}: {} ms in the sandbox", best.as_millis());
        assert!(
            best <= ceiling,
            "{name} on {fixture} took {} ms in the sandbox; its ceiling is {} ms",
            best.as_millis(),
            ceiling.as_millis()
        );
    }
}

/// The memory a large comparison may use per byte of its input, well under
/// what the runtime grants ([`MEMORY_PER_INPUT_BYTE`]). The API compatibility
/// rules hold each revision once, not once for each input that lists its
/// items; they used to take 23 to 35 bytes per byte of these inputs, and so
/// failed on large APIs.
const MEMORY_BOUND_PER_INPUT_BYTE: usize = 16;
const _: () = assert!(MEMORY_BOUND_PER_INPUT_BYTE < MEMORY_PER_INPUT_BYTE);

/// The API compatibility rules' comparison of two large extractions in the
/// sandbox, with the limits the CLI fits to their size but at most
/// [`MEMORY_BOUND_PER_INPUT_BYTE`] of memory.
fn compare_large_api(before: Value, after: Value) -> Value {
    let interpreter = ComparatorModule::load(&std::fs::read(build()).unwrap()).unwrap();
    let rules = ComparatorModule::rules(&interpreter, rules_text("api-compatibility").as_bytes()).unwrap();
    let input = json!({"protocolVersion": 0, "before": before, "after": after,
        "baseline": {"protocolVersion": 0, "changes": [], "steps": []}, "options": {}});
    let bytes = serde_json::to_vec(&input).unwrap().len();
    let bounded = Limits {
        max_memory_bytes: MEMORY_BOUND_PER_INPUT_BYTE * bytes,
        ..Limits::rules().for_input(bytes)
    };
    rules.compare(&input, &bounded).unwrap_or_else(|error| panic!("{error}"))
}

/// A large GraphQL schema's SDL (about 11,800 declarations: 800 object types
/// with their fields and arguments, 300 inputs, 100 enums and a query and a
/// mutation of 400 fields each), before or after seven inputs gain two fields
/// each and 22 mutations an optional argument, their `id` made optional.
fn graphql_schema(changed: bool) -> String {
    let mut sdl = String::from("schema { query: Query, mutation: Mutation }\n\ninterface Node {\n  id: ID!\n}\n\n");
    for thing in 0..800 {
        let (next, related, filter) = ((thing + 1) % 800, (thing * 7) % 800, thing % 300);
        sdl +=
            &format!("\"\"\"Thing {thing}, shown with the things it relates to.\"\"\"\ntype Thing{thing} implements Node {{\n  id: ID!\n");
        sdl += "  \"Its name, as customers see it.\"\n  name: String!\n";
        sdl += &format!("  \"The next thing in the catalog.\"\n  next: Thing{next}\n");
        sdl += &format!(
            "  \"Related things, a page at a time.\"\n  related(first: Int = 20, after: String, filter: Filter{filter}): [Thing{related}!]!\n"
        );
        for attribute in 0..4 {
            sdl += &format!(
                "  \"Attribute {attribute}.\"\n  attribute{attribute}: Kind{}\n",
                (thing + attribute) % 100
            );
        }
        sdl += "  metadata: [String!]! @deprecated(reason: \"Use `attribute0`.\")\n}\n\n";
    }
    for filter in 0..300 {
        sdl += &format!("\"Filters things by attribute {filter}.\"\ninput Filter{filter} {{\n");
        for field in 0..6 {
            sdl += &format!("  \"Field {field}.\"\n  field{field}: String\n");
        }
        if changed && filter < 7 {
            sdl += "  metadata: [String!]\n  privateMetadata: [String!]\n";
        }
        sdl += "}\n\n";
    }
    for kind in 0..100 {
        sdl += &format!("\"Kind {kind}.\"\nenum Kind{kind} {{\n");
        for value in 0..8 {
            sdl += &format!("  VALUE_{value}\n");
        }
        sdl += "}\n\n";
    }
    sdl += "type Query {\n";
    for thing in 0..400 {
        sdl += &format!("  \"Looks up thing {thing}.\"\n  thing{thing}(id: ID!): Thing{thing}\n");
    }
    sdl += "}\n\ntype Mutation {\n";
    for thing in 0..400 {
        let id = if changed && thing < 22 {
            "id: ID, externalReference: String"
        } else {
            "id: ID!"
        };
        sdl += &format!(
            "  \"Updates thing {thing}.\"\n  updateThing{thing}({id}, input: Filter{}!): Thing{thing}\n",
            thing % 300
        );
    }
    sdl + "}\n"
}

/// The `graphql-schema` built-in's extraction of [`graphql_schema`].
fn graphql_api(changed: bool) -> Value {
    use projections_extractor_sdk::testing::{Process, extract};
    let directory = tempfile::tempdir().unwrap();
    std::fs::write(directory.path().join("schema.graphql"), graphql_schema(changed)).unwrap();
    let definition = json!({"id": "graphql", "extractor": "graphql-schema", "inputs": {}});
    let process = Process::new(directory.path())
        .context(directory.path(), definition)
        .with_files(vec!["schema.graphql".into()]);
    extract(&process, projections_extractor_graphql_schema::collect).unwrap()
}

#[test]
fn a_large_graphql_schema_compares_well_within_the_sandboxs_memory() {
    common::with_stack(a_large_graphql_schema_compares_well_within_the_sandboxs_memory_);
}

fn a_large_graphql_schema_compares_well_within_the_sandboxs_memory_() {
    let before = graphql_api(false);
    assert!(before["entities"].as_array().unwrap().len() > 11_000);
    let comparison = compare_large_api(before, graphql_api(true));
    // The 14 input fields are added, with the relationships that contain
    // them, and the 22 mutations modified: each is additive.
    assert_eq!(comparison["changes"].as_array().unwrap().len(), 14 + 14 + 22);
    assert_eq!(
        comparison["metadata"]["compatibility"]["counts"],
        json!({"additive": 14 + 22, "breaking": 0, "compatible": 0, "unknown": 0})
    );
    let mutation = comparison["changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|change| change["after"] == json!(["type:Mutation.updateThing0"]))
        .unwrap();
    assert_eq!(mutation["summary"], "Additive: Optional argument `externalReference` was added.");
}

/// A TypeScript package's public API at the size of a large library's (about
/// 25,500 declarations and 29 MB a side): the `typescript-public-api`
/// fixture's declarations in `packages` packages, each documented, 20 of
/// which change as the fixture does.
fn typescript_api(packages: usize, changed: bool) -> Value {
    let fixtures = root().join("packages/renderers/api/fixtures");
    let revisions = ["typescript-before.json", "typescript-after.json"].map(|name| std::fs::read_to_string(fixtures.join(name)).unwrap());
    let mut api = read(&fixtures.join("typescript-before.json"));
    let (mut entities, mut relationships) = (Vec::new(), Vec::new());
    for package in 0..packages {
        let revision = &revisions[usize::from(changed && package < 20)];
        let copied: Value = serde_json::from_str(&revision.replace("acme", &format!("acme{package}"))).unwrap();
        for mut entity in copied["entities"].as_array().unwrap().clone() {
            let label = entity["label"].as_str().unwrap().to_owned();
            entity["data"]["description"] = json!(format!("{label}: {}", "As its comment documents it. ".repeat(15)));
            entities.push(entity);
        }
        relationships.extend(copied["relationships"].as_array().unwrap().clone());
    }
    api["entities"] = Value::Array(entities);
    api["relationships"] = Value::Array(relationships);
    api
}

#[test]
fn a_large_typescript_api_compares_well_within_the_sandboxs_memory() {
    common::with_stack(a_large_typescript_api_compares_well_within_the_sandboxs_memory_);
}

fn a_large_typescript_api_compares_well_within_the_sandboxs_memory_() {
    // A quick run compares a quarter of it (about 6,400 declarations), which took 25 bytes per byte too.
    let packages = if common::quick() { 335 } else { 1340 };
    let before = typescript_api(packages, false);
    assert!(before["entities"].as_array().unwrap().len() > packages * 19 - 1);
    let comparison = compare_large_api(before, typescript_api(packages, true));
    // Each of the 20 packages changes as the fixture does.
    assert_eq!(comparison["changes"].as_array().unwrap().len(), 20 * 22);
    assert_eq!(
        comparison["metadata"]["compatibility"]["counts"],
        json!({"additive": 20 * 9, "breaking": 20 * 6, "compatible": 20, "unknown": 0})
    );
}

/// Structural rules run in the same module and sandbox, with the same results as natively.
#[test]
fn structural_rules_run_in_the_sandbox() {
    use projections_comparator_rules::structural;
    let module = ComparatorModule::load(&std::fs::read(build()).unwrap()).unwrap();
    let rules = r#"
format: projections.rules
version: 0
rules:
  - id: no-cycles
    description: No cycles.
    enforcement: required
    no-cycles: {select: {via: {kind: depends-on}}}
"#;
    let extraction = json!({"protocolVersion": 0, "schema": "graph/v0",
        "entities": [{"id": "a", "kind": "package", "label": "a"}, {"id": "b", "kind": "package", "label": "b"}],
        "relationships": [{"id": "ab", "kind": "depends-on", "from": "a", "to": "b"}, {"id": "ba", "kind": "depends-on", "from": "b", "to": "a"}]});
    let input = json!({"protocolVersion": 0, "rules": rules, "extraction": extraction, "canonicalInputs": true});
    let sandboxed = module
        .structural(projections_comparator_runtime::RULES_ENFORCE_EXPORT, &input, &Limits::rules())
        .unwrap();
    let native: Value = serde_json::from_slice(&structural::enforce(input.to_string().as_bytes())).unwrap();
    assert_eq!(Value::Object(sandboxed.clone()), native);
    assert_eq!(
        sandboxed["verification"]["results"][0]["violations"][0]["members"],
        json!(["a", "b"])
    );
    let tests = json!({"protocolVersion": 0, "rules": rules, "tests": "format: projections.rule-tests\nversion: 0\ncases: []\n"});
    let report = module
        .structural(projections_comparator_runtime::RULES_TEST_EXPORT, &tests, &Limits::rules())
        .unwrap();
    assert_eq!(report["report"]["ok"], false);
    // Only the structural entry points are reachable this way.
    assert!(module.structural("projections_compare", &input, &Limits::rules()).is_err());
}

/// Extractors evaluate hooks natively, with the interpreter linked in; the module gives the same results, and fails
/// where they fail.
#[test]
fn hooks_give_the_same_results_natively_and_in_the_sandbox() {
    use projections_comparator_rules::hook;
    let module = ComparatorModule::load(&std::fs::read(build()).unwrap()).unwrap();
    let field = json!({"name": "sessionToken", "dbName": "session_token", "optional": true,
        "docs": ["The session's token.", "@retention 30"], "tags": {"retention": "30"}});
    let hooks = [
        "field.name.upperAscii()",
        "has(field.tags.retention) ? int(field.tags.retention) : null",
        "has(field.tags.pii) ? true : null",
        "field.docs.filter(line, line.startsWith('@')).map(line, line.substring(1).split(' ')[0])",
        "{'column': field.dbName, 'nullable': field.optional, 'share': 2.5 / 4.0}",
        "match(field.name, {'id': 'key', 'sessionToken': 'secret'}, 'other')",
        "prose.number(size(field.docs) * 12500)",
        "int(field.name)",
    ];
    for source in hooks {
        let input = json!({"source": source, "variables": {"field": field}});
        let native: Value = serde_json::from_slice(&hook(input.to_string().as_bytes())).unwrap();
        // A hook's own failure is the module's `{"error"}`; a trap, fuel or a malformed result is a failure of the test.
        let sandboxed = match module.structural(projections_comparator_runtime::RULES_HOOK_EXPORT, &input, &Limits::rules()) {
            Ok(output) => Value::Object(output),
            Err(ComparatorError::Comparator(message)) => json!({"error": message}),
            Err(error) => panic!("{source}: the module failed: {error}"),
        };
        assert_eq!(sandboxed, native, "{source}");
    }
}
