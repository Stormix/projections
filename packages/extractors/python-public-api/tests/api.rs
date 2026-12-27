//! python-public-api's behaviour on its fixtures and on small packages, parsed with this machine's Python 3.

use anyhow::Result;
use projections_extractor_python_public_api::{ID, collect, programs, relevance, requires_trust};
use projections_extractor_sdk::Context;
use projections_extractor_sdk::testing::{self, golden};
use projections_extractor_sdk::{Failed, Summaries, normalize_extraction, repository_files, spawn_bounded};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::path::PathBuf;

/// The project's manifest.
const PYPROJECT: &str = "pyproject.toml";

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures").canonicalize().unwrap()
}

/// What the runner gives the extractor for `inputs` examining `root`: its files, this machine's `PATH` and tools that
/// run, so the helper runs with this machine's Python 3, as an extraction runs it.
fn context(root: &Path, inputs: Value) -> Context {
    let definition = json!({"id": "api", "extractor": ID, "inputs": inputs});
    let path = std::env::var("PATH").unwrap_or_default();
    testing::context(root, definition)
        .with_files(repository_files(root).unwrap())
        .with_environment(BTreeMap::from([("PATH".to_owned(), path)]))
        .with_tools(|call| spawn_bounded(call.argv, call.cwd, call.stdin, call.environment, call.max_stdout))
}

fn extract(root: &Path, inputs: Value) -> Result<Value> {
    testing::extract(&context(root, inputs), collect)
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entity| entity["id"] == id)
        .unwrap_or_else(|| panic!("no entity {id}"))
}

fn ids(extraction: &Value) -> Vec<&str> {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entity| entity["id"].as_str().unwrap())
        .collect()
}

/// The api renderer's Python scenario is these two revisions of the src-layout package, as the runner normalizes them.
#[test]
fn the_api_renderer_scenario_is_this_extractors_output() {
    let renderer = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../renderers/api/fixtures");
    for (revision, name) in [("v1", "python-before.json"), ("v2", "python-after.json")] {
        let extraction = normalize_extraction(&extract(&fixtures().join("ledgerkit").join(revision), json!({})).unwrap()).unwrap();
        golden(&renderer.join(name), &extraction);
    }
}

#[test]
fn a_flat_layout_package_matches_its_golden_extraction() {
    let extraction = normalize_extraction(&extract(&fixtures().join("tinyconf"), json!({})).unwrap()).unwrap();
    golden(&fixtures().join("tinyconf.expected.json"), &extraction);
}

#[test]
fn a_src_layout_package_publishes_its_reexports_and_its_public_modules() {
    let extraction = extract(&fixtures().join("ledgerkit/v2"), json!({})).unwrap();
    assert_eq!(extraction["presence"], "present");
    assert_eq!(
        extraction["metadata"]["packages"],
        json!([{"name": "ledgerkit", "path": "src/ledgerkit", "foundBy": "project.name"}])
    );
    let ids = ids(&extraction);
    // The package re-exports what it imports from its own submodules (`from ._core import open_ledger`) and its star
    // import's names, each written once at its shortest public path.
    for id in [
        "python:ledgerkit.Ledger",
        "python:ledgerkit.open_ledger",
        "python:ledgerkit.LedgerError",
        "python:ledgerkit.Amount",
    ] {
        assert!(ids.contains(&id), "{id} in {ids:?}");
    }
    assert_eq!(
        entity(&extraction, "python:ledgerkit.Entry")["data"]["contract"]["native"]["paths"],
        json!(["ledgerkit.Entry", "ledgerkit.entries.Entry"])
    );
    // `__all__` decides a module's names: `unlisted` is left out, and `EntryId` stays at the module that lists it.
    assert!(!ids.iter().any(|id| id.ends_with(".unlisted")));
    assert!(ids.contains(&"python:ledgerkit.entries.EntryId"));
    // Private modules, private names, `__future__` imports, module aliases and test packages aren't API.
    for absent in ["_core", "_checksum", "_rebalance", "tests", "__version__"] {
        assert!(!ids.iter().any(|id| id.contains(absent)), "{absent} in {ids:?}");
    }
    for absent in [
        "python:ledgerkit.annotations",
        "python:ledgerkit.t",
        "python:ledgerkit.formats.csv.t",
    ] {
        assert!(!ids.contains(&absent), "{absent} in {ids:?}");
    }
    // Evidence names the defining file, relative to the project.
    assert_eq!(
        entity(&extraction, "python:ledgerkit.Ledger")["evidence"][0],
        json!({"kind": "source", "source": "src/ledgerkit/_core.py", "location": {"line": 21}})
    );
}

#[test]
fn signatures_write_every_kind_of_parameter() {
    let extraction = extract(&fixtures().join("ledgerkit/v2"), json!({})).unwrap();
    let init = &entity(&extraction, "python:ledgerkit.Ledger.__init__")["data"];
    assert_eq!(
        init["signature"],
        "def __init__(self, name: str, /, *, strict: bool = False) -> None"
    );
    assert_eq!(init["contract"]["declaration"], "constructor");
    assert_eq!(
        init["contract"]["native"]["parameterKinds"],
        json!([["positional-only", "keyword-only"]])
    );
    let open = &entity(&extraction, "python:ledgerkit.open_ledger")["data"];
    assert_eq!(
        open["signature"],
        "def open_ledger(path: str, mode: t.Literal['r', 'w'] = 'r', *readers: str, **options: t.Any) -> Ledger"
    );
    let parameters = &open["contract"]["signatures"][0]["parameters"];
    assert_eq!(parameters[1]["default"], "'r'");
    assert_eq!(
        (&parameters[2]["variadic"], &parameters[3]["name"]),
        (&json!(true), &json!("options"))
    );
    // Overloads are what callers see; the implementation behind them isn't.
    let post = &entity(&extraction, "python:ledgerkit.Ledger.post")["data"];
    assert_eq!(
        post["signature"],
        "def post(self, entry: Entry) -> None\ndef post(self, amount: Amount, memo: str = ...) -> None"
    );
    assert_eq!(post["contract"]["signatures"].as_array().unwrap().len(), 2);
    let sync = &entity(&extraction, "python:ledgerkit.Ledger.sync")["data"];
    assert_eq!(sync["signature"], "async def sync(self, *, timeout: float | None = None) -> int");
    assert_eq!(sync["contract"]["term"], "async method");
    let from_rows = &entity(&extraction, "python:ledgerkit.Ledger.from_rows")["data"]["contract"];
    assert_eq!(
        (&from_rows["static"], &from_rows["native"]["binding"]),
        (&json!(true), &json!("classmethod"))
    );
}

#[test]
fn classes_show_properties_dataclass_fields_enum_members_and_inherited_members() {
    let extraction = extract(&fixtures().join("ledgerkit/v2"), json!({})).unwrap();
    let balance = &entity(&extraction, "python:ledgerkit.Ledger.balance")["data"];
    assert_eq!(balance["signature"], "balance: Amount");
    assert_eq!(balance["contract"]["readonly"], true);
    assert_eq!(balance["attributes"], json!([{"name": "access", "value": "read-only"}]));
    let label = &entity(&extraction, "python:ledgerkit.Ledger.label")["data"];
    assert_eq!(label["contract"]["access"], json!({"read": "public", "write": "public"}));
    // A dataclass's generated `__init__`, with the fields after `KW_ONLY` keyword-only and `init=False` left out.
    let init = &entity(&extraction, "python:ledgerkit.Entry.__init__")["data"];
    assert_eq!(
        init["signature"],
        "def __init__(self, account: str, amount: Amount, kind: Kind = Kind.DEBIT, *, tags: list[str] = <factory>, memo: str | None = None) -> None"
    );
    assert_eq!(
        entity(&extraction, "python:ledgerkit.Entry.account")["data"]["contract"]["readonly"],
        true
    );
    assert_eq!(entity(&extraction, "python:ledgerkit.Kind")["kind"], "enum");
    assert_eq!(
        entity(&extraction, "python:ledgerkit.Kind.CREDIT")["data"]["signature"],
        "CREDIT = 'credit'"
    );
    // A private base's members are shown on the public class, which is the only place users see them.
    let close = &entity(&extraction, "python:ledgerkit.Ledger.close")["data"]["contract"];
    assert_eq!(close["native"]["inheritedFrom"], "ledgerkit._core._Closable");
    // `self.<name>` assignments in `__init__` are the instance's attributes; `ClassVar`s belong to the class.
    assert_eq!(
        entity(&extraction, "python:ledgerkit.Ledger.strict")["data"]["contract"]["term"],
        "instance attribute"
    );
    // Assigned a parameter as it is, an attribute has the parameter's type, as type checkers infer it.
    assert_eq!(
        entity(&extraction, "python:ledgerkit.Ledger.strict")["data"]["signature"],
        "strict: bool"
    );
    assert_eq!(
        entity(&extraction, "python:ledgerkit.Ledger.currency")["data"]["contract"]["static"],
        true
    );
    // A typed dictionary's keys are optional under `total=False` unless `Required`.
    assert_eq!(
        entity(&extraction, "python:ledgerkit.formats.JSONOptions.indent")["data"]["contract"]["optional"],
        true
    );
    assert!(
        entity(&extraction, "python:ledgerkit.formats.JSONOptions.encoding")["data"]["contract"]
            .get("optional")
            .is_none()
    );
}

#[test]
fn named_packages_replace_discovery_and_a_revision_without_them_is_absent() {
    let extraction = extract(&fixtures().join("ledgerkit/v2"), json!({"packages": ["ledgerkit.formats"]})).unwrap();
    let ids = ids(&extraction);
    assert!(ids.contains(&"python:ledgerkit.formats.to_csv"), "{ids:?}");
    assert!(!ids.contains(&"python:ledgerkit.Ledger"), "{ids:?}");
    let extraction = extract(&fixtures().join("ledgerkit/v2"), json!({"packages": ["missing"]})).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["src/missing"]));
    for invalid in [json!(["my-tool"]), json!([""]), json!("acme")] {
        assert!(
            extract(&fixtures().join("ledgerkit/v2"), json!({"packages": invalid})).is_err(),
            "{invalid}"
        );
    }
}

#[test]
fn a_revision_without_the_manifest_is_absent_and_runs_nothing() {
    let root = scratch();
    let extraction = testing::extract(
        &testing::context(&root, json!({"id": "api", "extractor": ID, "inputs": {"root": "lib"}})),
        collect,
    )
    .unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["lib/pyproject.toml"]));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn an_empty_list_of_packages_finds_them_from_the_manifest_so_a_revision_without_it_runs_nothing() {
    let root = scratch();
    let definition = json!({"id": "api", "extractor": ID, "inputs": {"root": "lib", "packages": []}});
    let extraction = testing::extract(&testing::context(&root, definition), collect).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["lib/pyproject.toml"]));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_revision_before_the_manifest_a_glob_scope_declares_is_absent() {
    let root = scratch();
    fs::write(root.join("README.md"), "# Before the package\n").unwrap();
    // The runner expands the declared globs against the revision: nothing matches them here.
    let request = json!({
        "protocolVersion": 0,
        "projection": {"id": "api", "definition": {"id": "api", "extractor": ID, "inputs": {}}},
        "repository": {
            "mode": "materialized",
            "root": root,
            "project": "",
            "scope": [".projections-scope-matches-nothing"],
            "declaredScope": ["**/pyproject.toml", "**/*.py"],
            "revision": {"kind": "commit", "ref": "HEAD", "commit": "0".repeat(40), "dirty": false},
        },
        "capabilities": {"trusted": false, "network": false},
    });
    let cx = Context::new(ID, request).unwrap().with_tools(|call| panic!("{} ran", call.argv[0]));
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(extraction["presence"], "absent");
    assert_eq!(extraction["missingInputs"], json!(["pyproject.toml"]));
    assert_eq!(extraction["entities"], json!([]));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn named_packages_with_the_manifest_outside_the_scope_fail_rather_than_read_as_absent() {
    let root = scratch();
    fs::write(root.join(PYPROJECT), "[project]\nname = \"acme\"\n").unwrap();
    fs::create_dir_all(root.join("lib/acme")).unwrap();
    fs::write(root.join("lib/acme/__init__.py"), "X = 1\n").unwrap();
    // The scope holds the package but not the manifest, so the revision's manifest can't be told missing.
    let request = json!({
        "protocolVersion": 0,
        "projection": {"id": "api", "definition": {"id": "api", "extractor": ID, "inputs": {"packages": ["acme"]}}},
        "repository": {
            "mode": "materialized",
            "root": root,
            "project": "",
            "scope": ["lib"],
            "revision": {"kind": "commit", "ref": "HEAD", "commit": "0".repeat(40), "dirty": false},
        },
        "capabilities": {"trusted": false, "network": false},
    });
    let cx = Context::new(ID, request).unwrap();
    let error = testing::extract(&cx, collect).unwrap_err();
    assert!(format!("{error:#}").contains("outside its declared scope"), "{error:#}");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn an_application_without_a_package_fails_and_names_the_input_that_fixes_it() {
    let root = scratch();
    fs::write(root.join(PYPROJECT), "[project]\nname = \"site\"\n").unwrap();
    fs::write(root.join("manage.py"), "print('hi')\n").unwrap();
    let error = extract(&root, json!({})).unwrap_err();
    assert!(format!("{error:#}").contains("inputs.packages"), "{error:#}");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_module_python_cannot_parse_fails_naming_its_line() {
    let root = scratch();
    fs::write(root.join(PYPROJECT), "[project]\nname = \"broken\"\n").unwrap();
    fs::write(root.join("broken.py"), "def ok():\n    pass\n\ndef broken(:\n").unwrap();
    let error = extract(&root, json!({})).unwrap_err();
    assert!(format!("{error:#}").contains("broken.py:4"), "{error:#}");
    // Its summary is the built-in's own words; Python's message is the first error, at the line.
    let failed = Failed::summarized(&error, Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "A module doesn't parse as Python: fix its syntax, or set inputs.python to the Python the project targets"
    );
    let first = failed.first.unwrap();
    assert_eq!((first.path.as_deref(), first.line), (Some("broken.py"), Some(4)));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_module_newer_than_the_interpreter_fails_naming_the_required_python_and_the_input() {
    let root = scratch();
    fs::write(root.join(PYPROJECT), "[project]\nname = \"future\"\nrequires-python = \">=3.99\"\n").unwrap();
    fs::write(root.join("future.py"), "def broken(:\n").unwrap();
    let error = format!("{:#}", extract(&root, json!({})).unwrap_err());
    assert!(error.contains("pyproject.toml requires Python >=3.99, but "), "{error}");
    assert!(error.contains("install Python 3.99 or newer and set inputs.python"), "{error}");
    // Where it fails is still told.
    assert!(error.contains("future.py:1"), "{error}");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_computed_all_is_reported_and_the_naming_rule_applies() {
    let root = scratch();
    fs::write(root.join(PYPROJECT), "[project]\nname = \"dyn\"\n").unwrap();
    fs::write(
        root.join("dyn.py"),
        "def a():\n    pass\n\ndef _b():\n    pass\n\n__all__ = [name for name in ('a',) if 'not-a-token']\n",
    )
    .unwrap();
    let cx = context(&root, json!({}));
    let extraction = testing::extract(&cx, collect).unwrap();
    assert_eq!(ids(&extraction), ["python:dyn", "python:dyn.a"]);
    // Warnings reach shared summaries, so the module's own source never does: the words are the extractor's, and the
    // path and line say where.
    let warnings = cx.warnings();
    assert_eq!(warnings.len(), 1, "{warnings:?}");
    assert_eq!(
        warnings[0].message,
        "`__all__` is computed, so it can't be read without running the module; its public names follow the naming rule instead"
    );
    assert_eq!((warnings[0].path.as_deref(), warnings[0].line), (Some("dyn.py"), Some(7)));
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn a_change_to_all_the_extractor_doesnt_read_makes_it_unknown() {
    let declared = "def a():\n    pass\n\ndef b():\n    pass\n\ndef _c():\n    pass\n\n__all__ = ['a', 'b', '_c']\n";
    let read = |change: &str| {
        let root = scratch();
        fs::write(root.join(PYPROJECT), "[project]\nname = \"mut\"\n").unwrap();
        fs::write(root.join("mut.py"), format!("{declared}{change}\n")).unwrap();
        let cx = context(&root, json!({}));
        let extraction = testing::extract(&cx, collect).unwrap();
        fs::remove_dir_all(&root).unwrap();
        let names = ids(&extraction).into_iter().map(str::to_owned).collect::<Vec<_>>();
        (names, cx.warnings())
    };
    let changes = [
        ("__all__.remove('b')", 11),
        ("__all__.pop()", 11),
        ("__all__.clear()", 11),
        ("__all__.insert(0, 'b')", 11),
        ("__all__.sort()", 11),
        ("_removed = __all__.pop()", 11),
        ("_popped = [__all__.pop() for _ in range(1)]", 11),
        ("_assigned = [None for __all__[:] in [['a', 'b']]]", 11),
        ("del __all__[1]", 11),
        ("del __all__[1:]", 11),
        ("del __all__", 11),
        ("__all__ *= 2", 11),
        ("__all__[0] = 'b'", 11),
        ("if True:\n    __all__.remove('b')", 12),
        // In a compound statement's own expressions, which run in the module's scope.
        ("if __all__.pop():\n    pass", 11),
        ("while __all__.pop():\n    break", 11),
        ("def _f(x=__all__.pop()):\n    pass", 11),
        ("def _f(*, x=__all__.pop()):\n    pass", 11),
        ("@__all__.remove('b') or (lambda f: f)\ndef _f():\n    pass", 11),
        ("class _K(__all__.pop() and object):\n    pass", 11),
        ("for _ in __all__.pop():\n    pass", 11),
        ("for __all__[0] in ['b']:\n    pass", 11),
        ("with open(__file__) as __all__:\n    pass", 11),
        ("assert __all__.pop()", 11),
        // In a loop's or a `with` block's body.
        ("for _ in range(1):\n    __all__.remove('b')", 12),
        ("for _ in range(1):\n    pass\nelse:\n    __all__.remove('b')", 14),
        ("while True:\n    __all__.remove('b')\n    break", 12),
        ("with open(__file__):\n    __all__.remove('b')", 12),
    ];
    for (change, line) in changes {
        let (names, warnings) = read(change);
        // `_c` is only public while `__all__` is read; the naming rule leaves it out.
        assert_eq!(names, ["python:mut", "python:mut.a", "python:mut.b"], "{change}");
        assert_eq!(warnings.len(), 1, "{change}: {warnings:?}");
        assert_eq!(
            warnings[0].message,
            "`__all__` is computed, so it can't be read without running the module; its public names follow the naming rule instead",
            "{change}"
        );
        assert_eq!(
            (warnings[0].path.as_deref(), warnings[0].line),
            (Some("mut.py"), Some(line)),
            "{change}"
        );
    }
    // Reading `__all__`, or code that doesn't run now or binds its own `__all__`, leaves it read.
    let unchanged = [
        "_first = __all__.index('a')",
        "_later = lambda: __all__.clear()",
        "_lazy = (__all__.pop() for _ in range(1))",
        "_own = [__all__ for __all__ in (1, 2)]",
        "_value: __all__.pop() = 0",
        "def _g(x: __all__.pop() = 0) -> __all__.pop():\n    __all__.clear()",
    ];
    for change in unchanged {
        let (names, warnings) = read(change);
        assert_eq!(names, ["python:mut", "python:mut._c", "python:mut.a", "python:mut.b"], "{change}");
        assert!(warnings.is_empty(), "{change}: {warnings:?}");
    }
}

#[test]
fn an_interpreter_inside_the_repository_is_refused() {
    assert!(!requires_trust(&json!({"python": ".venv/bin/python"})));
    let root = scratch();
    fs::write(root.join(PYPROJECT), "[project]\nname = \"acme\"\n").unwrap();
    fs::write(root.join("acme.py"), "X = 1\n").unwrap();
    for inside in [".venv/bin/python", "./python3", "tools\\python.exe"] {
        let error = extract(&root, json!({"python": inside})).unwrap_err();
        assert!(format!("{error:#}").contains("inside the repository"), "{inside}: {error:#}");
    }
    // A name on PATH that isn't there fails as a missing tool, after nothing ran.
    let error = extract(&root, json!({"python": "python-that-is-not-installed"})).unwrap_err();
    assert!(format!("{error:#}").contains("python-that-is-not-installed"), "{error:#}");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn an_interpreter_on_path_inside_the_repository_never_runs() {
    let root = scratch();
    fs::write(root.join(PYPROJECT), "[project]\nname = \"acme\"\n").unwrap();
    fs::write(root.join("acme.py"), "X = 1\n").unwrap();
    fs::create_dir_all(root.join("bin")).unwrap();
    for name in ["python3", "python", "py", "python3.exe", "python.exe", "py.exe"] {
        fs::write(root.join("bin").join(name), "").unwrap();
        // Interpreters that could run, which only their place passes over.
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(root.join("bin").join(name), fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    let definition = json!({"id": "api", "extractor": ID, "inputs": {}});
    let path = std::env::join_paths([root.join("bin")]).unwrap().into_string().unwrap();
    let cx = testing::context(&root, definition)
        .with_files(repository_files(&root).unwrap())
        .with_environment(BTreeMap::from([("PATH".to_owned(), path)]))
        .with_tools(|call| panic!("{} ran", call.argv[0]));
    let error = testing::extract(&cx, collect).unwrap_err();
    assert!(format!("{error:#}").contains("only inside the repository"), "{error:#}");
    fs::remove_dir_all(&root).unwrap();
}

#[test]
fn the_default_launchers_are_alternatives_for_doctor() {
    let defaults = programs(&json!({}));
    assert_eq!(
        (defaults[0].program.as_str(), defaults[0].alternatives.clone()),
        ("python3", vec!["python".to_owned(), "py".to_owned()])
    );
    assert!(programs(&json!({"python": "python3.12"}))[0].alternatives.is_empty());
}

/// Writes `files` (path, source) into a scratch project and extracts it.
fn extract_package(files: &[(&str, &str)]) -> Value {
    let root = scratch();
    for (path, source) in files {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, source).unwrap();
    }
    let extraction = extract(&root, json!({})).unwrap();
    fs::remove_dir_all(&root).unwrap();
    extraction
}

fn signature<'a>(extraction: &'a Value, id: &str) -> &'a str {
    entity(extraction, id)["data"]["signature"].as_str().unwrap()
}

#[test]
fn names_follow_pythons_binding_rules() {
    let extraction = extract_package(&[
        ("pyproject.toml", "[project]\nname = \"edge\"\n"),
        (
            "edge/__init__.py",
            "import json\nfrom . import core as api\nfrom ._v1 import f as f\nfrom ._v2 import *\n\
             __all__ = ['json', 'api', 'f', 'core']\n",
        ),
        ("edge/core.py", "def run() -> None: ...\n"),
        ("edge/_v1.py", "def f(a: int) -> int: ...\n"),
        ("edge/_v2.py", "__all__ = ['f']\n\ndef f(a: int, b: int = 0) -> int: ...\n"),
    ]);
    // An unaliased import, which `__all__` names, is a re-export.
    assert_eq!(signature(&extraction, "python:edge.json"), "import json");
    // Another name for a public module is a re-export of it; the module's own name is the module.
    assert_eq!(signature(&extraction, "python:edge.api"), "import edge.core as api");
    assert_eq!(entity(&extraction, "python:edge.core")["kind"], "module");
    // A star import after a binding rebinds the name, as Python's last binding wins.
    assert_eq!(signature(&extraction, "python:edge.f"), "def f(a: int, b: int = 0) -> int");
}

#[test]
fn declarations_follow_pythons_semantics() {
    let extraction = extract_package(&[
        ("pyproject.toml", "[project]\nname = \"edge\"\n"),
        (
            "edge/__init__.py",
            "import sys\nimport typing as t\nfrom dataclasses import dataclass, field\nfrom enum import Enum\n\n\
             SETTINGS = {'timeout': 1}\nVERSION = sys.version_info[:2]\nTIMEOUT = SETTINGS['timeout']\n\
             Pair = t.Tuple[int, int]\nNames = list[str]\n\n\
             class Factory:\n    @classmethod\n    def create(klass, value: str) -> 'Factory': ...\n\n\
             class BaseOptions(t.TypedDict):\n    name: str\n\n\
             class Options(BaseOptions, total=False):\n    verbose: bool\n\n\
             @dataclass\nclass Point:\n    x: int\n    y: int = 0\n\n\
             @dataclass\nclass Fixed(Point):\n    x: int = field(default=0, init=False)\n\n\
             class Status(Enum):\n    OK: int = 1\n    FAILED = 2\n\n\
             class _Base:\n    def go(self) -> str: ...\n\n\
             class _Left(_Base):\n    pass\n\n\
             class _Right(_Base):\n    def go(self, fast: bool = False) -> str: ...\n\n\
             class Public(_Left, _Right):\n    pass\n\n\
             def caf\u{e9}(cr\u{e8}me: str = '\u{e9}t\u{e9}') -> str: ...\n",
        ),
    ]);
    // A classmethod's first parameter is bound, whatever it is called.
    let create = &entity(&extraction, "python:edge.Factory.create")["data"]["contract"]["signatures"][0]["parameters"];
    assert_eq!(create.as_array().unwrap().len(), 1, "{create}");
    // Subscriptions of values are values; of generic types, implicit type aliases.
    for value in ["VERSION", "TIMEOUT"] {
        assert_eq!(entity(&extraction, &format!("python:edge.{value}"))["kind"], "constant", "{value}");
    }
    for alias in ["Pair", "Names"] {
        assert_eq!(entity(&extraction, &format!("python:edge.{alias}"))["kind"], "type", "{alias}");
    }
    // A typed dictionary's subclass is one, so total=False makes its own keys optional.
    assert_eq!(entity(&extraction, "python:edge.Options")["data"]["contract"]["term"], "TypedDict");
    assert_eq!(
        entity(&extraction, "python:edge.Options.verbose")["data"]["contract"]["optional"],
        true
    );
    // A field a dataclass declares again with init=False leaves its generated __init__.
    assert_eq!(
        signature(&extraction, "python:edge.Fixed.__init__"),
        "def __init__(self, y: int = 0) -> None"
    );
    // Annotated assignments in an enumeration are members too.
    assert_eq!(entity(&extraction, "python:edge.Status.OK")["kind"], "member");
    // Inherited members follow the method resolution order: _Right's override, not _Base's method.
    assert_eq!(
        signature(&extraction, "python:edge.Public.go"),
        "def go(self, fast: bool = False) -> str"
    );
    assert_eq!(
        entity(&extraction, "python:edge.Public.go")["data"]["contract"]["native"]["inheritedFrom"],
        "edge._Right"
    );
    // Non-ASCII source arrives intact, whatever the platform's code page.
    assert_eq!(
        signature(&extraction, "python:edge.caf\u{e9}"),
        "def caf\u{e9}(cr\u{e8}me: str = '\u{e9}t\u{e9}') -> str"
    );
}

/// A long value is extracted whole, so a change past its first 80 characters (a method name added to a class's
/// frozenset, a key to a constant's dictionary) still changes the declaration.
#[test]
fn long_values_are_extracted_whole() {
    let source = |method: &str, key: &str| {
        format!(
            "from enum import Enum\n\n\
             DEFAULTS = {{'timeout': 30, 'retries': 3, 'backoff': 1.5, 'user_agent': 'edge/1.0', 'verify': True{key}}}\n\n\
             class View:\n    http_method_funcs = frozenset(['get', 'post', 'head', 'options', 'delete', 'put', 'trace', 'patch'{method}])\n\n\
             class Level(Enum):\n    LOUD = ('a very long enumeration member value that runs well past the old eighty character cut', {key:?})\n"
        )
    };
    let extract_revision = |method: &str, key: &str| {
        extract_package(&[
            ("pyproject.toml", "[project]\nname = \"edge\"\n"),
            ("edge/__init__.py", &source(method, key)),
        ])
    };
    let before = extract_revision("", "");
    let after = extract_revision(", 'query'", ", 'proxy': None");
    let methods = "http_method_funcs = frozenset(['get', 'post', 'head', 'options', 'delete', 'put', 'trace', 'patch'";
    assert_eq!(signature(&before, "python:edge.View.http_method_funcs"), format!("{methods}])"));
    assert_eq!(
        signature(&after, "python:edge.View.http_method_funcs"),
        format!("{methods}, 'query'])")
    );
    let defaults = "{'timeout': 30, 'retries': 3, 'backoff': 1.5, 'user_agent': 'edge/1.0', 'verify': True";
    for (extraction, value) in [(&before, format!("{defaults}}}")), (&after, format!("{defaults}, 'proxy': None}}"))] {
        assert_eq!(signature(extraction, "python:edge.DEFAULTS"), format!("DEFAULTS = {value}"));
        assert_eq!(entity(extraction, "python:edge.DEFAULTS")["data"]["contract"]["value"], value);
    }
    for extraction in [&before, &after] {
        let member = &entity(extraction, "python:edge.Level.LOUD")["data"];
        let value = member["contract"]["value"].as_str().unwrap();
        assert!(value.len() > 80, "{value}");
        assert_eq!(member["signature"], format!("LOUD = {value}"));
    }
    assert_ne!(
        entity(&before, "python:edge.Level.LOUD")["data"],
        entity(&after, "python:edge.Level.LOUD")["data"]
    );
}

/// A module's `__version__`, exported as httpx does from a `__version__` module, records its value as a constant does,
/// where a release that only moves it reads as version churn; a lower-case variable's value stays in its signature.
#[test]
fn a_modules_metadata_records_its_value_as_a_constant_does() {
    let extraction = extract_package(&[
        ("pyproject.toml", "[project]\nname = \"edge\"\n"),
        (
            "edge/__init__.py",
            "from .__version__ import __title__, __version__\n\n\
             __all__ = ['__title__', '__version__', 'VERSION', 'version']\n\n\
             VERSION = '1.0.0'\nversion = '1.0.0'\n",
        ),
        ("edge/__version__.py", "__title__ = 'edge'\n__version__ = '1.0.0'\n"),
    ]);
    // Its id says `:`, as the `edge.__version__` module has the dotted one.
    let version = &entity(&extraction, "python:edge:__version__")["data"];
    assert_eq!(version["signature"], "__version__ = '1.0.0'");
    assert_eq!(version["contract"]["value"], "'1.0.0'");
    assert_eq!(version["contract"]["declaration"], "variable");
    assert_eq!(entity(&extraction, "python:edge.__title__")["data"]["contract"]["value"], "'edge'");
    assert_eq!(entity(&extraction, "python:edge.VERSION")["data"]["contract"]["value"], "'1.0.0'");
    let variable = &entity(&extraction, "python:edge.version")["data"];
    assert_eq!(variable["signature"], "version = '1.0.0'");
    assert!(variable["contract"].get("value").is_none(), "{variable}");
}

#[test]
fn relevance_hints_follow_the_project_root() {
    assert_eq!(relevance(&json!({})), ["pyproject.toml", "**/*.py", "**/*.pyi"]);
    assert_eq!(
        relevance(&json!({"root": "sdk/python"})),
        ["sdk/python/pyproject.toml", "sdk/python/**/*.py", "sdk/python/**/*.pyi"]
    );
}

#[test]
fn inherited_property_setters_produce_read_and_write_properties() {
    let extraction = extract_package(&[
        ("pyproject.toml", "[project]\nname = \"props\"\n"),
        (
            "props/base.py",
            concat!(
                "class Base:\n",
                "    @property\n",
                "    def label(self) -> str:\n",
                "        return 'a'\n\n",
                "class ReadWriteBase:\n",
                "    @property\n",
                "    def item(self) -> int:\n",
                "        return 1\n",
                "    @item.setter\n",
                "    def item(self, value: int) -> None:\n",
                "        pass\n",
            ),
        ),
        (
            "props/__init__.py",
            concat!(
                "from external_pkg import ExternalBase\n",
                "from . import base\n",
                "from .base import Base, ReadWriteBase\n\n",
                "class A:\n",
                "    @property\n",
                "    def value(self) -> int:\n",
                "        return 1\n\n",
                "    def regular(self, x: int) -> int:\n",
                "        return x\n\n",
                "class B(A):\n",
                "    @A.value.setter\n",
                "    def value(self, x: int) -> None:\n",
                "        pass\n\n",
                "    @property\n",
                "    def own(self) -> bool:\n",
                "        return True\n",
                "    @own.setter\n",
                "    def own(self, flag: bool) -> None:\n",
                "        pass\n\n",
                "    def compute(self, n: int) -> int:\n",
                "        return n\n\n",
                "class C(Base):\n",
                "    @base.Base.label.setter\n",
                "    def label(self, text: str) -> None:\n",
                "        pass\n\n",
                "class D(A):\n",
                "    @A.value.deleter\n",
                "    def value(self) -> None:\n",
                "        pass\n\n",
                "class E(ReadWriteBase):\n",
                "    @ReadWriteBase.item.getter\n",
                "    def item(self) -> int | None:\n",
                "        return None\n\n",
                "class _Hidden:\n",
                "    @property\n",
                "    def token(self) -> str:\n",
                "        return 't'\n\n",
                "class Public(_Hidden):\n",
                "    @_Hidden.token.setter\n",
                "    def token(self, value: str) -> None:\n",
                "        pass\n\n",
                "class Unresolved(ExternalBase):\n",
                "    @ExternalBase.flag.setter\n",
                "    def flag(self, value: bool) -> None:\n",
                "        pass\n",
            ),
        ),
    ]);
    // Base property remains read-only.
    let a_val = entity(&extraction, "python:props.A.value");
    assert_eq!(a_val["kind"], "property");
    assert_eq!(a_val["data"]["signature"], "value: int");
    assert_eq!(a_val["data"]["contract"]["readonly"], true);
    assert_eq!(a_val["data"]["attributes"], json!([{"name": "access", "value": "read-only"}]));

    // Subclass `@A.value.setter` produces a read and write property inheriting the getter's return type.
    let b_val = entity(&extraction, "python:props.B.value");
    assert_eq!(b_val["kind"], "property");
    assert_eq!(b_val["data"]["signature"], "value: int");
    assert_eq!(b_val["data"]["contract"]["declaration"], "property");
    assert_eq!(b_val["data"]["contract"]["access"], json!({"read": "public", "write": "public"}));
    assert!(b_val["data"]["contract"].get("readonly").is_none());
    assert_eq!(b_val["data"]["attributes"], json!([{"name": "access", "value": "read and write"}]));

    // Module-qualified cross-module `@base.Base.label.setter` resolves as well.
    let c_label = entity(&extraction, "python:props.C.label");
    assert_eq!(c_label["kind"], "property");
    assert_eq!(c_label["data"]["signature"], "label: str");
    assert_eq!(c_label["data"]["contract"]["access"], json!({"read": "public", "write": "public"}));

    // Deleter on an inherited read-only property keeps property kind, type, and read-only access.
    let d_val = entity(&extraction, "python:props.D.value");
    assert_eq!(d_val["kind"], "property");
    assert_eq!(d_val["data"]["signature"], "value: int");
    assert_eq!(d_val["data"]["contract"]["readonly"], true);
    assert_eq!(d_val["data"]["attributes"], json!([{"name": "access", "value": "read-only"}]));

    // Getter override on an inherited read-write property preserves writability and uses the new return type.
    let e_item = entity(&extraction, "python:props.E.item");
    assert_eq!(e_item["kind"], "property");
    assert_eq!(e_item["data"]["signature"], "item: int | None");
    assert_eq!(e_item["data"]["contract"]["access"], json!({"read": "public", "write": "public"}));

    // Private-base inherited property with subclass setter is emitted once as read and write.
    let pub_token = entity(&extraction, "python:props.Public.token");
    assert_eq!(pub_token["kind"], "property");
    assert_eq!(pub_token["data"]["signature"], "token: str");
    assert_eq!(
        pub_token["data"]["contract"]["access"],
        json!({"read": "public", "write": "public"})
    );

    // Controls: ordinary property, ordinary method, and unresolved external decorator.
    assert_eq!(entity(&extraction, "python:props.B.own")["kind"], "property");
    assert_eq!(entity(&extraction, "python:props.B.own")["data"]["signature"], "own: bool");
    assert_eq!(entity(&extraction, "python:props.B.compute")["kind"], "method");
    assert_eq!(entity(&extraction, "python:props.Unresolved.flag")["kind"], "method");
}

#[test]
fn inherited_property_intermediate_getter_overrides_preserve_override_type() {
    let extraction = extract_package(&[
        ("pyproject.toml", "[project]\nname = \"props\"\n"),
        (
            "props/__init__.py",
            concat!(
                "class A:\n",
                "    @property\n",
                "    def value(self) -> int:\n",
                "        return 1\n\n",
                "class B(A):\n",
                "    @A.value.getter\n",
                "    def value(self) -> str:\n",
                "        return 's'\n\n",
                "class C(B):\n",
                "    @B.value.setter\n",
                "    def value(self, x: str) -> None:\n",
                "        pass\n\n",
                "class D(A):\n",
                "    @property\n",
                "    def value(self) -> float:\n",
                "        return 1.0\n\n",
                "class E(D):\n",
                "    @D.value.setter\n",
                "    def value(self, x: float) -> None:\n",
                "        pass\n",
            ),
        ),
    ]);
    let b_val = entity(&extraction, "python:props.B.value");
    assert_eq!(b_val["kind"], "property");
    assert_eq!(b_val["data"]["signature"], "value: str");
    assert_eq!(b_val["data"]["contract"]["readonly"], true);

    let c_val = entity(&extraction, "python:props.C.value");
    assert_eq!(c_val["kind"], "property");
    assert_eq!(c_val["data"]["signature"], "value: str");
    assert_eq!(c_val["data"]["contract"]["type"]["text"], "str");
    assert_eq!(c_val["data"]["contract"]["access"], json!({"read": "public", "write": "public"}));
    assert!(c_val["data"]["contract"].get("readonly").is_none());

    // Control: intermediate `@property` override also flows through `@D.value.setter`.
    let e_val = entity(&extraction, "python:props.E.value");
    assert_eq!(e_val["kind"], "property");
    assert_eq!(e_val["data"]["signature"], "value: float");
    assert_eq!(e_val["data"]["contract"]["access"], json!({"read": "public", "write": "public"}));
}

#[test]
fn inherited_abstract_property_semantics_are_preserved() {
    let extraction = extract_package(&[
        ("pyproject.toml", "[project]\nname = \"absprops\"\n"),
        (
            "absprops/__init__.py",
            concat!(
                "from abc import ABC, abstractmethod\n\n",
                "class Base(ABC):\n",
                "    @property\n",
                "    @abstractmethod\n",
                "    def value(self) -> int:\n",
                "        raise NotImplementedError\n\n",
                "class SetterOnly(Base):\n",
                "    @Base.value.setter\n",
                "    def value(self, x: int) -> None:\n",
                "        pass\n\n",
                "class ConcreteGetter(Base):\n",
                "    @Base.value.getter\n",
                "    def value(self) -> int:\n",
                "        return 1\n\n",
                "class BothAbstract(ABC):\n",
                "    @property\n",
                "    @abstractmethod\n",
                "    def item(self) -> str:\n",
                "        raise NotImplementedError\n",
                "    @item.setter\n",
                "    @abstractmethod\n",
                "    def item(self, x: str) -> None:\n",
                "        raise NotImplementedError\n\n",
                "class GetterOnlyConcrete(BothAbstract):\n",
                "    @BothAbstract.item.getter\n",
                "    def item(self) -> str:\n",
                "        return 'ok'\n\n",
                "class FullyConcrete(BothAbstract):\n",
                "    @BothAbstract.item.getter\n",
                "    def item(self) -> str:\n",
                "        return 'ok'\n",
                "    @item.setter\n",
                "    def item(self, x: str) -> None:\n",
                "        pass\n\n",
                "class ConcreteBase:\n",
                "    @property\n",
                "    def tag(self) -> str:\n",
                "        return 'a'\n\n",
                "class AbstractSetterAdded(ConcreteBase, ABC):\n",
                "    @ConcreteBase.tag.setter\n",
                "    @abstractmethod\n",
                "    def tag(self, x: str) -> None:\n",
                "        raise NotImplementedError\n",
            ),
        ),
    ]);
    // Base abstract getter stays abstract.
    let base_val = entity(&extraction, "python:absprops.Base.value");
    assert_eq!(base_val["kind"], "property");
    assert_eq!(base_val["data"]["contract"]["abstract"], true);

    // Adding only a setter leaves the inherited abstract getter abstract.
    let setter_only = entity(&extraction, "python:absprops.SetterOnly.value");
    assert_eq!(setter_only["kind"], "property");
    assert_eq!(setter_only["data"]["signature"], "value: int");
    assert_eq!(
        setter_only["data"]["contract"]["access"],
        json!({"read": "public", "write": "public"})
    );
    assert_eq!(setter_only["data"]["contract"]["abstract"], true);

    // Overriding the abstract getter with a concrete getter clears abstract.
    let concrete_getter = entity(&extraction, "python:absprops.ConcreteGetter.value");
    assert_eq!(concrete_getter["kind"], "property");
    assert_eq!(concrete_getter["data"]["signature"], "value: int");
    assert!(concrete_getter["data"]["contract"].get("abstract").is_none());

    // Overriding only the getter when the base setter is still abstract keeps abstract=true.
    let getter_only = entity(&extraction, "python:absprops.GetterOnlyConcrete.item");
    assert_eq!(getter_only["kind"], "property");
    assert_eq!(getter_only["data"]["contract"]["abstract"], true);

    // Chaining concrete getter + concrete setter clears abstract.
    let fully_concrete = entity(&extraction, "python:absprops.FullyConcrete.item");
    assert_eq!(fully_concrete["kind"], "property");
    assert_eq!(
        fully_concrete["data"]["contract"]["access"],
        json!({"read": "public", "write": "public"})
    );
    assert!(fully_concrete["data"]["contract"].get("abstract").is_none());

    // Adding an abstract setter to a concrete base getter marks the property abstract.
    let abs_setter = entity(&extraction, "python:absprops.AbstractSetterAdded.tag");
    assert_eq!(abs_setter["kind"], "property");
    assert_eq!(abs_setter["data"]["contract"]["abstract"], true);
}

#[test]
fn conditional_all_warns_and_avoids_silently_picking_the_last_branch() {
    let run_case = |source: &str| {
        let root = scratch();
        fs::write(root.join(PYPROJECT), "[project]\nname = \"cond\"\n").unwrap();
        fs::write(root.join("cond.py"), source).unwrap();
        let cx = context(&root, json!({}));
        let extraction = testing::extract(&cx, collect).unwrap();
        let warnings = cx.warnings();
        fs::remove_dir_all(&root).unwrap();
        (extraction, warnings)
    };

    // Both branch orderings of a version-guarded `__all__` warn and produce the same public names.
    let (first, first_warnings) = run_case(
        "import sys\n\n\
         def new_api() -> int:\n    return 1\n\n\
         def old_api() -> int:\n    return 2\n\n\
         def _private() -> None:\n    pass\n\n\
         if sys.version_info >= (3, 12):\n    __all__ = ['new_api']\nelse:\n    __all__ = ['old_api']\n",
    );
    let (swapped, swapped_warnings) = run_case(
        "import sys\n\n\
         def new_api() -> int:\n    return 1\n\n\
         def old_api() -> int:\n    return 2\n\n\
         def _private() -> None:\n    pass\n\n\
         if sys.version_info < (3, 12):\n    __all__ = ['old_api']\nelse:\n    __all__ = ['new_api']\n",
    );
    assert_eq!(ids(&first), ["python:cond", "python:cond.new_api", "python:cond.old_api"]);
    assert_eq!(ids(&swapped), ids(&first));
    assert!(
        first_warnings.iter().any(|w| w.message.contains("`__all__` is set conditionally")),
        "{first_warnings:?}"
    );
    // The warning names the file and the line of the conditional assignment that set it last.
    let conditional_at = |warnings: &[projections_extractor_sdk::Diagnostic]| {
        warnings
            .iter()
            .find(|w| w.message.contains("`__all__` is set conditionally"))
            .map(|w| (w.path.clone(), w.line))
    };
    assert_eq!(conditional_at(&first_warnings), Some((Some("cond.py".to_owned()), Some(15))));
    assert_eq!(conditional_at(&swapped_warnings), Some((Some("cond.py".to_owned()), Some(15))));
    assert!(
        swapped_warnings
            .iter()
            .any(|w| w.message.contains("`__all__` is set conditionally")),
        "{swapped_warnings:?}"
    );

    // Conditional mutations (`append`, `+=` in `if` or `try`/`except`) also warn.
    let (mutated, mutated_warnings) = run_case(
        "import sys\n\n\
         __all__ = ['base']\n\n\
         def base() -> int:\n    return 1\n\n\
         def extra() -> int:\n    return 2\n\n\
         if sys.version_info >= (3, 12):\n    __all__.append('extra')\n",
    );
    assert_eq!(ids(&mutated), ["python:cond", "python:cond.base", "python:cond.extra"]);
    assert!(
        mutated_warnings
            .iter()
            .any(|w| w.message.contains("`__all__` is set conditionally")),
        "{mutated_warnings:?}"
    );
    assert_eq!(conditional_at(&mutated_warnings), Some((Some("cond.py".to_owned()), Some(12))));

    // Control: an unconditional `__all__` beside an unrelated version guard stays quiet and authoritative.
    let (static_all, static_warnings) = run_case(
        "import sys\n\n\
         __all__ = ['keep']\n\n\
         if sys.version_info >= (3, 12):\n    def keep() -> int:\n        return 1\nelse:\n    def keep() -> int:\n        return 2\n\n\
         def unlisted() -> None:\n    pass\n",
    );
    assert_eq!(ids(&static_all), ["python:cond", "python:cond.keep"]);
    assert!(static_warnings.is_empty(), "{static_warnings:?}");

    // A later unconditional `__all__` assignment supersedes an earlier conditional assignment without warning.
    let (overridden, overridden_warnings) = run_case(
        "feature_enabled = False\n\n\
         def experimental() -> int:\n    return 1\n\n\
         def stable() -> int:\n    return 2\n\n\
         if feature_enabled:\n    __all__ = ['experimental']\n\n\
         __all__ = ['stable']\n",
    );
    assert_eq!(ids(&overridden), ["python:cond", "python:cond.stable"]);
    assert!(overridden_warnings.is_empty(), "{overridden_warnings:?}");

    // Annotated unconditional reassignment also supersedes an earlier conditional assignment.
    let (ann_overridden, ann_warnings) = run_case(
        "feature_enabled = False\n\n\
         def experimental() -> int:\n    return 1\n\n\
         def stable() -> int:\n    return 2\n\n\
         if feature_enabled:\n    __all__ = ['experimental']\n\n\
         __all__: list[str] = ['stable']\n",
    );
    assert_eq!(ids(&ann_overridden), ["python:cond", "python:cond.stable"]);
    assert!(ann_warnings.is_empty(), "{ann_warnings:?}");

    // A later unconditional `+=` does NOT supersede an earlier conditional assignment; the warning remains.
    let (aug_after_cond, aug_warnings) = run_case(
        "feature_enabled = False\n\n\
         def experimental() -> int:\n    return 1\n\n\
         def stable() -> int:\n    return 2\n\n\
         if feature_enabled:\n    __all__ = ['experimental']\n\n\
         __all__ += ['stable']\n",
    );
    assert_eq!(
        ids(&aug_after_cond),
        [
            "python:cond",
            "python:cond.experimental",
            "python:cond.feature_enabled",
            "python:cond.stable"
        ]
    );
    assert!(
        aug_warnings.iter().any(|w| w.message.contains("`__all__` is set conditionally")),
        "{aug_warnings:?}"
    );

    // A loop's or a `with` block's body may run partway, never or more than once: what it sets warns, and the names
    // it binds follow the naming rule.
    for (block, line) in [
        ("for _ in range(1):\n    __all__.append('extra')\n", 7),
        ("while False:\n    __all__ = ['extra']\n", 7),
        ("with open(__file__):\n    __all__ += ['extra']\n", 7),
    ] {
        let (looped, looped_warnings) = run_case(&format!(
            "__all__ = ['base']\n\ndef base():\n    pass\n\n{block}\ndef extra():\n    pass\n"
        ));
        assert_eq!(ids(&looped), ["python:cond", "python:cond.base", "python:cond.extra"], "{block}");
        assert_eq!(
            conditional_at(&looped_warnings),
            Some((Some("cond.py".to_owned()), Some(line))),
            "{block}"
        );
    }
    let (bound, bound_warnings) = run_case(
        "import contextlib\n\n\
         with contextlib.suppress(ImportError):\n    def fast() -> int:\n        return 1\n\n\
         for _ in range(1):\n    def looped() -> int:\n        return 2\n",
    );
    assert_eq!(ids(&bound), ["python:cond", "python:cond.fast", "python:cond.looped"]);
    assert!(bound_warnings.is_empty(), "{bound_warnings:?}");
}

fn scratch() -> PathBuf {
    static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/python-public-api-unit-tests")
        .join(format!(
            "{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    projections_extractor_sdk::canonical(&root).unwrap()
}
