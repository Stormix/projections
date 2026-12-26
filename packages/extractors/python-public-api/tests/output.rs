//! python-public-api's output, pinned: the extraction (or failure) and the diagnostics it writes for each fixture and
//! input, byte for byte, so a change to how it is built can prove its output unchanged. It parses with this machine's
//! Python 3, as an extraction does.

use projections_extractor_python_public_api::{ID, collect};
use projections_extractor_sdk::{repository_files, spawn_bounded, testing};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures")
}

/// A fresh directory under the workspace's target directory, canonical.
fn scratch(name: &str) -> PathBuf {
    let root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../target/python-public-api-output")
        .join(format!("{}-{name}", std::process::id()));
    let _ = fs::remove_dir_all(&root);
    fs::create_dir_all(&root).unwrap();
    projections_extractor_sdk::canonical(&root).unwrap()
}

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

/// A scratch project holding `files` (path, source).
fn project(name: &str, files: &[(&str, &str)]) -> PathBuf {
    let root = scratch(name);
    for (path, source) in files {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, source).unwrap();
    }
    root
}

/// Compares `actual` with the file at `path`, byte for byte, or writes it there with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn golden(path: &Path, actual: &str) {
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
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

/// Pins what collecting `root` with `inputs` writes: the extraction as `<name>.json` (or the failure as `<name>.txt`),
/// and the warnings it reports, as the run's log writes them, as `<name>.diagnostics.txt` when it has any.
fn check(name: &str, root: &Path, inputs: Value) {
    let goldens = fixtures().join("goldens");
    fs::create_dir_all(&goldens).unwrap();
    let root = root.canonicalize().unwrap();
    let definition = json!({"id": "api", "extractor": ID, "inputs": inputs});
    let path = std::env::var("PATH").unwrap_or_default();
    let cx = testing::context(&root, definition)
        .with_files(repository_files(&root).unwrap())
        .with_environment(BTreeMap::from([("PATH".to_owned(), path)]))
        .with_tools(|call| spawn_bounded(call.argv, call.cwd, call.stdin, call.environment, call.max_stdout));
    match testing::extract(&cx, collect) {
        Ok(extraction) => golden(
            &goldens.join(format!("{name}.json")),
            &format!("{}\n", serde_json::to_string_pretty(&extraction).unwrap()),
        ),
        Err(error) => golden(&goldens.join(format!("{name}.txt")), &format!("{error:#}\n")),
    }
    // The warnings, not the whole log, which also holds what the program that extracts writes to stderr.
    let diagnostics: String = cx.warnings().iter().map(|warning| format!("warning: {warning}\n")).collect();
    let file = goldens.join(format!("{name}.diagnostics.txt"));
    if !diagnostics.is_empty() || file.exists() {
        golden(&file, &diagnostics);
    }
}

const EDGE: &str = "[project]\nname = \"edge\"\n";

const BINDING: &str = "import json\nfrom . import core as api\nfrom ._v1 import f as f\nfrom ._v2 import *\n\
                       __all__ = ['json', 'api', 'f', 'core']\n";

const SEMANTICS: &str = "import sys\nimport typing as t\nfrom dataclasses import dataclass, field\nfrom enum import Enum\n\n\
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
     def caf\u{e9}(cr\u{e8}me: str = '\u{e9}t\u{e9}') -> str: ...\n";

const LONG: &str = "from enum import Enum\n\n\
     DEFAULTS = {'timeout': 30, 'retries': 3, 'backoff': 1.5, 'user_agent': 'edge/1.0', 'verify': True, 'proxy': None}\n\n\
     class View:\n    http_method_funcs = frozenset(['get', 'post', 'head', 'options', 'delete', 'put', 'trace', 'patch', 'query'])\n\n\
     class Level(Enum):\n    LOUD = ('a very long enumeration member value that runs well past the old eighty character cut', 'x')\n";

const COMPUTED: &str = "__all__ = [name for name in ('a',)]\n\ndef a():\n    pass\n\ndef _b():\n    pass\n";

#[test]
fn every_fixture_and_input_writes_its_golden_output() {
    let ledgerkit = fixtures().join("ledgerkit");
    check("ledgerkit-v1", &ledgerkit.join("v1"), json!({}));
    check("ledgerkit-v2", &ledgerkit.join("v2"), json!({}));
    check(
        "ledgerkit-formats",
        &ledgerkit.join("v2"),
        json!({"packages": ["ledgerkit.formats"]}),
    );
    check(
        "ledgerkit-both",
        &ledgerkit.join("v2"),
        json!({"packages": ["ledgerkit.formats", "ledgerkit"]}),
    );
    check("missing-package", &ledgerkit.join("v2"), json!({"packages": ["missing"]}));
    check("invalid-package-name", &ledgerkit.join("v2"), json!({"packages": ["my-tool"]}));
    check("invalid-empty-package", &ledgerkit.join("v2"), json!({"packages": [""]}));
    check("invalid-packages", &ledgerkit.join("v2"), json!({"packages": "acme"}));
    check("invalid-root", &ledgerkit.join("v2"), json!({"root": "../elsewhere"}));
    check("tinyconf", &fixtures().join("tinyconf"), json!({}));

    let nested = scratch("nested");
    copy(&fixtures().join("tinyconf"), &nested.join("python-api"));
    check("tinyconf-root", &nested, json!({"root": "python-api"}));
    check("no-manifest", &nested, json!({"root": "lib"}));

    let cases: [(&str, &[(&str, &str)]); 6] = [
        (
            "application",
            &[("pyproject.toml", "[project]\nname = \"site\"\n"), ("manage.py", "print('hi')\n")],
        ),
        (
            "computed-all",
            &[("pyproject.toml", "[project]\nname = \"dyn\"\n"), ("dyn.py", COMPUTED)],
        ),
        (
            "binding",
            &[
                ("pyproject.toml", EDGE),
                ("edge/__init__.py", BINDING),
                ("edge/core.py", "def run() -> None: ...\n"),
                ("edge/_v1.py", "def f(a: int) -> int: ...\n"),
                ("edge/_v2.py", "__all__ = ['f']\n\ndef f(a: int, b: int = 0) -> int: ...\n"),
            ],
        ),
        ("semantics", &[("pyproject.toml", EDGE), ("edge/__init__.py", SEMANTICS)]),
        (
            "long-values",
            &[("pyproject.toml", EDGE), ("edge/__init__.py", LONG), ("edge/py.typed", "")],
        ),
        (
            "stubs",
            &[
                ("pyproject.toml", EDGE),
                ("edge/__init__.py", "from .core import run\n"),
                ("edge/core.py", "def run(x):\n    return x\n"),
                ("edge/core.pyi", "def run(x: int) -> int: ...\n"),
            ],
        ),
    ];
    for (name, files) in cases {
        let root = project(name, files);
        check(name, &root, json!({}));
        fs::remove_dir_all(&root).unwrap();
    }
    fs::remove_dir_all(&nested).unwrap();
}
