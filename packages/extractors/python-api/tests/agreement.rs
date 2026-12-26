//! The rules here and their copy in the `python-public-api` built-in's Python library, `projections_python.api`
//! (`packages/extractors/sdk-python/python`), agree: `projections explore` and `doctor` find what the extraction reads.
//! Each case, a project's layout (its manifest, files and setup files), goes through both, and every answer must be the
//! same: the packages found, their modules, whether it declares a project and setuptools builds it, the Python it
//! requires and whether an interpreter is too old for it. The cases are the layout tests' and the built-in's fixtures,
//! read from disk. It runs the library with this machine's Python 3.

use projections_extractor_python_api::layout::{self, Package};
use projections_extractor_python_api::modules::modules;
use projections_extractor_python_api::requires::{self, Requirement};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// The interpreter versions each requirement is checked against.
const VERSIONS: [&str; 4] = ["Python 3.8.10", "Python 3.12.3", "Python 3.14.0rc1", "Python 3.99.0"];

/// What the library answers for the cases (`layouts`, `specifiers`, `names`, `documents`): the same JSON [`answers`]
/// builds.
const DRIVER: &str = r#"
import datetime
import json
import sys

from projections_python._toml import TomlError
from projections_python.api import layout, requires
from projections_python.api.modules import modules


def normalized(value):
    if isinstance(value, (datetime.date, datetime.time)):
        return "datetime"
    if isinstance(value, dict):
        return {key: normalized(item) for key, item in value.items()}
    if isinstance(value, list):
        return [normalized(item) for item in value]
    return value


def accepted(test):
    found = []
    for point in range(0x110000):
        if 0xD800 <= point <= 0xDFFF or not test(chr(point)):
            continue
        if found and found[-1][1] + 1 == point:
            found[-1][1] = point
        else:
            found.append([point, point])
    return found


def document(text):
    try:
        return normalized(layout.manifest(text))
    except TomlError:
        return None


cases = json.loads(sys.stdin.buffer.read())
versions = cases["versions"]


def requirement(found):
    if found is None:
        return None
    unmet = [requires.unmet(found, "python3", version) for version in versions]
    return {"file": found.file, "specifier": found.specifier, "unmet": unmet}


def pair(found):
    return None if found is None else list(found)


layouts = []
for case in cases["layouts"]:
    manifest = layout.manifest(case["toml"]) if "toml" in case else case.get("manifest")
    files = case["files"]
    packages = layout.locate(manifest, case["names"], case["root"], files)
    sources = case.get("sources") or {}
    layouts.append(
        {
            "packages": [
                {
                    "name": package.name,
                    "path": package.path,
                    "module": package.module,
                    "foundBy": package.found_by,
                    "excluded": package.excluded,
                    "modules": [[module.name, module.path, module.package] for module in modules(package, files)],
                }
                for package in packages
            ],
            "declaresProject": layout.declares_project(manifest),
            "builtBySetuptools": layout.built_by_setuptools(manifest),
            "requirement": requirement(requires.declared(manifest, case["root"], sources.get)),
        }
    )
answers = {
    "layouts": layouts,
    "oldest": [pair(requires.oldest(specifier)) for specifier in cases["specifiers"]],
    "versions": [pair(requires.version(specifier)) for specifier in cases["specifiers"]],
    "importNames": [layout.import_name(name) for name in cases["names"]],
    "identifiers": [layout.is_identifier(name) for name in cases["names"]],
    "documents": [document(text) for text in cases["documents"]],
    "firstCharacters": accepted(layout.is_identifier),
    "followingCharacters": accepted(lambda character: layout.is_identifier("a" + character)),
}
json.dump(answers, sys.stdout, ensure_ascii=False, sort_keys=True)
"#;

fn library() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../sdk-python/python")
}

fn fixtures() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../python-public-api/tests/fixtures")
}

/// A layout: its manifest (JSON, or TOML text both parse), the names `inputs.packages` gives, the project's directory,
/// its files and the setup files' texts.
fn case(manifest: Value, names: &[&str], root: &str, files: &[&str], sources: &[(&str, &str)]) -> Value {
    let mut files: Vec<String> = files.iter().map(|file| (*file).to_owned()).collect();
    files.sort();
    let sources: BTreeMap<&str, &str> = sources.iter().copied().collect();
    let mut case = json!({"names": names, "root": root, "files": files, "sources": sources});
    match manifest {
        Value::String(text) => case["toml"] = json!(text),
        manifest => case["manifest"] = manifest,
    }
    case
}

/// A fixture project on disk, its manifest read as TOML.
fn fixture(directory: &Path, names: &[&str]) -> Value {
    let mut files = Vec::new();
    walk(directory, "", &mut files);
    let text = fs::read_to_string(directory.join("pyproject.toml")).unwrap();
    let files: Vec<&str> = files.iter().map(String::as_str).collect();
    case(json!(text), names, "", &files, &[])
}

fn walk(directory: &Path, prefix: &str, files: &mut Vec<String>) {
    for entry in fs::read_dir(directory).unwrap() {
        let entry = entry.unwrap();
        let name = format!("{prefix}{}", entry.file_name().to_string_lossy());
        if entry.file_type().unwrap().is_dir() {
            walk(&entry.path(), &format!("{name}/"), files);
        } else {
            files.push(name);
        }
    }
}

fn layouts() -> Vec<Value> {
    let tree = [
        "src/acme/__init__.py",
        "src/acme/core.py",
        "lib/other/__init__.py",
        "src/acme_ledger/__init__.py",
    ];
    let named = |tool: Value| json!({"project": {"name": "acme-ledger"}, "tool": tool});
    let subpackages = [
        "src/acme/__init__.py",
        "src/acme/core.py",
        "src/acme/core.pyi",
        "src/acme/experimental/__init__.py",
        "src/acme/experimental/beta/__init__.py",
        "src/acme/experimental/beta/deep.py",
        "src/acme/client/__init__.py",
        "src/acme/client/session.py",
        "src/acme/data/notes.py",
        "src/acme/my-scripts/run.py",
        "src/acme/data.json",
        "src/acmeish/__init__.py",
    ];
    let setuptools = |setuptools: Value| json!({"project": {"name": "acme"}, "tool": {"setuptools": setuptools}});
    let project = json!({"project": {"name": "Acme-Ledger"}});
    let hatch = json!({"hatch": {"build": {"targets": {"wheel": {"packages": ["src/acme", "src/missing", "lib/other/"]}}}}});
    let poetry = json!({"poetry": {"packages": [{"include": "acme", "from": "src"}, {"include": "*.py"}, "acme"]}});
    let uv = json!({"uv": {"build-backend": {"module-name": ["other", "acme"], "module-root": "lib"}}});
    let pdm = json!({"pdm": {"build": {"includes": ["src/acme", "src/*.py"], "package-dir": "src"}}});
    let find = json!({"packages": {"find": {"where": ["src"], "include": ["acme*"], "exclude": ["acme.experimental*"]}}});
    let api_client = [
        "services/api/pyproject.toml",
        "services/api/src/api_client/__init__.py",
        "services/api/src/api_client/caf\u{e9}.py",
    ];
    let mut cases = vec![
        case(
            project.clone(),
            &[],
            "",
            &["src/acme_ledger/__init__.py", "acme_ledger/__init__.py"],
            &[],
        ),
        case(project.clone(), &[], "", &["acme_ledger/__init__.py", "tests/test_ledger.py"], &[]),
        case(project, &[], "", &["acme_ledger.py", "acme_ledger.pyi"], &[]),
        case(named(hatch), &[], "", &tree, &[]),
        case(named(poetry), &[], "", &tree, &[]),
        case(named(json!({"poetry": {"packages": [{"include": "acme*"}]}})), &[], "", &tree, &[]),
        case(named(json!({"flit": {"module": {"name": "acme"}}})), &[], "", &tree, &[]),
        case(named(uv), &[], "", &tree, &[]),
        case(named(pdm), &[], "", &tree, &[]),
        case(
            named(json!({"maturin": {"python-source": "src", "module-name": "acme._core"}})),
            &[],
            "",
            &tree,
            &[],
        ),
        case(
            named(json!({"setuptools": {"packages": ["acme", "acme.core"], "package-dir": {"": "src"}}})),
            &[],
            "",
            &tree,
            &[],
        ),
        case(
            named(json!({"setuptools": {"packages": ["other"], "package-dir": {"other": "lib/other"}}})),
            &[],
            "",
            &tree,
            &[],
        ),
        case(named(json!({"setuptools": {"packages": []}})), &[], "", &tree, &[]),
        case(
            json!({"project": {}}),
            &[],
            "",
            &[
                "src/beta/__init__.py",
                "src/alpha/__init__.pyi",
                "src/scripts/run.py",
                "src/my-tool/__init__.py",
            ],
            &[],
        ),
        case(
            json!({"project": {"name": "site"}}),
            &[],
            "",
            &["manage.py", "site/settings.py"],
            &[],
        ),
        case(Value::Null, &["acme.client", "missing", "acme"], "", &subpackages, &[]),
        case(json!({"project": {"name": "api-client"}}), &[], "services/api", &api_client, &[]),
        case(json!({"project": {"name": "api-client"}}), &[], "./services/api/", &api_client, &[]),
        case(setuptools(find), &[], "", &subpackages, &[]),
        case(
            setuptools(json!({"packages": ["acme", "acme.client"], "package-dir": {"": "src"}})),
            &[],
            "",
            &subpackages,
            &[],
        ),
        case(setuptools(json!({"packages": {"find": {}}})), &[], "src", &subpackages, &[]),
        case(
            json!({"build-system": {"build-backend": "hatchling.build"}, "project": {"name": "acme"}}),
            &[],
            "",
            &subpackages,
            &[],
        ),
        case(
            json!({"build-system": {"build-backend": " setuptools.build_meta:__legacy__"}}),
            &[],
            "",
            &subpackages,
            &[],
        ),
        case(json!({"project": "acme"}), &[], "", &subpackages, &[]),
    ];
    // The Python each declares, from pyproject.toml, setup.cfg or setup.py.
    let setup_cfg = "[metadata]\r\nname = acme\r\n\r\n[options]\r\npython_requires =\r\n    >=3.14\r\n    # not yet 4\r\n    ,<4\r\npackages = find:\r\n";
    let setup_py = "# python_requires='>=3.14' once we drop 3.9\nsetup(\n    tests_python_requires='>=3.13',\n    python_requires = \">=3.10\",  # python_requires='>=3.12'\n)\n";
    let acme = json!({"project": {"name": "acme"}});
    let blank = json!({"project": {"name": "acme", "requires-python": "  "}, "tool": {"poetry": {"dependencies": {"python": "^3.11"}}}});
    cases.extend([
        case(
            json!({"project": {"name": "acme", "requires-python": ">=3.14,<4.0"}}),
            &[],
            "",
            &subpackages,
            &[],
        ),
        case(blank, &[], "", &subpackages, &[("setup.cfg", setup_cfg)]),
        case(
            json!({"tool": {"poetry": {"dependencies": {"python": "^3.11 || 3.8.*"}}}}),
            &[],
            "",
            &subpackages,
            &[],
        ),
        case(
            acme.clone(),
            &[],
            "",
            &subpackages,
            &[("setup.cfg", setup_cfg), ("setup.py", setup_py)],
        ),
        case(acme.clone(), &[], "lib", &subpackages, &[("lib/setup.py", setup_py)]),
        case(acme, &[], "", &subpackages, &[("setup.py", "setup(python_requires=MINIMUM)\n")]),
    ]);
    // Manifests only TOML 1.1 allows, which configure the same packages for both.
    let inline = r#"[project]
name = "acme-ledger"
[tool]
setuptools = {
  packages = ["acme", "acme.core",],
  package-dir = {"" = "src",},
}
"#;
    let escaped = "[project]\nname = \"\\x61cme\"\ndescription = \"\\e[1m\"\nurls = {home = \"https://acme.test\",}\n";
    cases.extend([
        case(json!(inline), &[], "", &tree, &[]),
        case(json!(escaped), &[], "", &subpackages, &[]),
    ]);
    // The built-in's fixtures, their manifests parsed by each.
    let ledgerkit = fixtures().join("ledgerkit");
    cases.extend([
        fixture(&ledgerkit.join("v1"), &[]),
        fixture(&ledgerkit.join("v2"), &[]),
        fixture(&ledgerkit.join("v2"), &["ledgerkit.formats", "ledgerkit", "missing"]),
        fixture(&fixtures().join("tinyconf"), &[]),
    ]);
    cases
}

/// The strings of the array `value`.
fn texts(value: &Value) -> Vec<String> {
    value
        .as_array()
        .unwrap()
        .iter()
        .map(|text| text.as_str().unwrap().to_owned())
        .collect()
}

/// What these rules answer for one layout `case`, as [`DRIVER`] writes the library's.
fn layout_answer(case: &Value, versions: &[String]) -> Value {
    let manifest = match case.get("toml") {
        Some(text) => Some(layout::manifest(text.as_str().unwrap()).unwrap()),
        None => Some(case["manifest"].clone()).filter(|manifest| !manifest.is_null()),
    };
    let (files, names) = (texts(&case["files"]), texts(&case["names"]));
    let root = case["root"].as_str().unwrap();
    let packages: Vec<Value> = layout::locate(manifest.as_ref(), &names, root, &files)
        .iter()
        .map(|package: &Package| {
            let found: Vec<Value> = modules(package, &files)
                .into_iter()
                .map(|module| json!([module.name, module.path, module.package]))
                .collect();
            json!({
                "name": package.name,
                "path": package.path,
                "module": package.module,
                "foundBy": package.found_by,
                "excluded": package.excluded,
                "modules": found,
            })
        })
        .collect();
    let read = |file: &str| case["sources"][file].as_str().map(str::to_owned);
    let requirement = requires::declared(manifest.as_ref(), root, read).map(|found: Requirement| {
        let unmet: Vec<Option<String>> = versions.iter().map(|version| requires::unmet(&found, "python3", version)).collect();
        json!({"file": found.file, "specifier": found.specifier, "unmet": unmet})
    });
    let null = Value::Null;
    let manifest = manifest.as_ref().unwrap_or(&null);
    json!({
        "packages": packages,
        "declaresProject": layout::declares_project(manifest),
        "builtBySetuptools": layout::built_by_setuptools(manifest),
        "requirement": requirement,
    })
}

/// What these rules answer for `cases`, as [`DRIVER`] writes the library's.
fn answers(cases: &Value) -> Value {
    let versions = texts(&cases["versions"]);
    let layouts: Vec<Value> = cases["layouts"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| layout_answer(case, &versions))
        .collect();
    let specifiers = texts(&cases["specifiers"]);
    let names = texts(&cases["names"]);
    let oldest: Vec<Option<[u64; 2]>> = specifiers
        .iter()
        .map(|specifier| requires::oldest(specifier).map(|(major, minor)| [major, minor]))
        .collect();
    let parsed: Vec<Option<[u64; 3]>> = specifiers
        .iter()
        .map(|specifier| requires::version(specifier).map(|(major, minor, micro)| [major, minor, micro]))
        .collect();
    json!({
        "layouts": layouts,
        "oldest": oldest,
        "versions": parsed,
        "importNames": names.iter().map(|name| layout::import_name(name)).collect::<Vec<_>>(),
        "identifiers": names.iter().map(|name| layout::is_identifier(name)).collect::<Vec<_>>(),
        "firstCharacters": accepted(|character| layout::is_identifier(&character.to_string())),
        "followingCharacters": accepted(|character| layout::is_identifier(&format!("a{character}"))),
        "documents": texts(&cases["documents"])
            .iter()
            .map(|text| layout::manifest(text).ok().map(normalized))
            .collect::<Vec<_>>(),
    })
}

/// The inclusive ranges of every code point `test` accepts, as `[start, end]`.
fn accepted(test: impl Fn(char) -> bool) -> Vec<[u32; 2]> {
    let mut found: Vec<[u32; 2]> = Vec::new();
    for character in (0..=u32::from(char::MAX))
        .filter_map(char::from_u32)
        .filter(|character| test(*character))
    {
        let point = u32::from(character);
        match found.last_mut() {
            Some([_, end]) if *end + 1 == point => *end = point,
            _ => found.push([point, point]),
        }
    }
    found
}

/// The key the `toml` crate writes a date or time under, read into JSON.
const DATETIME: &str = "$__toml_private_datetime";

/// A parsed manifest with each date and time as `"datetime"`, which the two parsers each represent in their own way.
fn normalized(value: Value) -> Value {
    match value {
        Value::Object(object) if object.len() == 1 && object.contains_key(DATETIME) => json!("datetime"),
        Value::Object(object) => Value::Object(object.into_iter().map(|(key, item)| (key, normalized(item))).collect()),
        Value::Array(items) => Value::Array(items.into_iter().map(normalized).collect()),
        value => value,
    }
}

/// TOML documents both must read alike, or both refuse: TOML 1.0, what TOML 1.1 adds (a newline and a trailing comma in
/// an inline table, the `\e` and `\xHH` escapes, times without seconds), and documents neither version allows.
const DOCUMENTS: [&str; 18] = [
    "[project]\nname = \"acme\"\n",
    r#"[project]
name = "acme"
urls = {home = "https://acme.test",}
"#,
    r#"[tool.setuptools]
package-dir = {
  "" = "src",  # the root package
}
packages = ["acme",]
"#,
    r#"[project]
name = "\x61cme"
description = "\e[1mbold\e[0m"
"#,
    "released = 1979-05-27T07:32Z\nlocal = 1979-05-27T07:32\nat = 07:32\nday = 1979-05-27\n",
    "released = 1979-05-27T07:32:00.999999-07:00\nat = 07:32:00\n",
    "numbers = [0x2a, 0o52, 0b101010, 1_000, 6.02e23, -0.0, +1.5, 3]\n",
    r#"strings = ['literal \n', '''multi
line''', """basic \
  folded""", "\u00e9\U0001F600"]
"#,
    "[[project.authors]]\nname = \"A\"\n[[project.authors]]\nname = \"B\"\n",
    "a.b.\"c d\" = 1\n[x]\ny.z = 2\n",
    "[project]\nname = \"acme\n",
    "[project\nname = 1\n",
    "[project]\nname = \"a\"\nname = \"b\"\n",
    "a = {b = 1, b = 2}\n",
    "a = \"\\q\"\n",
    "a = 1979-05-27T7:32Z\n",
    "a = {b = 1}\na.c = 2\n",
    "a = [1,,2]\n",
];

/// What the library answers for `cases`, run with this machine's Python 3.
fn library_answers(cases: &Value) -> Value {
    let sdk = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../cli/python");
    let path = std::env::join_paths([sdk, library()]).unwrap();
    let mut child = Command::new("python3")
        .args(["-c", DRIVER])
        .env_clear()
        .env("PATH", std::env::var_os("PATH").unwrap_or_default())
        .env("PYTHONPATH", path)
        .env("PYTHONDONTWRITEBYTECODE", "1")
        .env("PYTHONIOENCODING", "utf-8")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("Python 3 is required to compare with the Python library");
    child.stdin.take().unwrap().write_all(cases.to_string().as_bytes()).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
    serde_json::from_slice(&output.stdout).unwrap()
}

#[test]
fn the_rules_and_the_librarys_copy_agree() {
    let specifiers = [
        ">=3.14,<4.0",
        ">= 3.10, != 3.11.*",
        "~=3.12.1",
        "==3.11.*",
        ">3.9,>=3.10",
        ">=3.13.0rc1",
        "^3.11",
        ">=3.8,<3.9 || >=3.10",
        "3.14",
        "3.14.*",
        "<3.13",
        "!=3.10.*",
        "*",
        "<3.8 || >=3.10",
        "Python 3.12.3",
        "3.x",
        "99999999999999999999.1",
        "",
    ];
    let names = [
        "Flask-Login",
        "zope.interface",
        "acme__ledger",
        " Acme.Ledger ",
        "my-tool",
        "_private",
        "caf\u{e9}",
        "\u{c9}t\u{e9}",
        "2fast",
        "",
        "acme1",
        "\u{1c5}x",
        "x\u{301}",
        "\u{663}a",
        "a\u{663}",
        "\u{216b}",
        "\u{1d518}nicode",
        "a\u{200d}",
        "\u{e01}\u{e31}",
    ];
    let cases = json!({
        "layouts": layouts(),
        "specifiers": specifiers,
        "names": names,
        "versions": VERSIONS,
        "documents": DOCUMENTS,
    });
    let (rules, library) = (answers(&cases), library_answers(&cases));
    let pairs = rules["layouts"]
        .as_array()
        .unwrap()
        .iter()
        .zip(library["layouts"].as_array().unwrap());
    for (index, (rule, copy)) in pairs.enumerate() {
        assert_eq!(rule, copy, "layout {index}: {}", cases["layouts"][index]);
    }
    let documents = rules["documents"]
        .as_array()
        .unwrap()
        .iter()
        .zip(library["documents"].as_array().unwrap());
    for (index, (rule, copy)) in documents.enumerate() {
        assert_eq!(rule, copy, "document {index}: {:?}", DOCUMENTS[index]);
    }
    for key in ["firstCharacters", "followingCharacters"] {
        assert_eq!(rules[key], library[key], "{key}: the code points each accepts differ");
    }
    assert_eq!(rules, library);
}
