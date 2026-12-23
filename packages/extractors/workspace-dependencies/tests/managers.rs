//! The same workspace, locked by npm, pnpm, Yarn classic, Yarn Berry and Bun. Each
//! fixture's lockfile was written by the package manager itself; regenerate the
//! golden extractions with
//! `PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-workspace-dependencies`.

use projections_extractor_sdk::testing::{self, golden};
use projections_extractor_sdk::{Diagnostic, Failed, Summaries, repository_files};
use projections_extractor_workspace_dependencies::{collect, unsupported_lockfile};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

fn fixture(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures")
        .join(name)
        .canonicalize()
        .unwrap()
}

fn extract(root: &Path, inputs: Value) -> anyhow::Result<Value> {
    let files: Vec<String> = repository_files(root)
        .unwrap()
        .into_iter()
        .filter(|f| !f.ends_with(".expected.json"))
        .collect();
    let definition = json!({"id":"dependencies","extractor":"workspace-dependencies","inputs":inputs});
    testing::extract(&testing::context(root, definition).with_files(files), collect)
}

fn manager(name: &str) -> Value {
    let root = fixture(name);
    let extraction = extract(&root, json!({})).unwrap();
    golden(&root.parent().unwrap().join(format!("{name}.expected.json")), &extraction);
    extraction
}

/// `(from, kind, to, alias, declared, resolved)` for every relationship.
fn edges(extraction: &Value) -> BTreeSet<String> {
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            format!(
                "{} {} {} {} {} {}",
                e["from"], e["kind"], e["to"], e["data"]["alias"], e["data"]["version"], e["data"]["resolved"]
            )
        })
        .collect()
}

/// [`edges`], with each installed package named by its name and version instead of its ID, and a declaration the
/// lockfile doesn't resolve by the name alone: which copy of a name keeps the plain ID follows each manager's install
/// tree, but what resolves to what is the same for every manager.
fn resolutions(extraction: &Value) -> BTreeSet<String> {
    let copies: BTreeMap<&str, (&str, Option<&str>)> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "external-package")
        .map(|e| {
            (
                e["id"].as_str().unwrap(),
                (e["data"]["name"].as_str().unwrap(), e["data"]["version"].as_str()),
            )
        })
        .collect();
    let label = |id: &str, bare: bool| match copies.get(id) {
        Some((name, Some(version))) if !bare => format!("package:{name}@{version}"),
        Some((name, _)) => format!("package:{name}"),
        None => id.to_owned(),
    };
    extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| {
            let from = e["from"].as_str().unwrap();
            let unresolved = e["data"]["resolved"].is_null() && !from.starts_with("package:");
            format!(
                "{} {} {} {} {} {}",
                json!(label(from, false)),
                e["kind"],
                json!(label(e["to"].as_str().unwrap(), unresolved)),
                e["data"]["alias"],
                e["data"]["version"],
                e["data"]["resolved"]
            )
        })
        .collect()
}

fn entity<'a>(extraction: &'a Value, id: &str) -> &'a Value {
    extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["id"] == id)
        .unwrap_or_else(|| panic!("missing {id}"))
}

#[test]
fn npm_workspaces_resolve_from_package_lock() {
    let npm = manager("npm");
    assert_eq!(npm["metadata"]["packageManager"], "npm");
    assert_eq!(npm["metadata"]["lockfileVersion"], "3");
    assert_eq!(entity(&npm, "workspace:./packages/api")["label"], "@acme/api");
    assert!(!npm.to_string().contains("@acme/legacy"), "negated glob");
    let alias = npm["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["data"]["alias"] == "number-check")
        .unwrap();
    // is-number is installed at three majors at once, so each is its own package: npm hoisted 7.0.0 to
    // node_modules/is-number, so it keeps the name, and the others are named by major.
    assert_eq!(alias["to"], "package:is-number@6");
    assert_eq!(alias["data"]["resolved"], "6.0.0");
    assert_eq!(alias["id"], r#"dependency:["./packages/api","dependencies","number-check"]"#);
    // A package records its name, which a second installed version's ID encodes, the registry it came from and a
    // fingerprint of its integrity hash.
    assert_eq!(
        entity(&npm, "package:is-number@6")["data"],
        json!({"name":"is-number","version":"6.0.0",
            "source":{"kind":"registry","host":"https://registry.npmjs.org"},
            "integrity":{"algorithm":"sha512","fingerprint":"135a77817ddd36f3"}})
    );
    assert_eq!(entity(&npm, "package:is-odd@0.1")["data"]["name"], "is-odd");
    assert_eq!(entity(&npm, "workspace:./packages/api")["data"]["name"], "@acme/api");
    assert_eq!(entity(&npm, "package:is-odd")["data"]["version"], "3.0.1");
    // A package used once keeps its plain name.
    assert_eq!(entity(&npm, "package:kind-of")["data"]["version"], "3.2.2");
    // Transitive dependencies come from the lockfile, nested installs included.
    let transitive = npm["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["from"] == "package:is-odd")
        .unwrap();
    assert_eq!(transitive["id"], r#"dependency:["package:is-odd","dependencies","is-number"]"#);
    assert_eq!(transitive["to"], "package:is-number@6");
    assert_eq!(transitive["data"], json!({"type":"dependencies","version":"^6.0.0"}));
    assert_eq!(transitive["evidence"], json!([{"kind":"lockfile","source":"package-lock.json"}]));
    assert!(edges(&npm).contains(r#""package:is-even" "dependencies" "package:is-odd@0.1" null "^0.1.2" null"#));
    assert_eq!(entity(&npm, "workspace-root")["data"]["path"], ".");
    // Workspace members and external packages never share an ID prefix.
    for item in npm["entities"].as_array().unwrap() {
        let id = item["id"].as_str().unwrap();
        match item["kind"].as_str().unwrap() {
            "package" => assert!(id == "workspace-root" || id.starts_with("workspace:./"), "{id}"),
            "external-package" => assert!(id.starts_with("package:"), "{id}"),
            other => panic!("unexpected kind {other}"),
        }
    }
}

#[test]
fn every_manager_reports_the_same_graph_for_the_same_workspace() {
    let npm = resolutions(&manager("npm"));
    let pnpm = manager("pnpm");
    let berry = manager("yarn-berry");
    let classic = manager("yarn-classic");
    // pnpm and Berry declare workspace links with the workspace: protocol.
    let protocol = |set: BTreeSet<String>| -> BTreeSet<String> {
        set.into_iter()
            .map(|e| e.replace("\"workspace:^\"", "\"^2.0.0\"").replace("\"workspace:*\"", "\"^1.0.0\""))
            .collect()
    };
    // pnpm records what a package's dependencies resolved to, not their ranges.
    let resolved_only: BTreeSet<String> = npm
        .iter()
        .map(|e| {
            if e.starts_with("\"package:") {
                let mut fields: Vec<&str> = e.split(' ').collect();
                fields[4] = "null";
                fields.join(" ")
            } else {
                e.clone()
            }
        })
        .collect();
    assert_eq!(protocol(resolutions(&pnpm)), resolved_only);
    // Yarn locks no versions for peer dependencies of workspaces.
    let peer = npm.iter().find(|e| e.contains("peerDependencies")).unwrap();
    let unlocked_peer: BTreeSet<String> = npm
        .iter()
        .map(|e| {
            if e == peer {
                e.replace("\"3.0.1\"", "null").replace("package:is-odd@3.0.1", "package:is-odd")
            } else {
                e.clone()
            }
        })
        .collect();
    // Berry writes the npm: protocol on every locked range.
    let berry_ranges: BTreeSet<String> = resolutions(&berry)
        .into_iter()
        .map(|e| {
            if e.starts_with("\"package:") {
                e.replace("\"npm:", "\"")
            } else {
                e
            }
        })
        .collect();
    assert_eq!(protocol(berry_ranges), unlocked_peer);
    // Yarn classic ignores the negated pattern, so packages/legacy is a workspace.
    let legacy: BTreeSet<String> = resolutions(&classic)
        .into_iter()
        .filter(|e| !e.contains("./packages/legacy"))
        .collect();
    assert_eq!(legacy, unlocked_peer);
    assert_eq!(resolutions(&classic).len(), npm.len() + 1);
    assert_eq!(classic["metadata"]["ignoredPatterns"], json!(["!packages/legacy"]));
    for (id, version) in [
        ("package:is-number@1", "1.1.2"),
        ("package:is-number@3", "3.0.0"),
        ("package:is-number", "6.0.0"),
        ("package:is-number@7", "7.0.0"),
    ] {
        assert_eq!(entity(&classic, id)["data"]["version"], version);
    }
    for (extraction, name, version) in [(&pnpm, "pnpm", "9.0"), (&berry, "yarn-berry", "8"), (&classic, "yarn-classic", "1")] {
        assert_eq!(extraction["metadata"]["packageManager"], name);
        assert_eq!(extraction["metadata"]["lockfileVersion"], version);
        assert_eq!(extraction["metadata"]["unresolved"], json!([]));
    }
}

#[test]
fn bun_text_lockfiles_resolve_the_same_graph_as_npm() {
    // Bun 1.4 wrote the fixture's bun.lock (registry URLs blanked, as for the default registry).
    let bun = manager("bun");
    assert_eq!(bun["metadata"]["packageManager"], "bun");
    assert_eq!(bun["metadata"]["lockfile"], "bun.lock");
    assert_eq!(bun["metadata"]["lockfileVersion"], "2");
    assert_eq!(bun["metadata"]["unresolved"], json!([]));
    // Bun records the dependencies it locked with their ranges and installs peers, as npm does.
    assert_eq!(edges(&bun), edges(&manager("npm")));
    assert_eq!(entity(&bun, "package:is-number@3")["data"]["version"], "3.0.0");
}

#[test]
fn a_version_3_bun_lockfile_resolves_the_same_graph_as_the_version_1_it_replaced() {
    // Bun 1.3.14 wrote bun-v1's bun.lock; Bun 1.4.5 then added scoped overrides, which pin what was already installed,
    // and stamped it version 3: only lockfileVersion and the object-valued overrides changed.
    let v1 = manager("bun-v1");
    let v3 = manager("bun-v3");
    assert_eq!(v1["metadata"]["lockfileVersion"], "1");
    assert_eq!(v3["metadata"]["lockfileVersion"], "3");
    assert_eq!(v3["metadata"]["unresolved"], json!([]));
    // Comparing them finds nothing changed.
    assert_eq!(v3["entities"], v1["entities"]);
    assert_eq!(v3["relationships"], v1["relationships"]);
    // Workspace, npm and workspace aliases, the git dependency and the peer all resolve.
    let edges = edges(&v3);
    for edge in [
        r#""workspace-root" "dependencies" "workspace:./packages/a" "my-a" "workspace:@repro/a@*" "1.0.0""#,
        r#""workspace:./packages/b" "dependencies" "workspace:./packages/a" "a-alias" "workspace:@repro/a@^1.0.0" "1.0.0""#,
        r#""workspace:./packages/b" "dependencies" "package:is-number@6" "old-number" "npm:is-number@^6.0.0" "6.0.0""#,
        r#""workspace:./packages/b" "dependencies" "package:isobject" null "github:jonschlinkert/isobject#3.0.1" "github:jonschlinkert/isobject#4b84330""#,
        r#""workspace:./packages/b" "peerDependencies" "package:is-number" null "*" "7.0.0""#,
        r#""package:is-even" "dependencies" "package:is-odd" null "^0.1.2" null"#,
    ] {
        assert!(edges.contains(edge), "missing {edge} in {edges:#?}");
    }
    // `is-even`'s scoped override installed is-odd 0.1.2 under it.
    assert_eq!(entity(&v3, "package:is-odd")["data"]["version"], "0.1.2");
}

#[test]
fn a_bun_lockfile_newer_than_the_extractor_reads_is_named_with_what_to_do() {
    let root = Scratch::new(
        "bun-newer",
        &[
            ("package.json", r#"{"name":"app","workspaces":["packages/*"]}"#),
            ("packages/a/package.json", r#"{"name":"a"}"#),
            (
                "bun.lock",
                "{\n  \"lockfileVersion\": 4,\n  \"workspaces\": { \"\": { \"name\": \"app\" }, },\n  \"packages\": {},\n}\n",
            ),
        ],
    );
    let problem = "lockfileVersion 4 is newer than this extractor reads (bun.lock versions 0 to 3). Upgrade Projections; if the newest release still can't read it, report it at https://github.com/githubnext/projections/issues with the Bun version that wrote it";
    // Its summary is the built-in's own words; the lockfile's problem is its first error, at the lockfile.
    let failed = Failed::summarized(&extract(&root.0, json!({})).unwrap_err(), Summaries::Sdk);
    assert_eq!(
        failed.summary,
        "This extractor doesn't read this version of bun's lockfile: the first error says which it reads"
    );
    assert_eq!(failed.first, Some(Diagnostic::new(problem).at("bun.lock", None)));
    // Doctor and explore say so before it runs, from the same files.
    let read = |path: &str| fs::read_to_string(root.0.join(path)).ok();
    let definition = json!({"extractor": "workspace-dependencies"});
    assert_eq!(
        unsupported_lockfile(&definition, &read),
        Some(format!("Cannot read bun.lock: {problem}"))
    );
    // A version it reads, or a lockfile that fails for another reason, is no finding of theirs.
    fs::write(
        root.0.join("bun.lock"),
        r#"{"lockfileVersion": 3, "workspaces": {}, "packages": {}}"#,
    )
    .unwrap();
    assert_eq!(unsupported_lockfile(&definition, &read), None);
    fs::write(root.0.join("bun.lock"), r#"{"lockfileVersion": 3, "overrides": {"a": 1}}"#).unwrap();
    assert_eq!(unsupported_lockfile(&definition, &read), None);
    let error = format!("{:#}", extract(&root.0, json!({})).unwrap_err());
    assert!(
        error.contains(r#"overrides["a"] must be a version or an object of versions"#),
        "{error}"
    );
}

#[test]
fn a_binary_bun_lockfile_leaves_versions_unresolved_and_says_why() {
    let root = Scratch::new(
        "bun-binary",
        &[
            (
                "package.json",
                r#"{"name":"app","workspaces":["packages/*"],"dependencies":{"is-number":"^7.0.0"}}"#,
            ),
            ("packages/a/package.json", r#"{"name":"a","dependencies":{"app":"workspace:*"}}"#),
            ("bun.lockb", "#!/usr/bin/env bun\nbun-lockfile-format-v0\n"),
        ],
    );
    let extraction = extract(&root.0, json!({})).unwrap();
    assert_eq!(extraction["metadata"]["packageManager"], "bun");
    assert_eq!(extraction["metadata"]["lockfile"], Value::Null);
    assert!(
        extraction["metadata"]["limitations"][0]
            .as_str()
            .unwrap()
            .contains("bun install --save-text-lockfile")
    );
    assert!(edges(&extraction).contains(r#""workspace-root" "dependencies" "package:is-number" null "^7.0.0" null"#));
    // Declared by package.json alone, Bun is still detected.
    fs::remove_file(root.0.join("bun.lockb")).unwrap();
    fs::write(root.0.join("package.json"), r#"{"name":"app","packageManager":"bun@1.2.23"}"#).unwrap();
    assert_eq!(extract(&root.0, json!({})).unwrap()["metadata"]["packageManager"], "bun");
}

struct Scratch(PathBuf);

impl Scratch {
    fn new(name: &str, files: &[(&str, &str)]) -> Self {
        let root = std::env::temp_dir().join(format!("projections-workspaces-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        for (file, content) in files {
            fs::create_dir_all(root.join(file).parent().unwrap()).unwrap();
            fs::write(root.join(file), content).unwrap();
        }
        Self(root.canonicalize().unwrap())
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn a_missing_root_manifest_is_named_as_missing_instead_of_extracting_nothing_silently() {
    let scratch = Scratch::new("missing", &[("packages/a/package.json", r#"{"name":"a"}"#)]);
    for (inputs, missing) in [(json!({}), "package.json"), (json!({"root":"web"}), "web/package.json")] {
        let cx = testing::context(
            &scratch.0,
            json!({"id":"workspace-dependencies","extractor":"workspace-dependencies","inputs":inputs}),
        );
        let extraction = cx.finish(collect(&cx).unwrap()).unwrap();
        assert_eq!(extraction["entities"], json!([]));
        assert_eq!(extraction["missingInputs"], json!([missing]));
    }
}

/// Outside Windows, `\` is a file-name character, as Git treats it: a root
/// named `back\slash` is that directory, not `back/slash`.
#[cfg(unix)]
#[test]
fn a_backslash_in_the_root_is_part_of_its_name_on_unix() {
    let scratch = Scratch::new(
        "backslash",
        &[
            ("back\\slash/package.json", r#"{"name":"root","workspaces":["packages/*"]}"#),
            ("back\\slash/packages/a/package.json", r#"{"name":"a","version":"1.0.0"}"#),
        ],
    );
    let extraction = extract(&scratch.0, json!({"root":"back\\slash"})).unwrap();
    assert_eq!(extraction["missingInputs"], Value::Null);
    entity(&extraction, "workspace:./packages/a");
}

#[test]
fn ambiguous_managers_and_unknown_workspace_links_fail_and_unnamed_packages_have_places() {
    let both = Scratch::new(
        "ambiguous",
        &[
            ("package.json", r#"{"name":"x"}"#),
            ("package-lock.json", r#"{"lockfileVersion":3,"packages":{}}"#),
            ("yarn.lock", "# yarn lockfile v1\n"),
        ],
    );
    assert!(
        extract(&both.0, json!({}))
            .unwrap_err()
            .to_string()
            .contains("several package managers")
    );
    assert_eq!(
        extract(&both.0, json!({"packageManager":"npm"})).unwrap()["metadata"]["packageManager"],
        "npm"
    );

    let link = Scratch::new("link", &[("package.json", r#"{"name":"x","dependencies":{"y":"workspace:*"}}"#)]);
    assert!(
        extract(&link.0, json!({}))
            .unwrap_err()
            .to_string()
            .contains("no workspace package is named y")
    );

    let unnamed = Scratch::new(
        "unnamed",
        &[
            (
                "package.json",
                r#"{"workspaces":["packages/{a,b}"],"devDependencies":{"typescript":"^5"}}"#,
            ),
            ("packages/a/package.json", r#"{"name":"a"}"#),
            ("packages/b/package.json", r#"{"version":"1.0.0"}"#),
        ],
    );
    // An unnamed member is identified by its directory, as every member is: named later, it is the same package.
    let extraction = extract(&unnamed.0, json!({})).unwrap();
    assert_eq!(entity(&extraction, "workspace:./packages/b")["label"], "packages/b");
    fs::write(unnamed.0.join("packages/b/package.json"), r#"{"name":"b"}"#).unwrap();
    let extraction = extract(&unnamed.0, json!({})).unwrap();
    assert_eq!(entity(&extraction, "workspace-root")["label"], "(workspace root)");
    assert_eq!(extraction["relationships"][0]["from"], "workspace-root");
    assert!(extraction["relationships"][0]["data"].get("resolved").is_none());
    assert_eq!(extraction["metadata"]["lockfile"], Value::Null);
    assert_eq!(entity(&extraction, "workspace:./packages/b")["label"], "b");
}

#[test]
fn a_nested_workspace_root_reads_its_own_lockfile() {
    let root = fixture("pnpm");
    let scratch = Scratch::new("nested", &[]);
    let copy = scratch.0.join("web");
    for file in repository_files(&root).unwrap() {
        fs::create_dir_all(copy.join(&file).parent().unwrap()).unwrap();
        fs::copy(root.join(&file), copy.join(&file)).unwrap();
    }
    let nested = extract(&scratch.0, json!({"root":"web"})).unwrap();
    assert_eq!(edges(&nested), edges(&manager("pnpm")));
    assert_eq!(nested["metadata"]["lockfile"], "web/pnpm-lock.yaml");
}

/// pnpm 11's boot document: config dependencies and the pnpm version, written
/// before the project lockfile.
const PNPM_11_BOOT: &str = "---
lockfileVersion: '9.0'

importers:

  .:
    configDependencies:
      '@acme/pnpm-plugin':
        specifier: 1.0.0
        version: 1.0.0
    packageManagerDependencies:
      pnpm:
        specifier: 11.20.0
        version: 11.20.0

packages:

  '@acme/pnpm-plugin@1.0.0':
    resolution: {integrity: sha512-NcdALwpXkTm5Zvvbk7owOUSvVvBKDgKP5/ewfXEznmQFfs4ZRmanOeKBTjRVjka3QFoN6XJ+9F3USqfHqTaU5w==}

  pnpm@11.20.0:
    resolution: {integrity: sha512-NcdALwpXkTm5Zvvbk7owOUSvVvBKDgKP5/ewfXEznmQFfs4ZRmanOeKBTjRVjka3QFoN6XJ+9F3USqfHqTaU5w==}
    hasBin: true

snapshots:

  '@acme/pnpm-plugin@1.0.0': {}

  pnpm@11.20.0: {}
";

#[test]
fn a_pnpm_boot_document_before_the_project_lockfile_is_skipped() {
    let root = fixture("pnpm");
    let scratch = Scratch::new("boot", &[]);
    for file in repository_files(&root).unwrap() {
        fs::create_dir_all(scratch.0.join(&file).parent().unwrap()).unwrap();
        fs::copy(root.join(&file), scratch.0.join(&file)).unwrap();
    }
    let project = fs::read_to_string(root.join("pnpm-lock.yaml")).unwrap();
    fs::write(scratch.0.join("pnpm-lock.yaml"), format!("{PNPM_11_BOOT}---\n{project}")).unwrap();
    let two_documents = extract(&scratch.0, json!({})).unwrap();
    let single = manager("pnpm");
    assert_eq!(edges(&two_documents), edges(&single));
    assert_eq!(two_documents["entities"], single["entities"]);
    assert_eq!(two_documents["metadata"]["unresolved"], json!([]));
}

/// The edges of `tests/fixtures/{pnpm,bun}-workspace-alias`: every `workspace:<name>@<range>` alias pnpm and Bun
/// accept (scoped and unscoped names and keys; `*`, `^`, `~`, an exact version, a range and no range after the `@`;
/// every dependency kind), each pointing at the package it names with its key as the alias, and a `workspace:plain`
/// dependency keyed `plain`, which is no alias. `resolved` is each linked member's version.
fn workspace_alias_edges(resolved: bool) -> BTreeSet<String> {
    let version = |v: &str| if resolved { format!("\"{v}\"") } else { "null".to_owned() };
    let (app, plain) = (version("1.0.0"), version("2.0.0"));
    [
        format!(r#""workspace-root" "dependencies" "workspace:./packages/app" "app" "workspace:@scope/app@*" {app}"#),
        format!(r#""workspace:./packages/web" "dependencies" "workspace:./packages/app" "app" "workspace:@scope/app@^1.0.0" {app}"#),
        format!(r#""workspace:./packages/web" "dependencies" "workspace:./packages/plain" "@other/plain" "workspace:plain@*" {plain}"#),
        format!(r#""workspace:./packages/web" "dependencies" "workspace:./packages/plain" null "workspace:plain" {plain}"#),
        format!(r#""workspace:./packages/web" "devDependencies" "workspace:./packages/app" "@other/app" "workspace:@scope/app@*" {app}"#),
        format!(r#""workspace:./packages/web" "devDependencies" "workspace:./packages/app" "dev-app" "workspace:@scope/app@1.0.0" {app}"#),
        format!(r#""workspace:./packages/web" "devDependencies" "workspace:./packages/plain" "plain-caret" "workspace:plain@^" {plain}"#),
        format!(r#""workspace:./packages/web" "optionalDependencies" "workspace:./packages/app" "opt-app" "workspace:@scope/app@" {app}"#),
        format!(
            r#""workspace:./packages/web" "optionalDependencies" "workspace:./packages/plain" "opt-plain" "workspace:plain@~" {plain}"#
        ),
        format!(
            r#""workspace:./packages/web" "peerDependencies" "workspace:./packages/plain" "peer-plain" "workspace:plain@^2.0.0" {plain}"#
        ),
    ]
    .into_iter()
    .collect()
}

#[test]
fn pnpm_and_bun_workspace_aliases_point_at_the_package_they_name() {
    // pnpm 11.29 and Bun 1.4.5 wrote the fixtures' lockfiles; each links every alias to the member it names.
    for (name, manager_name, lockfile) in [
        ("pnpm-workspace-alias", "pnpm", "pnpm-lock.yaml"),
        ("bun-workspace-alias", "bun", "bun.lock"),
    ] {
        let locked = manager(name);
        assert_eq!(locked["metadata"]["packageManager"], manager_name);
        assert_eq!(locked["metadata"]["unresolved"], json!([]));
        assert_eq!(edges(&locked), workspace_alias_edges(true), "{name}");
        // Without the lockfile, each alias points at the same member, without a resolved version.
        let root = fixture(name);
        let scratch = Scratch::new(&format!("{name}-unlocked"), &[]);
        for file in repository_files(&root).unwrap().into_iter().filter(|f| f != lockfile) {
            fs::create_dir_all(scratch.0.join(&file).parent().unwrap()).unwrap();
            fs::copy(root.join(&file), scratch.0.join(&file)).unwrap();
        }
        let unlocked = extract(&scratch.0, json!({"packageManager":manager_name})).unwrap();
        assert_eq!(edges(&unlocked), workspace_alias_edges(false), "{name} without {lockfile}");
    }
}

/// The reproduction in issue #852, with the lockfile pnpm writes for it and without one.
#[test]
fn a_pnpm_workspace_alias_resolves_to_the_package_it_names_with_and_without_the_lockfile() {
    const LOCK: &str = "lockfileVersion: '9.0'

settings:
  autoInstallPeers: true
  excludeLinksFromLockfile: false

importers:

  .:
    dependencies:
      app:
        specifier: workspace:@scope/app@*
        version: link:packages/app

  packages/app: {}
";
    let root = Scratch::new(
        "issue-852",
        &[
            (
                "package.json",
                r#"{ "name": "root", "private": true, "dependencies": { "app": "workspace:@scope/app@*" } }"#,
            ),
            ("pnpm-workspace.yaml", "packages:\n  - packages/*\n"),
            ("packages/app/package.json", r#"{ "name": "@scope/app", "version": "1.0.0" }"#),
            ("pnpm-lock.yaml", LOCK),
        ],
    );
    let declared = |extraction: &Value| {
        let relationships = extraction["relationships"].as_array().unwrap();
        assert_eq!(relationships.len(), 1, "{extraction}");
        let relationship = &relationships[0];
        assert_eq!(relationship["id"], r#"dependency:[".","dependencies","app"]"#);
        assert_eq!(
            (relationship["from"].as_str(), relationship["to"].as_str()),
            (Some("workspace-root"), Some("workspace:./packages/app"))
        );
        relationship["data"].clone()
    };
    let locked = extract(&root.0, json!({})).unwrap();
    assert_eq!(
        declared(&locked),
        json!({"type":"dependencies","version":"workspace:@scope/app@*","alias":"app","resolved":"1.0.0"})
    );
    assert_eq!(locked["metadata"]["unresolved"], json!([]));
    fs::remove_file(root.0.join("pnpm-lock.yaml")).unwrap();
    assert_eq!(
        declared(&extract(&root.0, json!({})).unwrap()),
        json!({"type":"dependencies","version":"workspace:@scope/app@*","alias":"app"})
    );
}

#[test]
fn a_workspace_alias_naming_no_workspace_package_fails_and_says_why() {
    // (case, workspace file, root manifest fields, the dependency's range, what the failure says)
    let cases = [
        (
            "unknown",
            "pnpm-workspace.yaml",
            "",
            "workspace:nope@*",
            "package.json: dependencies.app uses the workspace: protocol, but no workspace package is named nope",
        ),
        (
            "no-range",
            "pnpm-workspace.yaml",
            "",
            "workspace:@scope/app",
            "no workspace package is named app. To install @scope/app under the name app, give the alias a range: workspace:@scope/app@*",
        ),
        (
            "yarn",
            "",
            r#""packageManager":"yarn@4.9.0","workspaces":["packages/*"],"#,
            "workspace:@scope/app@*",
            "no workspace package is named app. workspace:@scope/app@* installs @scope/app under the name app, an alias pnpm and Bun accept but yarn-berry doesn't",
        ),
        (
            "npm",
            "",
            r#""workspaces":["packages/*"],"#,
            "workspace:@scope/app@*",
            "an alias pnpm and Bun accept but npm doesn't",
        ),
    ];
    for (case, workspace_file, fields, range, message) in cases {
        let manifest = format!(r#"{{"name":"root",{fields}"dependencies":{{"app":"{range}"}}}}"#);
        let mut files = vec![
            ("package.json", manifest.as_str()),
            ("packages/app/package.json", r#"{"name":"@scope/app","version":"1.0.0"}"#),
        ];
        if !workspace_file.is_empty() {
            files.push((workspace_file, "packages:\n  - packages/*\n"));
        }
        let root = Scratch::new(&format!("alias-{case}"), &files);
        let error = format!("{:#}", extract(&root.0, json!({})).unwrap_err());
        assert!(error.contains(message), "{case}: {error}");
    }
}

#[test]
fn pnpm_catalog_specifiers_resolve_through_a_pnpm_12_lockfile() {
    let pnpm = manager("pnpm-catalog");
    assert_eq!(pnpm["metadata"]["lockfileVersion"], "9.0");
    assert_eq!(pnpm["metadata"]["unresolved"], json!([]));
    // The boot document's packages are pnpm's own, not the project's.
    assert!(!pnpm.to_string().contains("package:pnpm"));
    let edges = edges(&pnpm);
    for edge in [
        r#""workspace:./packages/app" "dependencies" "package:is-number" null "catalog:" "7.0.0""#,
        r#""workspace:./packages/app" "dependencies" "package:is-odd" null "catalog:legacy" "3.0.1""#,
        r#""workspace:./packages/lib" "dependencies" "package:is-number" null "catalog:default" "7.0.0""#,
        r#""workspace:./packages/app" "dependencies" "workspace:./packages/lib" null "workspace:*" "1.0.0""#,
        r#""package:is-odd" "dependencies" "package:is-number@6" null null null"#,
    ] {
        assert!(edges.contains(edge), "missing {edge} in {edges:#?}");
    }
}

fn ids(extraction: &Value, collection: &str) -> Vec<String> {
    extraction[collection]
        .as_array()
        .unwrap()
        .iter()
        .map(|item| item["id"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_root_named_as_a_member_keeps_its_place_and_the_name_is_the_member_s() {
    let root = Scratch::new(
        "root-name",
        &[
            (
                "package.json",
                r#"{"name":"superego","private":true,"workspaces":["app","cli"],"devDependencies":{"typescript":"^5"}}"#,
            ),
            (
                "app/package.json",
                r#"{"name":"superego","version":"1.0.0","dependencies":{"left-pad":"^1"}}"#,
            ),
            ("cli/package.json", r#"{"name":"cli","dependencies":{"superego":"*"}}"#),
        ],
    );
    let extraction = extract(&root.0, json!({})).unwrap();
    let mut members: Vec<String> = ids(&extraction, "entities")
        .into_iter()
        .filter(|id| !id.starts_with("package:"))
        .collect();
    members.sort();
    assert_eq!(members, ["workspace-root", "workspace:./app", "workspace:./cli"]);
    assert_eq!(entity(&extraction, "workspace-root")["label"], "superego");
    assert_eq!(entity(&extraction, "workspace:./app")["label"], "superego");
    let relationships = ids(&extraction, "relationships");
    for id in [
        r#"dependency:[".","devDependencies","typescript"]"#,
        r#"dependency:["./app","dependencies","left-pad"]"#,
    ] {
        assert!(relationships.iter().any(|item| item == id), "{relationships:?}");
    }
    // A reference to the name is to the member.
    let link = extraction["relationships"]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["from"] == "workspace:./cli")
        .unwrap();
    assert_eq!(link["to"], "workspace:./app");
}

#[test]
fn an_unnamed_member_is_identified_by_its_directory() {
    let root = Scratch::new(
        "unnamed-member",
        &[
            ("package.json", r#"{"name":"codeql-action","workspaces":["pr-checks"]}"#),
            ("pr-checks/package.json", r#"{"private":true,"dependencies":{"yaml":"^2"}}"#),
        ],
    );
    let extraction = extract(&root.0, json!({})).unwrap();
    let member = entity(&extraction, "workspace:./pr-checks");
    assert_eq!(
        (member["label"].as_str(), member["data"]["path"].as_str()),
        (Some("pr-checks"), Some("pr-checks"))
    );
    assert!(entity(&extraction, "workspace-root")["data"]["workspaceMember"] == true);
    assert!(
        ids(&extraction, "relationships").contains(&r#"dependency:["./pr-checks","dependencies","yaml"]"#.to_owned()),
        "{extraction}"
    );
}

#[test]
fn two_members_with_one_name_name_both_manifests_where_the_manager_refuses_them() {
    let root = Scratch::new(
        "duplicate-names",
        &[
            ("package.json", r#"{"private":true,"workspaces":["a","b"]}"#),
            ("a/package.json", r#"{"name":"shared"}"#),
            ("b/package.json", r#"{"name":"shared"}"#),
        ],
    );
    let error = extract(&root.0, json!({})).unwrap_err().to_string();
    assert!(
        error.contains("Duplicate workspace package name \"shared\": a/package.json and b/package.json both use it"),
        "{error}"
    );
}

/// pnpm keeps every member when two share a name (test fixtures that are never published), and links a dependency on
/// the name to the one the lockfile records.
#[test]
fn pnpm_members_sharing_a_name_are_identified_by_their_directories() {
    const LOCK: &str = "lockfileVersion: '9.0'

importers:

  .: {}

  app:
    dependencies:
      mylib:
        specifier: workspace:*
        version: link:../fixtures/a

  fixtures/a: {}

  fixtures/b: {}

  tool:
    dependencies:
      mylib:
        specifier: ^3.0.0
        version: 3.0.0

packages:

  mylib@3.0.0:
    resolution: {integrity: sha512-NcdALwpXkTm5Zvvbk7owOUSvVvBKDgKP5/ewfXEznmQFfs4ZRmanOeKBTjRVjka3QFoN6XJ+9F3USqfHqTaU5w==}

snapshots:

  mylib@3.0.0: {}
";
    let files = [
        ("package.json", r#"{"name":"root","private":true}"#),
        ("pnpm-workspace.yaml", "packages:\n  - app\n  - tool\n  - fixtures/*\n"),
        ("app/package.json", r#"{"name":"app","dependencies":{"mylib":"workspace:*"}}"#),
        (
            "fixtures/a/package.json",
            r#"{"name":"mylib","version":"1.0.0","private":true,"dependencies":{"left-pad":"^1"}}"#,
        ),
        ("fixtures/b/package.json", r#"{"name":"mylib","version":"2.0.0","private":true}"#),
        ("tool/package.json", r#"{"name":"tool","dependencies":{"mylib":"^3.0.0"}}"#),
        ("pnpm-lock.yaml", LOCK),
    ];
    let root = Scratch::new("pnpm-duplicate-names", &files);
    let extraction = extract(&root.0, json!({})).unwrap();
    for (id, path) in [("workspace:./fixtures/a", "fixtures/a"), ("workspace:./fixtures/b", "fixtures/b")] {
        let member = entity(&extraction, id);
        assert_eq!(
            (member["label"].as_str(), member["data"]["path"].as_str()),
            (Some("mylib"), Some(path))
        );
    }
    assert!(!ids(&extraction, "entities").contains(&"workspace:mylib".to_owned()));
    assert!(
        ids(&extraction, "relationships").contains(&r#"dependency:["./fixtures/a","dependencies","left-pad"]"#.to_owned()),
        "{extraction}"
    );
    let from = |extraction: &Value, member: &str| {
        extraction["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["from"] == member)
            .unwrap()
            .clone()
    };
    let link = |extraction: &Value| from(extraction, "workspace:./app")["to"].clone();
    // The lockfile links the lower version, so that is the one.
    assert_eq!(link(&extraction), "workspace:./fixtures/a");
    // A version the lockfile installs from the registry is that package, not a member.
    let installed = from(&extraction, "workspace:./tool");
    assert_eq!(
        (installed["to"].as_str(), installed["data"]["resolved"].as_str()),
        (Some("package:mylib"), Some("3.0.0"))
    );
    let limitations = extraction["metadata"]["limitations"].to_string();
    assert!(limitations.contains(r#"\"mylib\" (fixtures/a, fixtures/b)"#), "{limitations}");

    // Without a lockfile, as pnpm resolves it: any version is the highest, and an exact version is that member.
    fs::remove_file(root.0.join("pnpm-lock.yaml")).unwrap();
    assert_eq!(link(&extract(&root.0, json!({})).unwrap()), "workspace:./fixtures/b");
    fs::write(
        root.0.join("app/package.json"),
        r#"{"name":"app","dependencies":{"mylib":"workspace:1.0.0"}}"#,
    )
    .unwrap();
    assert_eq!(link(&extract(&root.0, json!({})).unwrap()), "workspace:./fixtures/a");
    // An alias of the shared name picks by the version after the name, as pnpm does.
    for (range, member) in [
        ("workspace:mylib@*", "workspace:./fixtures/b"),
        ("workspace:mylib@1.0.0", "workspace:./fixtures/a"),
    ] {
        let manifest = format!(r#"{{"name":"app","dependencies":{{"lib":"{range}"}}}}"#);
        fs::write(root.0.join("app/package.json"), manifest).unwrap();
        let extraction = extract(&root.0, json!({})).unwrap();
        assert_eq!(link(&extraction), member, "{range}");
        assert_eq!(from(&extraction, "workspace:./app")["data"]["alias"], "lib");
    }
}

#[test]
fn a_manifest_with_a_byte_order_mark_reads_as_node_reads_it() {
    let scratch = Scratch::new(
        "bom",
        &[
            ("package.json", r#"{"name":"x","workspaces":["packages/*"]}"#),
            ("packages/a/package.json", "\u{feff}{\"name\":\"a\"}"),
        ],
    );
    let extraction = extract(&scratch.0, json!({})).unwrap();
    assert_eq!(entity(&extraction, "workspace:./packages/a")["label"], "a");
}

#[test]
fn a_specifier_s_credentials_are_in_neither_its_version_nor_its_label() {
    let scratch = Scratch::new(
        "credentials",
        &[(
            "package.json",
            r#"{"name":"app","dependencies":{"tool":"git+https://x-access-token:canary-workspace@git.example.test/tool.git#v1"}}"#,
        )],
    );
    let extraction = extract(&scratch.0, json!({})).unwrap();
    let text = extraction.to_string();
    assert!(!text.contains("canary-workspace"), "{text}");
    assert!(
        edges(&extraction)
            .iter()
            .any(|edge| edge.contains("git+https://git.example.test/tool.git#v1")),
        "{text}"
    );
}

#[test]
fn bun_s_authenticated_versions_lose_their_credentials_in_data_and_ids() {
    let url = "git+https://canary-bun@git.example.test/tool.git";
    let scratch = Scratch::new(
        "bun-credentials",
        &[
            ("package.json", &format!(r#"{{"name":"app","dependencies":{{"tool":"{url}#v1"}}}}"#)),
            (
                "bun.lock",
                &format!(
                    r#"{{"lockfileVersion": 1, "workspaces": {{"": {{"name": "app", "dependencies": {{"tool": "{url}#v1"}}}}}}, "packages": {{"tool": ["tool@{url}#abc123", {{}}, "abc123"]}}}}"#
                ),
            ),
        ],
    );
    let extraction = extract(&scratch.0, json!({})).unwrap();
    let text = extraction.to_string();
    assert!(!text.contains("canary-bun"), "{text}");
    assert!(text.contains("git+https://git.example.test/tool.git#abc123"), "{text}");
}

#[test]
fn a_rotated_credential_never_changes_which_bun_copy_keeps_the_plain_id() {
    // Two copies of `tool` at different Git refs, each depended on once; only one's URL carries a token.
    let primary = |token: &str| {
        let authenticated = format!("git+https://{token}@git.example.test/tool.git");
        let plain = "git+https://git.example.test/tool.git";
        let scratch = Scratch::new(
            &format!("bun-rotated-{token}"),
            &[
                (
                    "package.json",
                    &format!(r#"{{"name":"app","dependencies":{{"tool":"{authenticated}#v2","x":"1.0.0"}}}}"#),
                ),
                (
                    "bun.lock",
                    &format!(
                        r#"{{"lockfileVersion": 1, "workspaces": {{"": {{"name": "app", "dependencies": {{"tool": "{authenticated}#v2", "x": "1.0.0"}}}}}}, "packages": {{"tool": ["tool@{authenticated}#bbb", {{}}, "bbb"], "x": ["x@1.0.0", "", {{"dependencies": {{"tool": "{plain}#v1"}}}}, "sha512-x"], "x/tool": ["tool@{plain}#aaa", {{}}, "aaa"]}}}}"#
                    ),
                ),
            ],
        );
        let extraction = extract(&scratch.0, json!({})).unwrap();
        let text = extraction.to_string();
        assert!(!text.contains("canary"), "{text}");
        entity(&extraction, "package:tool")["data"]["version"].clone()
    };
    // One token sorts before the host and one after; either way the copy Bun installed at the top level keeps the ID.
    assert_eq!(primary("0-canary"), primary("z-canary"));
    assert_eq!(primary("0-canary"), "git+https://git.example.test/tool.git#bbb");
}

/// A workspace whose `ui` member declares `ui` (its manifest's text) beside `reports` and `db`.
fn lined_workspace(name: &str, ui: &str) -> Scratch {
    Scratch::new(
        name,
        &[
            ("package.json", "{\n  \"name\": \"root\",\n  \"workspaces\": [\"packages/*\"]\n}\n"),
            ("packages/ui/package.json", ui),
            ("packages/reports/package.json", r#"{"name":"@acme/reports"}"#),
            ("packages/db/package.json", r#"{"name":"@acme/db"}"#),
        ],
    )
}

fn manifest_line(extraction: &Value, collection: &str, id: &str) -> Value {
    let item = extraction[collection]
        .as_array()
        .unwrap()
        .iter()
        .find(|item| item["id"] == id)
        .unwrap();
    item["evidence"][0]["location"]["line"].clone()
}

#[test]
fn manifest_evidence_is_at_each_key_s_line_and_a_key_that_moves_is_no_change() {
    const REPORTS: &str = r#"dependency:["./packages/ui","dependencies","@acme/reports"]"#;
    const DB: &str = r#"dependency:["./packages/ui","dependencies","@acme/db"]"#;
    let before = lined_workspace(
        "lines-before",
        "{\n  \"name\": \"@acme/ui\",\n  \"dependencies\": {\n    \"@acme/db\": \"*\",\n    \"@acme/reports\": \"*\"\n  }\n}\n",
    );
    let after = lined_workspace(
        "lines-after",
        "{\n  \"description\": \"The UI\",\n  \"name\": \"@acme/ui\",\n  \"dependencies\": {\n    \"@acme/reports\": \"*\",\n    \"@acme/db\": \"*\"\n  }\n}\n",
    );
    let base = extract(&before.0, json!({})).unwrap();
    let head = extract(&after.0, json!({})).unwrap();
    assert_eq!(manifest_line(&base, "entities", "workspace:./packages/ui"), 2);
    assert_eq!(manifest_line(&base, "relationships", DB), 4);
    assert_eq!(manifest_line(&base, "relationships", REPORTS), 5);
    assert_eq!(manifest_line(&head, "entities", "workspace:./packages/ui"), 3);
    assert_eq!(manifest_line(&head, "relationships", REPORTS), 5);
    assert_eq!(manifest_line(&head, "relationships", DB), 6);
    assert_eq!(manifest_line(&base, "entities", "workspace-root"), 2);
    // A one-line manifest's keys are all on its first line.
    assert_eq!(manifest_line(&base, "entities", "workspace:./packages/db"), 1);
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    assert_eq!(comparison["changes"], json!([]), "{comparison:#}");
}

#[test]
fn lockfiles_and_workspace_files_with_a_byte_order_mark_read_as_their_managers_read_them() {
    const BOM: &str = "\u{feff}";
    let npm = Scratch::new(
        "bom-npm",
        &[
            (
                "package.json",
                &format!(r#"{BOM}{{"name":"x","dependencies":{{"is-number":"^7.0.0"}}}}"#),
            ),
            (
                "package-lock.json",
                &format!(r#"{BOM}{{"lockfileVersion":3,"packages":{{"":{{"name":"x"}},"node_modules/is-number":{{"version":"7.0.0"}}}}}}"#),
            ),
        ],
    );
    let extraction = extract(&npm.0, json!({})).unwrap();
    assert_eq!(entity(&extraction, "package:is-number")["data"]["version"], "7.0.0");
    // A fixture package like vite's `playground/resolve/utf8-bom-package`, a member through pnpm-workspace.yaml.
    let pnpm = Scratch::new(
        "bom-pnpm",
        &[
            ("package.json", r#"{"name":"x","packageManager":"pnpm@10.0.0"}"#),
            ("pnpm-workspace.yaml", &format!("{BOM}packages:\n  - playground/**\n")),
            (
                "playground/resolve/utf8-bom-package/package.json",
                &format!(r#"{BOM}{{"name":"@vitejs/test-utf8-bom-package"}}"#),
            ),
        ],
    );
    let extraction = extract(&pnpm.0, json!({})).unwrap();
    assert_eq!(
        entity(&extraction, "workspace:./playground/resolve/utf8-bom-package")["data"]["path"],
        "playground/resolve/utf8-bom-package"
    );
}

/// pnpm matches each workspace pattern against manifests, appending `/package.{json,yaml,json5}` to it
/// (https://github.com/pnpm/pnpm/blob/v10.33.0/fs/find-packages/src/index.ts#L67-L73), so a `dir/**` pattern selects
/// `dir` too, as in vite's `playground/**` and `packages/**/__tests__/**`.
#[test]
fn pnpm_selects_the_directory_a_globstar_pattern_starts_at() {
    let root = Scratch::new(
        "globstar-base",
        &[
            ("package.json", r#"{"name":"root","packageManager":"pnpm@10.0.0"}"#),
            (
                "pnpm-workspace.yaml",
                "packages:\n  - packages/*\n  - playground/**\n  - packages/**/__tests__/**\n  - '!packages/vite/src/__tests__/fixtures/**'\n",
            ),
            ("packages/vite/package.json", r#"{"name":"vite"}"#),
            ("packages/vite/src/__tests__/package.json", r#"{"name":"unit"}"#),
            ("packages/vite/src/__tests__/fixtures/package.json", r#"{"name":"excluded"}"#),
            ("packages/vite/src/__tests__/fixtures/a/package.json", r#"{"name":"excluded-a"}"#),
            ("playground/package.json", r#"{"name":"playground"}"#),
            ("playground/alias/package.json", r#"{"name":"alias"}"#),
        ],
    );
    let extraction = extract(&root.0, json!({})).unwrap();
    let paths: BTreeSet<&str> = extraction["entities"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|e| e["kind"] == "package")
        .filter_map(|e| e["data"]["path"].as_str())
        .collect();
    assert_eq!(
        paths,
        BTreeSet::from([
            ".",
            "packages/vite",
            "packages/vite/src/__tests__",
            "playground",
            "playground/alias"
        ])
    );
}

/// A member's identity is its place in the workspace, so another member taking its name (a rename onto it, or a copy
/// pnpm accepts), or the root's, leaves every other package's entity and relationship IDs as they were.
#[test]
fn a_name_another_member_takes_changes_no_other_package_s_identity() {
    let revision = |b_name: &str| {
        let manifest = format!(r#"{{"name":"{b_name}","version":"2.0.0","dependencies":{{"left-pad":"^1"}}}}"#);
        let root = Scratch::new(
            &format!("identity-{b_name}"),
            &[
                (
                    "package.json",
                    r#"{"name":"acme","private":true,"devDependencies":{"typescript":"^5"}}"#,
                ),
                ("pnpm-workspace.yaml", "packages:\n  - a\n  - b\n"),
                (
                    "a/package.json",
                    r#"{"name":"alpha","version":"1.0.0","dependencies":{"is-number":"^7"}}"#,
                ),
                ("b/package.json", &manifest),
            ],
        );
        extract(&root.0, json!({})).unwrap()
    };
    let identities = |extraction: &Value| {
        let mut all = [ids(extraction, "entities"), ids(extraction, "relationships")].concat();
        all.sort();
        all
    };
    let before = revision("beta");
    // b renamed onto a's name, then onto the root's: only b's label changes, never an ID.
    for taken in ["alpha", "acme"] {
        let after = revision(taken);
        assert_eq!(identities(&after), identities(&before), "b named {taken}");
        assert_eq!(entity(&after, "workspace:./b")["label"], taken);
        assert_eq!(entity(&after, "workspace:./a")["label"], "alpha");
        assert_eq!(entity(&after, "workspace-root")["label"], "acme");
    }
}

/// A locked package for the source-change workspaces: its name, the range the root declares, the version installed,
/// the URL npm and Yarn classic record it from (a registry tarball, or a Git URL), and its integrity hash.
struct Locked {
    name: &'static str,
    range: &'static str,
    version: &'static str,
    url: &'static str,
    integrity: Option<&'static str>,
}

const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";
const GIT_RANGE: &str = "git+https://github.com/debug-js/debug.git#0123456789abcdef0123456789abcdef01234567";
const PRIVATE: &str = "https://npm.example.net";

/// The workspace before: four packages from the public registry.
const SOURCES_BEFORE: [Locked; 4] = [
    Locked {
        name: "@acme/widgets",
        range: "1.0.0",
        version: "1.0.0",
        url: "https://registry.npmjs.org/@acme/widgets/-/widgets-1.0.0.tgz",
        integrity: Some("sha512-widgetsPublic=="),
    },
    Locked {
        name: "@acme/gadgets",
        range: "^2.0.0",
        version: "2.0.0",
        url: "https://registry.npmjs.org/@acme/gadgets/-/gadgets-2.0.0.tgz",
        integrity: Some("sha512-gadgetsPublic=="),
    },
    Locked {
        name: "debug",
        range: "^4.3.4",
        version: "4.3.4",
        url: "https://registry.npmjs.org/debug/-/debug-4.3.4.tgz",
        integrity: Some("sha512-debugPublic=="),
    },
    Locked {
        name: "ms",
        range: "2.1.3",
        version: "2.1.3",
        url: "https://registry.npmjs.org/ms/-/ms-2.1.3.tgz",
        integrity: Some("sha512-msOriginal=="),
    },
];

/// The workspace after: `@acme/widgets` from another registry at the same version, `@acme/gadgets` bumped there too,
/// `debug` from a Git repository and `ms` at the same version and registry with other contents.
const SOURCES_AFTER: [Locked; 4] = [
    Locked {
        name: "@acme/widgets",
        range: "1.0.0",
        version: "1.0.0",
        url: "https://npm.example.net/@acme/widgets/-/widgets-1.0.0.tgz",
        integrity: Some("sha512-widgetsPrivate=="),
    },
    Locked {
        name: "@acme/gadgets",
        range: "^2.1.0",
        version: "2.1.0",
        url: "https://npm.example.net/@acme/gadgets/-/gadgets-2.1.0.tgz",
        integrity: Some("sha512-gadgetsPrivate=="),
    },
    Locked {
        name: "debug",
        range: GIT_RANGE,
        version: "4.3.4",
        url: "git+ssh://git@github.com/debug-js/debug.git#0123456789abcdef0123456789abcdef01234567",
        integrity: None,
    },
    Locked {
        name: "ms",
        range: "2.1.3",
        version: "2.1.3",
        url: "https://registry.npmjs.org/ms/-/ms-2.1.3.tgz",
        integrity: Some("sha512-msRepublished=="),
    },
];

fn git(package: &Locked) -> bool {
    package.integrity.is_none()
}

fn root_manifest(packages: &[Locked], manager: &str) -> String {
    let dependencies: serde_json::Map<String, Value> = packages.iter().map(|p| (p.name.to_owned(), json!(p.range))).collect();
    json!({"name":"app","version":"1.0.0","packageManager":manager,"dependencies":dependencies}).to_string()
}

fn npm_lock(packages: &[Locked]) -> String {
    let mut entries = serde_json::Map::new();
    let dependencies: serde_json::Map<String, Value> = packages.iter().map(|p| (p.name.to_owned(), json!(p.range))).collect();
    entries.insert("".to_owned(), json!({"name":"app","version":"1.0.0","dependencies":dependencies}));
    for package in packages {
        let mut entry = json!({"version":package.version,"resolved":package.url});
        if let Some(integrity) = package.integrity {
            entry["integrity"] = json!(integrity);
        }
        entries.insert(format!("node_modules/{}", package.name), entry);
    }
    json!({"name":"app","version":"1.0.0","lockfileVersion":3,"requires":true,"packages":entries}).to_string()
}

fn yarn_classic_lock(packages: &[Locked]) -> String {
    let mut text = "# yarn lockfile v1\n\n".to_owned();
    for package in packages {
        text += &format!(
            "\n\"{}@{}\":\n  version \"{}\"\n  resolved \"{}\"\n",
            package.name, package.range, package.version, package.url
        );
        if let Some(integrity) = package.integrity {
            text += &format!("  integrity {integrity}\n");
        }
    }
    text
}

/// pnpm records a registry package's integrity alone, so a scope's registry is `.npmrc`'s.
fn pnpm_lock(packages: &[Locked]) -> String {
    let reference = |p: &Locked| if git(p) { p.range.to_owned() } else { p.version.to_owned() };
    let mut text = "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n".to_owned();
    for package in packages {
        text += &format!(
            "      '{}':\n        specifier: '{}'\n        version: '{}'\n",
            package.name,
            package.range,
            reference(package)
        );
    }
    text += "\npackages:\n\n";
    for package in packages {
        let resolution = match package.integrity {
            Some(integrity) => format!("{{integrity: {integrity}}}"),
            None => format!("{{type: git, repo: 'https://github.com/debug-js/debug.git', commit: {COMMIT}}}"),
        };
        text += &format!(
            "  '{}@{}':\n    resolution: {resolution}\n    version: {}\n\n",
            package.name,
            reference(package),
            package.version
        );
    }
    text += "snapshots:\n\n";
    for package in packages {
        text += &format!("  '{}@{}': {{}}\n\n", package.name, reference(package));
    }
    text
}

/// Yarn Berry records a registry package's version alone, so a scope's registry is `.yarnrc.yml`'s.
fn berry_lock(packages: &[Locked]) -> String {
    let mut text = "__metadata:\n  version: 8\n  cacheKey: 10c0\n\n\"app@workspace:.\":\n  version: 0.0.0-use.local\n  resolution: \"app@workspace:.\"\n  dependencies:\n".to_owned();
    for package in packages {
        text += &format!("    \"{}\": \"{}\"\n", package.name, package.range);
    }
    text += "  languageName: unknown\n  linkType: soft\n";
    for package in packages {
        let (descriptor, resolution) = if git(package) {
            let commit = package.range.trim_start_matches("git+").replace('#', "#commit=");
            (format!("{}@{}", package.name, package.range), format!("{}@{commit}", package.name))
        } else {
            (
                format!("{}@npm:{}", package.name, package.range),
                format!("{}@npm:{}", package.name, package.version),
            )
        };
        text += &format!(
            "\n\"{descriptor}\":\n  version: {}\n  resolution: \"{resolution}\"\n",
            package.version
        );
        if let Some(integrity) = package.integrity {
            text += &format!(
                "  checksum: 10c0/{}\n",
                integrity.trim_start_matches("sha512-").trim_end_matches('=')
            );
        }
        text += "  languageName: node\n  linkType: hard\n";
    }
    text
}

/// Bun records a registry other than the default with each package it installs from there.
fn bun_lock(packages: &[Locked]) -> String {
    let dependencies: serde_json::Map<String, Value> = packages.iter().map(|p| (p.name.to_owned(), json!(p.range))).collect();
    let entries: serde_json::Map<String, Value> = packages
        .iter()
        .map(|package| {
            let entry = match package.integrity {
                Some(integrity) => {
                    let registry = if package.url.starts_with(PRIVATE) {
                        "https://npm.example.net/"
                    } else {
                        ""
                    };
                    json!([format!("{}@{}", package.name, package.version), registry, {}, integrity])
                }
                None => json!([
                    format!("{}@{}", package.name, package.range),
                    {},
                    format!("debug-js-debug-{COMMIT}")
                ]),
            };
            (package.name.to_owned(), entry)
        })
        .collect();
    json!({"lockfileVersion":1,"workspaces":{"":{"name":"app","dependencies":dependencies}},"packages":entries}).to_string()
}

/// Extracts `before` and `after`, each a workspace locked by `manager` (with its other files), and compares them.
fn source_changes(manager: &str, revisions: [Vec<(&str, String)>; 2]) -> (Value, Value, Value) {
    let [base, head] = revisions.map(|files| {
        let files: Vec<(&str, &str)> = files.iter().map(|(name, text)| (*name, text.as_str())).collect();
        let scratch = Scratch::new(&format!("sources-{manager}-{}", files.len()), &files);
        let extraction = extract(&scratch.0, json!({})).unwrap();
        drop(scratch);
        extraction
    });
    let comparison = projections_comparator_default::compare(&base, &head, &json!({})).unwrap();
    (base, head, comparison)
}

fn data<'a>(extraction: &'a Value, name: &str) -> &'a Value {
    &entity(extraction, &format!("package:{name}"))["data"]
}

/// The four ways a source changes, as every package manager's extraction records them: a host changed at the same
/// version, a host changed with a version, a registry package now from Git, and contents changed at the same version.
fn assert_source_changes(manager: &str, (base, head, comparison): (Value, Value, Value), public: &str) {
    let registry = |host: &str| json!({"kind":"registry","host":host});
    assert_eq!(data(&base, "@acme/widgets")["source"], registry(public), "{manager}");
    assert_eq!(data(&head, "@acme/widgets")["source"], registry(PRIVATE), "{manager}");
    assert_eq!(data(&head, "@acme/widgets")["version"], "1.0.0", "{manager}");
    assert_eq!(data(&head, "@acme/gadgets")["source"], registry(PRIVATE), "{manager}");
    assert_eq!(data(&head, "@acme/gadgets")["version"], "2.1.0", "{manager}");
    assert_eq!(data(&base, "debug")["source"]["kind"], "registry", "{manager}");
    assert_eq!(data(&head, "debug")["source"]["kind"], "git", "{manager}");
    assert!(
        data(&head, "debug")["source"]["host"].as_str().unwrap().ends_with("://github.com"),
        "{manager}"
    );
    assert_eq!(data(&base, "ms")["source"], data(&head, "ms")["source"], "{manager}");
    assert_eq!(data(&base, "ms")["version"], data(&head, "ms")["version"], "{manager}");
    let (old, new) = (&data(&base, "ms")["integrity"], &data(&head, "ms")["integrity"]);
    assert_eq!(old["algorithm"], new["algorithm"], "{manager}");
    assert_ne!(old["fingerprint"], new["fingerprint"], "{manager}");
    // Every one of them is a change, by the default comparator.
    let modified: BTreeSet<&str> = comparison["changes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|change| change["status"] == "modified")
        .filter_map(|change| change["id"].as_str())
        .collect();
    for name in ["@acme/widgets", "@acme/gadgets", "debug", "ms"] {
        assert!(
            modified.contains(format!("package:{name}").as_str()),
            "{manager}: {name} {comparison:#}"
        );
    }
    // Neither the lockfile's hashes, tarball paths nor any token reach the extraction (a Git range the manifest
    // declares is the declaration's own).
    let text = head.to_string();
    for (index, part) in ["SECRET", "Private==", "Republished", "/-/", ".tgz", "git+ssh"].iter().enumerate() {
        assert!(!text.contains(part), "{manager} keeps part {index}");
    }
}

#[test]
fn every_manager_records_where_each_package_came_from_and_a_change_of_source_or_contents() {
    let npm = |packages: &[Locked]| {
        vec![
            ("package.json", root_manifest(packages, "npm@10.0.0")),
            ("package-lock.json", npm_lock(packages)),
        ]
    };
    assert_source_changes(
        "npm",
        source_changes("npm", [npm(&SOURCES_BEFORE), npm(&SOURCES_AFTER)]),
        "https://registry.npmjs.org",
    );

    let classic = |packages: &[Locked]| {
        vec![
            ("package.json", root_manifest(packages, "yarn@1.22.22")),
            ("yarn.lock", yarn_classic_lock(packages)),
        ]
    };
    assert_source_changes(
        "yarn classic",
        source_changes("yarn-classic", [classic(&SOURCES_BEFORE), classic(&SOURCES_AFTER)]),
        "https://registry.npmjs.org",
    );

    let pnpm = |packages: &[Locked], npmrc: &str| {
        vec![
            ("package.json", root_manifest(packages, "pnpm@9.0.0")),
            ("pnpm-lock.yaml", pnpm_lock(packages)),
            (".npmrc", npmrc.to_owned()),
        ]
    };
    let private_scope = "@acme:registry=https://npm.example.net/\n//npm.example.net/:_authToken=SECRET_TOKEN\n";
    assert_source_changes(
        "pnpm",
        source_changes(
            "pnpm",
            [
                pnpm(&SOURCES_BEFORE, "auto-install-peers=true\n"),
                pnpm(&SOURCES_AFTER, private_scope),
            ],
        ),
        "https://registry.npmjs.org",
    );

    let berry = |packages: &[Locked], yarnrc: &str| {
        vec![
            ("package.json", root_manifest(packages, "yarn@4.5.0")),
            ("yarn.lock", berry_lock(packages)),
            (".yarnrc.yml", yarnrc.to_owned()),
        ]
    };
    let private_scope = "npmScopes:\n  acme:\n    npmRegistryServer: \"https://npm.example.net\"\n    npmAuthToken: SECRET_TOKEN\n";
    assert_source_changes(
        "yarn berry",
        source_changes(
            "yarn-berry",
            [
                berry(&SOURCES_BEFORE, "nodeLinker: node-modules\n"),
                berry(&SOURCES_AFTER, private_scope),
            ],
        ),
        "https://registry.yarnpkg.com",
    );

    let bun = |packages: &[Locked]| {
        vec![
            ("package.json", root_manifest(packages, "bun@1.2.23")),
            ("bun.lock", bun_lock(packages)),
        ]
    };
    assert_source_changes(
        "bun",
        source_changes("bun", [bun(&SOURCES_BEFORE), bun(&SOURCES_AFTER)]),
        "https://registry.npmjs.org",
    );
}

#[test]
fn a_registry_configured_for_every_package_moves_every_package_s_host() {
    // pnpm and Yarn Berry never record a registry package's URL: the configuration names the registry.
    let files = |npmrc: &str| {
        vec![
            ("package.json", root_manifest(&SOURCES_BEFORE, "pnpm@9.0.0")),
            ("pnpm-lock.yaml", pnpm_lock(&SOURCES_BEFORE)),
            (".npmrc", npmrc.to_owned()),
        ]
    };
    let (base, head, comparison) = source_changes(
        "pnpm-default",
        [files(""), files("registry=https://ci:SECRET@mirror.example.net/npm/\n")],
    );
    for name in ["@acme/widgets", "ms"] {
        assert_eq!(data(&base, name)["source"]["host"], "https://registry.npmjs.org");
        assert_eq!(data(&head, name)["source"]["host"], "https://mirror.example.net");
    }
    assert!(!head.to_string().contains("SECRET"));
    assert_eq!(comparison["changes"].as_array().unwrap().len(), 4, "{comparison:#}");
}

#[test]
fn a_source_change_to_a_second_installed_copy_shows() {
    // npm installs ms 2.1.3 twice: at the top level and nested under debug, each with its own `resolved`.
    let lock = |nested: &str, integrity: &str| {
        json!({"lockfileVersion":3,"packages":{
            "":{"name":"app","dependencies":{"debug":"^4.3.4","ms":"2.1.3"}},
            "node_modules/debug":{"version":"4.3.4","resolved":"https://registry.npmjs.org/debug/-/debug-4.3.4.tgz",
                "integrity":"sha512-debug==","dependencies":{"ms":"2.1.3"}},
            "node_modules/debug/node_modules/ms":{"version":"2.1.3","resolved":nested,"integrity":integrity},
            "node_modules/ms":{"version":"2.1.3","resolved":"https://registry.npmjs.org/ms/-/ms-2.1.3.tgz","integrity":"sha512-ms=="}
        }})
        .to_string()
    };
    let manifest = r#"{"name":"app","dependencies":{"debug":"^4.3.4","ms":"2.1.3"}}"#.to_owned();
    let files = |nested: &str, integrity: &str| vec![("package.json", manifest.clone()), ("package-lock.json", lock(nested, integrity))];
    let public = "https://registry.npmjs.org/ms/-/ms-2.1.3.tgz";
    let (base, head, comparison) = source_changes(
        "npm-copies",
        [
            files(public, "sha512-ms=="),
            files("https://npm.example.net/ms/-/ms-2.1.3.tgz", "sha512-msPrivate=="),
        ],
    );
    assert_eq!(data(&base, "ms").get("sources"), None);
    // In the parsed lockfile's key order: npm's nested copy's install path sorts first.
    assert_eq!(
        data(&head, "ms")["sources"],
        json!([{"kind":"registry","host":PRIVATE},{"kind":"registry","host":"https://registry.npmjs.org"}])
    );
    assert_ne!(data(&base, "ms")["integrity"], data(&head, "ms")["integrity"]);
    assert!(comparison.to_string().contains(r#""id":"package:ms""#), "{comparison:#}");
    // Contents changed in the second copy alone change the package's fingerprint too.
    let (base, head, _) = source_changes(
        "npm-copies-contents",
        [files(public, "sha512-ms=="), files(public, "sha512-other==")],
    );
    assert_eq!(data(&head, "ms").get("sources"), None);
    assert_ne!(data(&base, "ms")["integrity"], data(&head, "ms")["integrity"]);
}

#[test]
fn npm_fetches_public_registry_urls_from_the_registry_npmrc_configures() {
    let files = |npmrc: &str| {
        vec![
            ("package.json", root_manifest(&SOURCES_BEFORE, "npm@10.0.0")),
            ("package-lock.json", npm_lock(&SOURCES_BEFORE)),
            (".npmrc", npmrc.to_owned()),
        ]
    };
    // The lockfile is unchanged, but npm now fetches every registry.npmjs.org URL from the mirror.
    let (base, head, _) = source_changes("npm-mirror", [files(""), files("registry=https://mirror.example.net/\n")]);
    assert_eq!(data(&base, "ms")["source"]["host"], "https://registry.npmjs.org");
    assert_eq!(data(&head, "ms")["source"]["host"], "https://mirror.example.net");
    let (_, pinned, _) = source_changes(
        "npm-mirror-never",
        [
            files(""),
            files("registry=https://mirror.example.net/\nreplace-registry-host=never\n"),
        ],
    );
    assert_eq!(data(&pinned, "ms")["source"]["host"], "https://registry.npmjs.org");
}

#[test]
fn a_registry_route_in_pnpm_workspace_yaml_moves_its_scope_s_host() {
    let files = |workspace: &str| {
        vec![
            ("package.json", root_manifest(&SOURCES_BEFORE, "pnpm@10.0.0")),
            ("pnpm-lock.yaml", pnpm_lock(&SOURCES_BEFORE)),
            ("pnpm-workspace.yaml", workspace.to_owned()),
        ]
    };
    let routed = "packages: []\nregistries:\n  https://npm.example.net/:\n    scopes: ['@acme']\n";
    let (base, head, _) = source_changes("pnpm-routes", [files("packages: []\n"), files(routed)]);
    assert_eq!(data(&base, "@acme/widgets")["source"]["host"], "https://registry.npmjs.org");
    assert_eq!(data(&head, "@acme/widgets")["source"]["host"], PRIVATE);
    assert_eq!(data(&head, "ms")["source"]["host"], "https://registry.npmjs.org");
}

#[test]
fn each_installed_copy_keeps_its_id_when_an_unrelated_dependent_is_removed() {
    // @babel/core 8.1.0 is hoisted to the root; tool-a and tool-b each nest 7.29.7. Removing plugin-x, one of the
    // hoisted copy's dependents, leaves both copies' lockfile entries as they were, so neither changes its ID.
    let extraction = |name: &str, plugins: &[&str]| {
        let mut root = json!({"@babel/core":"^8.0.0","tool-a":"^1.0.0","tool-b":"^1.0.0"});
        let mut packages = json!({
            "node_modules/@babel/core": {"version":"8.1.0"},
            "node_modules/tool-a": {"version":"1.0.0","dependencies":{"@babel/core":"^7.0.0"}},
            "node_modules/tool-a/node_modules/@babel/core": {"version":"7.29.7"},
            "node_modules/tool-b": {"version":"1.0.0","dependencies":{"@babel/core":"^7.0.0"}},
            "node_modules/tool-b/node_modules/@babel/core": {"version":"7.29.7"},
        });
        for plugin in plugins {
            root[plugin] = json!("^1.0.0");
            packages[format!("node_modules/{plugin}")] = json!({"version":"1.0.0","dependencies":{"@babel/core":"^8.0.0"}});
        }
        packages[""] = json!({"name":"app","dependencies":root});
        let manifest = json!({"name":"app","dependencies":root}).to_string();
        let lockfile = json!({"name":"app","lockfileVersion":3,"requires":true,"packages":packages}).to_string();
        let scratch = Scratch::new(name, &[("package.json", &manifest), ("package-lock.json", &lockfile)]);
        extract(&scratch.0, json!({})).unwrap()
    };
    for extraction in [
        extraction("rekey-before", &["plugin-x", "plugin-y"]),
        extraction("rekey-after", &["plugin-y"]),
    ] {
        assert_eq!(entity(&extraction, "package:@babel/core")["data"]["version"], "8.1.0");
        assert_eq!(entity(&extraction, "package:@babel/core@7")["data"]["version"], "7.29.7");
    }
}

/// A workspace whose root declares the tools and `plugins` named, and `@babel/core` ^8 (8.1.0) when `declared`, locked
/// by `manager`: tool-a and tool-b depend on `@babel/core` ^7 (7.29.7), and each plugin on ^8.
fn babel_workspace(manager: &str, plugins: &[&str], declared: bool) -> Value {
    let tools = ["tool-a", "tool-b"];
    let mut root = if declared { json!({"@babel/core":"^8.0.0"}) } else { json!({}) };
    for name in tools.iter().chain(plugins) {
        root[name] = json!("^1.0.0");
    }
    let manifest = json!({"name":"app","version":"1.0.0","dependencies":root}).to_string();
    let babel = |name: &str| {
        if tools.contains(&name) {
            ("^7.0.0", "7.29.7")
        } else {
            ("^8.0.0", "8.1.0")
        }
    };
    let (file, lockfile) = match manager {
        "pnpm" => {
            let mut text = "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n".to_owned();
            if declared {
                text += "      '@babel/core':\n        specifier: ^8.0.0\n        version: 8.1.0\n";
            }
            for name in tools.iter().chain(plugins) {
                text += &format!("      {name}:\n        specifier: ^1.0.0\n        version: 1.0.0\n");
            }
            text += "\npackages:\n\n  '@babel/core@7.29.7':\n    resolution: {integrity: sha512-seven==}\n\n  '@babel/core@8.1.0':\n    resolution: {integrity: sha512-eight==}\n\n";
            for name in tools.iter().chain(plugins) {
                text += &format!("  {name}@1.0.0:\n    resolution: {{integrity: sha512-{name}==}}\n\n");
            }
            text += "snapshots:\n\n  '@babel/core@7.29.7': {}\n\n  '@babel/core@8.1.0': {}\n\n";
            for name in tools.iter().chain(plugins) {
                text += &format!("  {name}@1.0.0:\n    dependencies:\n      '@babel/core': {}\n\n", babel(name).1);
            }
            ("pnpm-lock.yaml", text)
        }
        "yarn-classic" => {
            let mut text = "# yarn lockfile v1\n\n".to_owned();
            for (range, version) in [("^7.0.0", "7.29.7"), ("^8.0.0", "8.1.0")] {
                text += &format!(
                    "\n\"@babel/core@{range}\":\n  version \"{version}\"\n  resolved \"https://registry.yarnpkg.com/@babel/core/-/core-{version}.tgz\"\n"
                );
            }
            for name in tools.iter().chain(plugins) {
                text += &format!(
                    "\n{name}@^1.0.0:\n  version \"1.0.0\"\n  resolved \"https://registry.yarnpkg.com/{name}/-/{name}-1.0.0.tgz\"\n  dependencies:\n    \"@babel/core\" \"{}\"\n",
                    babel(name).0
                );
            }
            ("yarn.lock", text)
        }
        _ => {
            let mut text = "__metadata:\n  version: 8\n  cacheKey: 10c0\n\n\"app@workspace:.\":\n  version: 0.0.0-use.local\n  resolution: \"app@workspace:.\"\n  dependencies:\n".to_owned();
            if declared {
                text += "    \"@babel/core\": \"npm:^8.0.0\"\n";
            }
            for name in tools.iter().chain(plugins) {
                text += &format!("    {name}: \"npm:^1.0.0\"\n");
            }
            text += "  languageName: unknown\n  linkType: soft\n";
            for (range, version) in [("^7.0.0", "7.29.7"), ("^8.0.0", "8.1.0")] {
                text += &format!(
                    "\n\"@babel/core@npm:{range}\":\n  version: {version}\n  resolution: \"@babel/core@npm:{version}\"\n  languageName: node\n  linkType: hard\n"
                );
            }
            for name in tools.iter().chain(plugins) {
                text += &format!(
                    "\n\"{name}@npm:^1.0.0\":\n  version: 1.0.0\n  resolution: \"{name}@npm:1.0.0\"\n  dependencies:\n    \"@babel/core\": \"npm:{}\"\n  languageName: node\n  linkType: hard\n",
                    babel(name).0
                );
            }
            ("yarn.lock", text)
        }
    };
    let scratch = Scratch::new(
        &format!("direct-{manager}-{}-{declared}", plugins.len()),
        &[("package.json", &manifest), (file, &lockfile)],
    );
    extract(&scratch.0, json!({})).unwrap()
}

#[test]
fn without_hoisting_the_copy_the_workspace_declares_keeps_its_id_when_an_unrelated_dependent_is_removed() {
    // pnpm and Yarn record no hoisting. The root declares @babel/core 8.1.0, and tool-a and tool-b depend on 7.29.7.
    // Removing plugin-x, one of 8.1.0's dependents, leaves the copies tied on dependents, but the copy the root
    // declares keeps the plain ID.
    for manager in ["pnpm", "yarn-classic", "yarn-berry"] {
        for plugins in [&["plugin-x", "plugin-y"][..], &["plugin-y"]] {
            let extraction = babel_workspace(manager, plugins, true);
            assert_eq!(extraction["metadata"]["packageManager"], manager);
            assert_eq!(
                entity(&extraction, "package:@babel/core")["data"]["version"],
                "8.1.0",
                "{manager} {plugins:?}"
            );
            assert_eq!(
                entity(&extraction, "package:@babel/core@7")["data"]["version"],
                "7.29.7",
                "{manager} {plugins:?}"
            );
        }
    }
}

#[test]
fn without_hoisting_a_copy_the_workspace_doesn_t_declare_keeps_its_id_while_the_installed_versions_stay_the_same() {
    // pnpm and Yarn record no hoisting, and the root declares no @babel/core: plugins depend on 8.1.0 and tool-a and
    // tool-b on 7.29.7. Removing plugin-x and plugin-z leaves fewer dependents on 8.1.0 than on 7.29.7, but both
    // versions are still installed, so neither copy changes its ID.
    for manager in ["pnpm", "yarn-classic", "yarn-berry"] {
        for plugins in [&["plugin-x", "plugin-y", "plugin-z"][..], &["plugin-y"]] {
            let extraction = babel_workspace(manager, plugins, false);
            assert_eq!(extraction["metadata"]["packageManager"], manager);
            assert_eq!(
                entity(&extraction, "package:@babel/core")["data"]["version"],
                "7.29.7",
                "{manager} {plugins:?}"
            );
            assert_eq!(
                entity(&extraction, "package:@babel/core@8")["data"]["version"],
                "8.1.0",
                "{manager} {plugins:?}"
            );
        }
    }
}
