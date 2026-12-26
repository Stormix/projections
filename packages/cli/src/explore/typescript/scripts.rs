//! The build needs of a script Node runs as it is, such as an MCP server's entry point: what it loads, followed through
//! the committed files its imports reach as Node resolves them, by the build need rule
//! ([`super::imports::needed`]) the application proposals share ([`super::builds`]).

use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use super::builds::INSTALLED;
use super::imports::{MOST_READ, environment_file};
use super::reader::Reader;
use super::runtime::Mode;
use super::tsconfig;

mod resolution;

use resolution::{Packages, loaded, module_path, own_targets, package_directory, under};

/// Path segments and file name endings of tests, which an application never loads.
const TESTS: [&str; 4] = ["test", "tests", "__tests__", "e2e"];
const TEST_SUFFIXES: [&str; 2] = [".spec.", ".test."];

/// The largest source or manifest read for what it imports, in bytes: discovery runs untrusted, so a file past it, a
/// link or anything but a regular file is never read ([`crate::explore::files::whole`]).
const MOST_SOURCE: u64 = 4 * 1024 * 1024;

/// `file` of `project` whole, unless it is past [`MOST_SOURCE`], a link or not a regular file.
fn read(project: &Path, file: &str) -> Option<String> {
    crate::explore::files::whole(project, file, MOST_SOURCE)
}

/// Whether `file` is a test ([`TESTS`], [`TEST_SUFFIXES`]), which an application never loads.
pub(in crate::explore) fn test_source(file: &str) -> bool {
    let name = file.rsplit('/').next().unwrap_or(file);
    TEST_SUFFIXES.iter().any(|suffix| name.contains(suffix)) || file.split('/').any(|segment| TESTS.contains(&segment))
}

/// A relative import that reaches no committed file: build output, or a file nobody committed.
struct MissingImport {
    /// The committed file that imports it.
    importer: String,
    /// What it imports, project-relative.
    path: String,
    /// Whether the working tree has it, built there only.
    local: bool,
    /// The directory of the package that holds it (its nearest manifest's), whose build writes it.
    package: String,
}

/// The build needs of the project's `script` that Node runs as it is (an MCP server's `bin`), of the project at
/// `project` whose files (relative to it) are `files`, `tracked` listing every committed file: for each package it
/// reaches, the first relative import that, from `script` through the committed files its imports reach, reaches no
/// committed file (that package's build output, which a build writes and `.gitignore` leaves out), and each of the repository's packages what each reached
/// package loads needs built first ([`super::imports::needed`], as Node resolves them, by that package's own
/// dependencies). Once a package's build output is missing, what that output loads is unknown, so the bare imports of
/// that package's committed sources stand for it. None for that package when a declared prepare step builds it in each
/// revision's workspace. `remaps` is whether a TypeScript loader runs the script (`--import tsx`), which resolves an
/// import of a source's output (`./x.js`) to the source (`x.ts`); without one, Node loads what an import names.
/// `conditions` are those the command adds (`--conditions=development`), which `exports` resolve with.
pub(in crate::explore) fn unbuilt_script(
    project: &Path,
    files: &[String],
    tracked: &[String],
    script: &str,
    node: (bool, &[String]),
) -> Vec<Value> {
    let conditions = node.1;
    let listed: BTreeSet<&str> = tracked.iter().map(String::as_str).collect();
    let mut packages = Packages::new(project, &listed);
    let Traversal { missing, mut imports } = follow(project, &listed, script, &mut packages, node);
    let mut needs = Vec::new();
    let steps = if missing.is_empty() {
        Vec::new()
    } else {
        super::prepare::steps(project)
    };
    // Each reached package whose build output is missing, on its own: its sources, its prepare step and its need.
    for (directory, missing) in &missing {
        let package = packages.of(directory);
        let mode = package.declared.unwrap_or(Mode::Require);
        let name = package.manifest["name"].as_str().unwrap_or_default().to_owned();
        // The package's own sources: those whose nearest manifest is its, never a nested package's.
        let sources = tracked
            .iter()
            .filter(|file| package_directory(&listed, file) == *directory)
            .filter(|file| !file.split('/').any(|segment| segment == INSTALLED) && !test_source(file))
            .filter(|file| Reader::Node(mode).reads(file))
            .take(MOST_READ);
        for file in sources {
            if let Some(text) = read(project, file) {
                let mode = packages.mode(file, Some(&text));
                add_imports(imports.entry(directory.clone()).or_insert_with(readers), mode, &text);
            }
        }
        if !steps.iter().any(|step| super::prepare::builds(step, &name, directory)) {
            needs.push(missing_need(script, missing));
        }
    }
    let manifests: Vec<&String> = files
        .iter()
        .filter(|file| file.rsplit('/').next() == Some("package.json"))
        .collect();
    let workspace = super::imports::workspace_packages(project, &manifests);
    let config = tsconfig::Tsconfig::default();
    let mut needed: Vec<super::imports::Need> = Vec::new();
    for (directory, readers) in &imports {
        let manifest = packages.of(directory).manifest.clone();
        for (reader, imported) in readers {
            for need in super::imports::needed(
                project,
                &listed,
                &workspace,
                &manifest,
                &config,
                imported,
                super::imports::Reading {
                    reader: *reader,
                    conditions,
                },
            ) {
                if !needed.iter().any(|known| known.name() == need.name()) {
                    needed.push(need);
                }
            }
        }
    }
    needs.extend(super::imports::unbuilt_for_node(needed));
    needs
}

/// What a script reaches: each reached package's first relative import that reaches no committed file, and its bare
/// imports, by the package's directory and the module system each is loaded in.
struct Traversal {
    missing: BTreeMap<String, MissingImport>,
    imports: BTreeMap<String, Vec<(Reader, Vec<String>)>>,
}

/// A package's bare imports, empty, by the module system they are loaded in.
fn readers() -> Vec<(Reader, Vec<String>)> {
    [Mode::Require, Mode::Import].map(|mode| (Reader::Node(mode), Vec::new())).into()
}

/// Each reached package's first relative import (or import of itself by name) that, from `script` through the
/// committed files its imports reach (each in its own module system and package, [`Packages`]), reaches no committed file, with each
/// reached package's bare imports. A TypeScript source's import of its output is resolved to the source only with a
/// loader that `remaps` it.
fn follow(project: &Path, listed: &BTreeSet<&str>, script: &str, packages: &mut Packages, node: (bool, &[String])) -> Traversal {
    let (remaps, conditions) = node;
    let mut queue = vec![script.to_owned()];
    let mut seen: BTreeSet<String> = queue.iter().cloned().collect();
    let mut traversal = Traversal {
        missing: BTreeMap::new(),
        imports: BTreeMap::new(),
    };
    let mut count = 0;
    while let Some(file) = queue.pop() {
        count += 1;
        if count > MOST_READ {
            break;
        }
        let Some(text) = read(project, &file) else {
            continue;
        };
        let mode = packages.mode(&file, Some(&text));
        let directory = package_directory(listed, &file);
        for (specifier, loaded_as) in Reader::loads(mode, &text) {
            let candidates = if relative(&specifier) {
                let Some(specifier) = module_path(&specifier, loaded_as) else {
                    continue;
                };
                let Some(path) = tsconfig::join(tsconfig::parent(&file), &specifier) else {
                    continue;
                };
                let remapped = remaps && tsconfig::source(&file);
                // An ES module's import names its file exactly; only CommonJS (and a TypeScript loader) probe.
                if loaded_as == Mode::Import && !remapped {
                    vec![path]
                } else {
                    loaded(project, listed, &path, remapped)
                }
            } else if let Some(targets) = packages
                .of(&directory)
                .own
                .as_ref()
                .and_then(|(name, runtime)| own_targets(name, runtime, &specifier, loaded_as, conditions))
            {
                targets
            } else {
                add_import(
                    traversal.imports.entry(directory.clone()).or_insert_with(readers),
                    specifier,
                    loaded_as,
                );
                continue;
            };
            match candidates.iter().find(|candidate| listed.contains(candidate.as_str())) {
                Some(found) => {
                    // CommonJS loads a file without an extension as JavaScript too.
                    let loads = Reader::Node(mode).reads(found) || !found.rsplit('/').next().unwrap_or(found).contains('.');
                    if loads && seen.insert(found.clone()) {
                        queue.push(found.clone());
                    }
                }
                None => {
                    // The output is the package's that holds it (`../shared/dist`), whose build writes it.
                    let Some(path) = candidates.first() else { continue };
                    // A directory with its own committed manifest (`./impl`) is that package.
                    let owner = if listed.contains(under(path, "package.json").as_str()) {
                        path.clone()
                    } else {
                        package_directory(listed, path)
                    };
                    if let std::collections::btree_map::Entry::Vacant(slot) = traversal.missing.entry(owner.clone()) {
                        let local = candidates.iter().any(|candidate| project.join(candidate).is_file());
                        slot.insert(MissingImport {
                            importer: file.clone(),
                            path: path.clone(),
                            local,
                            package: owner,
                        });
                    }
                }
            }
        }
    }
    traversal
}

/// Whether `specifier` is relative, as Node reads it: `./x`, `../x`, or `.` or `..` themselves.
fn relative(specifier: &str) -> bool {
    matches!(specifier, "." | "..") || specifier.starts_with("./") || specifier.starts_with("../")
}

/// Adds what a source loads in `mode` (its own module system) of `text` to `imports`: each bare specifier
/// ([`add_import`]), with the module system it is loaded in.
fn add_imports(imports: &mut [(Reader, Vec<String>)], mode: Mode, text: &str) {
    for (specifier, loaded_as) in Reader::loads(mode, text) {
        add_import(imports, specifier, loaded_as);
    }
}

/// Adds `specifier`, loaded in `mode`, to `imports` when it is bare (`@acme/core`, not `./x`, `/x` or `node:fs`).
fn add_import(imports: &mut [(Reader, Vec<String>)], specifier: String, mode: Mode) {
    if specifier.starts_with(['.', '/']) || specifier.contains(':') {
        return;
    }
    if let Some((_, specifiers)) = imports.iter_mut().find(|(known, _)| *known == Reader::Node(mode)) {
        specifiers.push(specifier);
    }
}

/// The need of a script whose package's build output isn't committed: what imports what, and the prepare step to
/// declare.
fn missing_need(script: &str, missing: &MissingImport) -> Value {
    let MissingImport {
        importer,
        path,
        local,
        package: directory,
    } = missing;
    let imports = if importer == script {
        format!("its entry point {script} imports {path}")
    } else {
        format!("its entry point {script} reaches {importer}, which imports {path}")
    };
    let built = if *local { ", built only in this working tree" } else { "" };
    let package = if directory.is_empty() { "the project" } else { directory };
    json!({"kind": "build", "message": format!(
        "{imports}, which isn't committed (build output{built}): every revision a sweep or comparison reads needs {package} built first, so declare a prepare step that builds it in {}, which runs in each revision's workspace (with --trust)",
        environment_file()
    )})
}

#[cfg(test)]
mod tests {
    use super::unbuilt_script;

    /// A workspace whose MCP server's `bin` imports its package's build output, whose sources import a workspace
    /// package's generated JSON and another's `dist`, none of it committed; and the committed files, as Git lists them.
    fn workspace() -> (tempfile::TempDir, Vec<String>) {
        let root = tempfile::tempdir().unwrap();
        let files = [
            ("package.json", r#"{"name": "acme", "private": true, "workspaces": ["packages/*"]}"#),
            (
                "packages/mcp/package.json",
                r#"{"name": "@acme/mcp", "type": "module", "bin": {"mcp": "bin/mcp.js"}, "dependencies": {"@modelcontextprotocol/sdk": "^1", "@acme/react": "*", "@acme/docs": "*", "zod": "^4"}}"#,
            ),
            ("packages/mcp/bin/mcp.js", "#!/usr/bin/env node\nimport '../dist/stdio.js'\n"),
            (
                "packages/mcp/src/stdio.ts",
                "import components from '@acme/react/generated/components.json' with {type: 'json'}\nimport {docs} from '@acme/docs'\nimport {z} from 'zod'\n",
            ),
            ("packages/mcp/src/stdio.test.ts", "import {render} from '@acme/testing'\n"),
            (
                "packages/react/package.json",
                r#"{"name": "@acme/react", "exports": {".": "./dist/index.js", "./generated/components.json": "./generated/components.json"}}"#,
            ),
            ("packages/docs/package.json", r#"{"name": "@acme/docs", "main": "dist/index.js"}"#),
            (
                "packages/testing/package.json",
                r#"{"name": "@acme/testing", "main": "dist/index.js"}"#,
            ),
        ];
        for (path, text) in files {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let tracked = files.map(|(path, _)| path.to_owned()).to_vec();
        (root, tracked)
    }

    fn messages(root: &tempfile::TempDir, tracked: &[String], script: &str) -> Vec<String> {
        unbuilt_script(root.path(), tracked, tracked, script, (false, &[]))
            .iter()
            .inspect(|need| assert_eq!(need["kind"], "build"))
            .map(|need| need["message"].as_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn a_script_that_imports_build_output_needs_its_package_and_what_it_loads_built() {
        let (root, tracked) = workspace();
        let found = messages(&root, &tracked, "packages/mcp/bin/mcp.js");
        assert_eq!(found.len(), 3, "{found:#?}");
        assert_eq!(
            found[0],
            "its entry point packages/mcp/bin/mcp.js imports packages/mcp/dist/stdio.js, which isn't committed (build output): every revision a sweep or comparison reads needs packages/mcp built first, so declare a prepare step that builds it in .github/projections/environment.json, which runs in each revision's workspace (with --trust)"
        );
        assert!(found[1].starts_with("its sources import @acme/docs, a package of this repository whose entry point isn't committed (packages/docs/dist/index.js is build output)"), "{}", found[1]);
        assert!(found[2].starts_with("its sources import @acme/react, a package of this repository whose entry point isn't committed (packages/react/generated/components.json is build output)"), "{}", found[2]);
        // Node reads no tsconfig `paths`, so mapping a package to its sources isn't offered; a test's imports don't load.
        assert!(
            found
                .iter()
                .all(|message| !message.contains("compilerOptions.paths") && !message.contains("@acme/testing"))
        );

        // Built in the working tree only, it is still missing at every other revision.
        let built = root.path().join("packages/mcp/dist/stdio.js");
        std::fs::create_dir_all(built.parent().unwrap()).unwrap();
        std::fs::write(&built, "export {}\n").unwrap();
        assert!(messages(&root, &tracked, "packages/mcp/bin/mcp.js")[0].contains("(build output, built only in this working tree)"));

        // A declared prepare step that builds the server's package meets its own need, not the others'.
        let environment = root.path().join(".github/projections/environment.json");
        std::fs::create_dir_all(environment.parent().unwrap()).unwrap();
        std::fs::write(
            environment,
            r#"{"format": "projections.environment", "version": 0, "prepare": [{"id": "build", "run": ["npm", "run", "build", "--workspace=@acme/mcp"], "key": ["package-lock.json"]}]}"#,
        )
        .unwrap();
        let found = messages(&root, &tracked, "packages/mcp/bin/mcp.js");
        assert_eq!(found.len(), 2, "{found:#?}");
        assert!(found.iter().all(|message| message.starts_with("its sources import @acme/")));
    }

    #[test]
    fn node_resolves_an_es_module_s_query_and_a_directory_s_main() {
        let (root, mut tracked) = workspace();
        // An ES module's query names the same file, which isn't committed.
        std::fs::write(root.path().join("packages/mcp/bin/mcp.js"), "import '../dist/stdio.js?v=1'\n").unwrap();
        let found = messages(&root, &tracked, "packages/mcp/bin/mcp.js");
        assert!(
            found[0].starts_with("its entry point packages/mcp/bin/mcp.js imports packages/mcp/dist/stdio.js,"),
            "{found:#?}"
        );
        // A CommonJS directory import loads the entry point its committed manifest names.
        let write = |file: &str, text: &str| {
            let path = root.path().join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write("servers/notes/package.json", r#"{"name": "notes"}"#);
        write("servers/notes/server.cjs", "require('./impl')\n");
        write("servers/notes/impl/package.json", r#"{"main": "server.cjs"}"#);
        write("servers/notes/impl/server.cjs", "module.exports = {}\n");
        tracked.extend(
            [
                "servers/notes/package.json",
                "servers/notes/server.cjs",
                "servers/notes/impl/package.json",
                "servers/notes/impl/server.cjs",
            ]
            .map(str::to_owned),
        );
        assert_eq!(messages(&root, &tracked, "servers/notes/server.cjs"), Vec::<String>::new());
        // A `main` that names a directory loads that directory's index.
        write("servers/notes/impl/package.json", r#"{"main": "lib"}"#);
        write("servers/notes/impl/lib/index.js", "module.exports = {}\n");
        tracked.push("servers/notes/impl/lib/index.js".to_owned());
        assert_eq!(messages(&root, &tracked, "servers/notes/server.cjs"), Vec::<String>::new());
        // CommonJS's `import()` loads an ES module: its query names the same file, and a package resolves with `import`.
        write(
            "servers/notes/package.json",
            r#"{"name": "notes", "dependencies": {"@acme/dual": "*"}}"#,
        );
        write("servers/notes/server.cjs", "import('./bridge.mjs?v=1')\nimport('@acme/dual')\n");
        write(
            "packages/dual/package.json",
            r#"{"name": "@acme/dual", "exports": {"require": "./index.cjs", "import": "./dist/index.mjs"}}"#,
        );
        write("packages/dual/index.cjs", "module.exports = {}\n");
        tracked.extend(["packages/dual/package.json", "packages/dual/index.cjs"].map(str::to_owned));
        let found = messages(&root, &tracked, "servers/notes/server.cjs");
        assert!(
            found[0].starts_with("its entry point servers/notes/server.cjs imports servers/notes/bridge.mjs,"),
            "{found:#?}"
        );
        assert!(found[1].starts_with("its sources import @acme/dual, a package of this repository whose entry point isn't committed (packages/dual/dist/index.mjs"), "{found:#?}");
    }

    #[cfg(unix)]
    #[test]
    fn a_link_or_device_is_never_read() {
        let (root, mut tracked) = workspace();
        // Nor is a workspace package's manifest that is one.
        std::fs::create_dir_all(root.path().join("packages/zero")).unwrap();
        std::os::unix::fs::symlink("/dev/zero", root.path().join("packages/zero/package.json")).unwrap();
        tracked.push("packages/zero/package.json".to_owned());
        // Discovery runs untrusted: a committed link to a device that never ends is refused, not read.
        std::os::unix::fs::symlink("/dev/zero", root.path().join("packages/mcp/src/zero.ts")).unwrap();
        std::os::unix::fs::symlink("/dev/zero", root.path().join("packages/mcp/bin/zero.js")).unwrap();
        tracked.extend(["packages/mcp/src/zero.ts", "packages/mcp/bin/zero.js"].map(str::to_owned));
        assert_eq!(messages(&root, &tracked, "packages/mcp/bin/mcp.js").len(), 3);
        assert_eq!(messages(&root, &tracked, "packages/mcp/bin/zero.js"), Vec::<String>::new());
    }

    #[test]
    fn a_script_whose_imports_are_committed_needs_nothing() {
        let (root, mut tracked) = workspace();
        std::fs::write(
            root.path().join("packages/mcp/bin/server.js"),
            "import {serve} from '../lib/serve.js'\n",
        )
        .unwrap();
        std::fs::create_dir_all(root.path().join("packages/mcp/lib")).unwrap();
        std::fs::write(
            root.path().join("packages/mcp/lib/serve.js"),
            "import {z} from 'zod'\nimport './options.js'\n",
        )
        .unwrap();
        std::fs::write(root.path().join("packages/mcp/lib/options.js"), "export const options = {}\n").unwrap();
        tracked.extend(
            [
                "packages/mcp/bin/server.js",
                "packages/mcp/lib/serve.js",
                "packages/mcp/lib/options.js",
            ]
            .map(str::to_owned),
        );
        assert_eq!(messages(&root, &tracked, "packages/mcp/bin/server.js"), Vec::<String>::new());
        // Reached through a committed file, the importer is named.
        std::fs::write(
            root.path().join("packages/mcp/lib/options.js"),
            "export * from '../generated/options.js'\n",
        )
        .unwrap();
        let found = messages(&root, &tracked, "packages/mcp/bin/server.js");
        assert!(
            found[0].starts_with("its entry point packages/mcp/bin/server.js reaches packages/mcp/lib/options.js, which imports packages/mcp/generated/options.js, which isn't committed"),
            "{found:#?}"
        );
    }

    /// The first need's message for `script`, once `files` are written and committed beside the workspace's.
    fn first(files: &[(&str, &str)], script: &str) -> Option<String> {
        all(files, script, false).into_iter().next()
    }

    /// Every need's message for `script`, once `files` are written and committed beside the workspace's, run through a
    /// TypeScript loader that `remaps` an import of a source's output to it, or not.
    fn all(files: &[(&str, &str)], script: &str, remaps: bool) -> Vec<String> {
        let (root, mut tracked) = workspace();
        for (path, text) in files {
            let path_buf = root.path().join(path);
            std::fs::create_dir_all(path_buf.parent().unwrap()).unwrap();
            std::fs::write(path_buf, text).unwrap();
            if !tracked.contains(&(*path).to_owned()) {
                tracked.push((*path).to_owned());
            }
        }
        unbuilt_script(root.path(), &tracked, &tracked, script, (remaps, &[]))
            .iter()
            .map(|need| need["message"].as_str().unwrap().to_owned())
            .collect()
    }

    #[test]
    fn an_es_module_s_import_names_its_file_exactly_as_a_url_does() {
        // No extension is probed: Node fails with ERR_MODULE_NOT_FOUND.
        let found = first(
            &[
                ("packages/mcp/bin/server.js", "import './options'\n"),
                ("packages/mcp/bin/options.js", "export {}\n"),
            ],
            "packages/mcp/bin/server.js",
        )
        .unwrap();
        assert!(
            found.starts_with("its entry point packages/mcp/bin/server.js imports packages/mcp/bin/options,"),
            "{found}"
        );
        // Percent-encoded bytes are the file's name.
        let found = first(
            &[
                ("packages/mcp/bin/server.js", "import './a%20b.js'\n"),
                ("packages/mcp/bin/a b.js", "export {}\n"),
            ],
            "packages/mcp/bin/server.js",
        );
        assert!(!found.as_deref().is_some_and(|found| found.contains("a%20b")), "{found:?}");
    }

    #[test]
    fn each_reached_file_loads_in_its_own_package_s_module_system() {
        // A CommonJS entry imports an ES module of a package of its own, whose static import, query and all, loads.
        let found = first(
            &[
                ("packages/mcp/cjs/package.json", r#"{"type": "commonjs"}"#),
                ("packages/mcp/cjs/entry.js", "import('../esm/bridge.js')\n"),
                ("packages/mcp/esm/package.json", r#"{"type": "module"}"#),
                ("packages/mcp/esm/bridge.js", "import './dist/stdio.js?v=1'\n"),
            ],
            "packages/mcp/cjs/entry.js",
        )
        .unwrap();
        assert!(
            found.contains("reaches packages/mcp/esm/bridge.js, which imports packages/mcp/esm/dist/stdio.js,"),
            "{found}"
        );
    }

    #[test]
    fn an_import_of_its_own_package_by_name_resolves_through_its_exports() {
        let manifest =
            r#"{"name": "@acme/mcp", "type": "module", "exports": {"./stdio": "./dist/stdio.js"}, "dependencies": {"zod": "^4"}}"#;
        let found = first(
            &[
                ("packages/mcp/package.json", manifest),
                ("packages/mcp/bin/self.js", "import '@acme/mcp/stdio'\n"),
            ],
            "packages/mcp/bin/self.js",
        )
        .unwrap();
        assert!(
            found.starts_with("its entry point packages/mcp/bin/self.js imports packages/mcp/dist/stdio.js,"),
            "{found}"
        );
    }

    #[test]
    fn what_another_package_s_file_loads_is_that_package_s_to_build() {
        // The server's entry requires a file of another package of the repository, which declares and loads @acme/docs,
        // and imports build output of its own.
        let files = [
            ("packages/server/package.json", r#"{"name": "@acme/server"}"#),
            ("packages/server/entry.cjs", "require('../shared/bootstrap.cjs')\n"),
            (
                "packages/shared/package.json",
                r#"{"name": "@acme/shared", "dependencies": {"@acme/docs": "*"}}"#,
            ),
            (
                "packages/shared/bootstrap.cjs",
                "require('@acme/docs')\nrequire('./dist/setup.js')\n",
            ),
        ];
        let found = all(&files, "packages/server/entry.cjs", false);
        assert!(
            found[0].contains("which imports packages/shared/dist/setup.js") && found[0].contains("needs packages/shared built first"),
            "{found:#?}"
        );
        assert!(
            found.iter().any(|message| message.starts_with("its sources import @acme/docs")),
            "{found:#?}"
        );
    }

    #[test]
    fn a_package_without_a_type_loads_a_file_with_module_syntax_as_an_es_module() {
        let files = [
            ("packages/plain/package.json", r#"{"name": "plain"}"#),
            ("packages/plain/entry.js", "import './dist/stdio.js?v=1'\nexport {}\n"),
        ];
        let found = first(&files, "packages/plain/entry.js").unwrap();
        assert!(
            found.starts_with("its entry point packages/plain/entry.js imports packages/plain/dist/stdio.js,"),
            "{found}"
        );
    }

    #[test]
    fn only_a_typescript_loader_resolves_an_import_of_a_source_s_output_to_the_source() {
        let files = [
            ("packages/mcp/src/server.ts", "import './handler.js'\n"),
            ("packages/mcp/src/handler.ts", "export {}\n"),
        ];
        let found = all(&files, "packages/mcp/src/server.ts", false);
        assert!(
            found[0].starts_with("its entry point packages/mcp/src/server.ts imports packages/mcp/src/handler.js,"),
            "{found:#?}"
        );
        assert!(
            !all(&files, "packages/mcp/src/server.ts", true)
                .iter()
                .any(|message| message.contains("handler"))
        );
    }

    #[test]
    fn common_js_follows_a_file_without_an_extension_and_names_with_query_characters() {
        let files = [
            ("packages/mcp/bin/entry.cjs", "require('./bridge')\nrequire('./hook#dev.cjs')\n"),
            ("packages/mcp/bin/bridge", "require('./dist/stdio.js')\n"),
            ("packages/mcp/bin/hook#dev.cjs", "module.exports = {}\n"),
        ];
        let found = first(&files, "packages/mcp/bin/entry.cjs").unwrap();
        assert!(
            found.contains("reaches packages/mcp/bin/bridge, which imports packages/mcp/bin/dist/stdio.js"),
            "{found}"
        );
        let hooked = [
            ("packages/mcp/bin/entry.cjs", "require('./hook#dev.cjs')\n"),
            ("packages/mcp/bin/hook#dev.cjs", "require('./dist/stdio.js')\n"),
        ];
        let found = first(&hooked, "packages/mcp/bin/entry.cjs").unwrap();
        assert!(found.contains("reaches packages/mcp/bin/hook#dev.cjs"), "{found}");
    }

    #[test]
    fn each_package_whose_build_output_is_missing_needs_building() {
        let files = [
            ("packages/server/package.json", r#"{"name": "@acme/server"}"#),
            ("packages/server/entry.cjs", "require('../a/boot.cjs')\nrequire('../b/boot.cjs')\n"),
            ("packages/a/package.json", r#"{"name": "a"}"#),
            ("packages/a/boot.cjs", "require('./dist/a.js')\n"),
            ("packages/b/package.json", r#"{"name": "b"}"#),
            ("packages/b/boot.cjs", "require('./dist/b.js')\n"),
        ];
        let found = all(&files, "packages/server/entry.cjs", false);
        for package in ["packages/a", "packages/b"] {
            assert!(
                found
                    .iter()
                    .any(|message| message.contains(&format!("needs {package} built first"))),
                "{found:#?}"
            );
        }
    }

    #[test]
    fn the_commands_conditions_resolve_its_packages_exports() {
        let (root, mut tracked) = workspace();
        let files = [
            (
                "packages/mcp/package.json",
                r#"{"name": "@acme/mcp", "type": "module", "exports": {"development": "./src/index.js", "default": "./dist/index.js"}}"#,
            ),
            ("packages/mcp/bin/self.js", "import '@acme/mcp'\n"),
            ("packages/mcp/src/index.js", "export const a = 1\n"),
        ];
        for (path, text) in files {
            std::fs::create_dir_all(root.path().join(path).parent().unwrap()).unwrap();
            std::fs::write(root.path().join(path), text).unwrap();
            if !tracked.contains(&path.to_owned()) {
                tracked.push(path.to_owned());
            }
        }
        let needs =
            |conditions: &[String]| unbuilt_script(root.path(), &tracked, &tracked, "packages/mcp/bin/self.js", (false, conditions));
        assert!(needs(&["development".to_owned()]).is_empty());
        assert!(!needs(&[]).is_empty());
    }

    #[test]
    fn missing_output_is_the_package_s_that_holds_it() {
        let files = [
            ("packages/server/package.json", r#"{"name": "@acme/server"}"#),
            ("packages/server/entry.cjs", "require('../shared/dist/start.cjs')\n"),
            ("packages/shared/package.json", r#"{"name": "@acme/shared"}"#),
        ];
        let found = all(&files, "packages/server/entry.cjs", false);
        assert!(found[0].contains("needs packages/shared built first"), "{found:#?}");
    }

    #[test]
    fn a_package_s_sources_are_its_own_not_a_nested_package_s() {
        // A server at the root whose output is missing: the workspace's packages' imports aren't its.
        let files = [
            (
                "package.json",
                r#"{"name": "acme", "private": true, "workspaces": ["packages/*"], "dependencies": {"@acme/docs": "*"}}"#,
            ),
            ("server.cjs", "require('./dist/server.js')\n"),
        ];
        let found = all(&files, "server.cjs", false);
        assert!(found[0].contains("needs the project built first"), "{found:#?}");
        assert!(!found.iter().any(|message| message.contains("@acme/docs")), "{found:#?}");
    }

    #[test]
    fn require_of_a_directory_reaches_its_package_and_the_root() {
        // `require('..')` from bin/ loads the package at the project's root, whose index requires its build output.
        let files = [
            ("packages/cli/package.json", r#"{"name": "cli"}"#),
            ("packages/cli/bin/cli.cjs", "require('..')\n"),
            ("packages/cli/index.js", "require('./dist/main.js')\n"),
        ];
        let found = all(&files, "packages/cli/bin/cli.cjs", false);
        assert!(found[0].contains("which imports packages/cli/dist/main.js"), "{found:#?}");
        // A directory that is its own package (`./impl`) is the one whose output is missing.
        let files = [
            ("packages/server/package.json", r#"{"name": "@acme/server"}"#),
            ("packages/server/entry.cjs", "require('./impl')\n"),
            ("packages/server/impl/package.json", r#"{"name": "impl", "main": "dist/start.cjs"}"#),
        ];
        let found = all(&files, "packages/server/entry.cjs", false);
        assert!(found[0].contains("needs packages/server/impl built first"), "{found:#?}");
    }
}
