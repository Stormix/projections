use super::*;
use serde_json::json;

/// What [`read`] makes of a copy holding `files` (path and text) whose `node_modules` links `workspaces` (name and
/// path) to the repository's source, its extractor run by `command` in the repository's root.
fn loaded(files: &[(&str, &str)], workspaces: &[(&str, &str)], command: Value) -> Option<Loaded> {
    let root = tempfile::tempdir().unwrap();
    let (repository, copy) = (root.path().join("repository"), root.path().join("copy"));
    for (path, text) in files {
        fs::create_dir_all(copy.join(path).parent().unwrap()).unwrap();
        fs::write(copy.join(path), text).unwrap();
    }
    for (name, path) in workspaces {
        fs::create_dir_all(repository.join(path)).unwrap();
        fs::write(repository.join(path).join("package.json"), format!(r#"{{"name": "{name}"}}"#)).unwrap();
        let link = copy.join("node_modules").join(name);
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(repository.join(path), link).unwrap();
    }
    let definition = json!({"extractor": {"command": command}});
    let code = super::super::extractor_code(&definition);
    let listed: Vec<String> = files
        .iter()
        .map(|(path, _)| (*path).to_owned())
        .filter(|path| !path.starts_with("node_modules/"))
        .collect();
    read(&repository, &copy, &listed, "", &definition, &code)
}

fn packages(loaded: Option<Loaded>) -> Vec<String> {
    loaded.unwrap().packages.into_iter().collect()
}

/// Workspace packages `@acme/<name>` at `packages/<name>`.
const ACME: [(&str, &str); 4] = [
    ("@acme/model", "packages/model"),
    ("@acme/unrelated", "packages/unrelated"),
    ("@acme/core", "packages/core"),
    ("@acme/label", "packages/label"),
];

#[test]
fn only_the_packages_its_modules_import_are_loaded() {
    let extractor = "import {readFileSync} from 'node:fs'
import path from 'path'
import {helper} from './lib/helper.js'
import {main} from './main'
import '#label'
// import '@acme/commented'
const project = path.join(JSON.parse(readFileSync(0, 'utf8')).repository.root, 'src/index.mjs')
";
    let found = loaded(
        &[
            (".projections/extract.mjs", extractor),
            (".projections/lib/helper.ts", "export * from '@acme/model/feature'\n"),
            (".projections/main/package.json", r#"{"main": "entry.cjs"}"#),
            (".projections/main/entry.cjs", "require('@acme/core')\n"),
            (".projections/package.json", r##"{"imports": {"#label": {"node": "@acme/label"}}}"##),
            (".projections/README.md", "Run it with `yarn projections` in the Yarn workspace.\n"),
            (".projections/types.d.ts", "import type {A} from '@acme/types'\n"),
        ],
        &ACME,
        json!(["node", ".projections/extract.mjs"]),
    )
    .unwrap();
    // `./main` resolves through its manifest, which isn't read: any module may be what it loads, and there is
    // none other here.
    assert_eq!(
        found.packages,
        ["packages/core", "packages/label", "packages/model"].map(str::to_owned).into()
    );
    assert!(found.loads(Via::Unheld, "packages/model") && !found.loads(Via::Unheld, "packages/unrelated"));
    assert!(!found.loads(Via::Executable, "packages/model"));
}

#[test]
fn an_unrelated_module_of_the_copy_is_not_read_unless_a_file_url_may_load_it() {
    let other = (".projections/other.mjs", "import '@acme/unrelated'\nawait import(name)\n");
    let extract = |text| (".projections/extract.mjs", text);
    let command = json!(["node", ".projections/extract.mjs"]);
    assert!(packages(loaded(&[extract("export {}\n"), other], &ACME, command.clone())).is_empty());
    let url = "await import(new URL('./helper.mjs', import.meta.url))\n";
    let helper = (".projections/helper.mjs", "import '@acme/model'\n");
    assert_eq!(
        packages(loaded(&[extract(url), helper], &ACME, command.clone())),
        ["packages/model"]
    );
    assert_eq!(loaded(&[extract(url), helper, other], &ACME, command), None);
}

#[test]
fn what_the_packages_it_imports_depend_on_is_loaded_where_it_is_installed() {
    let found = loaded(
        &[
            ("tools/extract.mjs", "import {kind} from 'items-sdk'\n"),
            (
                "node_modules/items-sdk/package.json",
                r#"{"dependencies": {"@acme/label": "*", "@acme/model": "*"}}"#,
            ),
            // Its own @acme/model, nearer, not the workspace's.
            ("node_modules/items-sdk/node_modules/@acme/model/package.json", "{}"),
        ],
        &ACME,
        json!(["node", "tools/extract.mjs"]),
    );
    assert_eq!(
        packages(found),
        [
            "node_modules/items-sdk",
            "node_modules/items-sdk/node_modules/@acme/model",
            "packages/label"
        ]
    );
}

#[test]
fn what_its_command_evaluates_or_preloads_is_loaded() {
    let setup = ("tools/setup.cjs", "require('@acme/core')\n");
    let extract = ("tools/extract.mjs", "export {}\n");
    let commands = [
        (json!(["node", "-e", "require('@acme/label')"]), "packages/label"),
        (json!(["node", "-erequire('@acme/label')"]), "packages/label"),
        (json!(["node", "--import=@acme/model", "tools/extract.mjs"]), "packages/model"),
        (json!(["node", "-r@acme/model", "tools/extract.mjs"]), "packages/model"),
        (
            json!(["npx", "tsx", "--import", "@acme/model", "tools/extract.mjs"]),
            "packages/model",
        ),
        (json!(["node", "-r", "./tools/setup.cjs", "tools/extract.mjs"]), "packages/core"),
    ];
    for (command, package) in commands {
        assert_eq!(packages(loaded(&[setup, extract], &ACME, command.clone())), [package], "{command}");
    }
    // The script's own arguments aren't Node's.
    let arguments = json!(["node", "tools/extract.mjs", "--require", "@acme/model", "--", "-e", "require(x)"]);
    assert!(packages(loaded(&[extract], &ACME, arguments)).is_empty());
    assert_eq!(loaded(&[extract], &ACME, json!(["node", "-e", "require(name)"])), None);
}

#[test]
fn a_program_with_no_node_module_of_its_own_may_load_any() {
    let found = loaded(
        &[
            (".projections/extract.py", "import subprocess\n"),
            (".projections/helper.mjs", "import '@acme/model'\n"),
        ],
        &ACME,
        json!(["python3", ".projections/extract.py"]),
    );
    assert_eq!(packages(found), ["packages/model"]);
}

#[test]
fn a_package_runner_in_its_command_or_code_may_run_executables() {
    let executables = |files: &[(&str, &str)], command| loaded(files, &[], command).unwrap().executables;
    let spawns = [
        "import {spawnSync} from 'node:child_process'\nspawnSync('npx', ['tool'])\n",
        "import {execSync} from 'node:child_process'\nexecSync('cd tools && yarn tool')\n",
    ];
    for text in spawns {
        assert!(
            executables(&[(".projections/extract.mjs", text)], json!(["node", ".projections/extract.mjs"])),
            "{text}"
        );
    }
    let plain = (".projections/extract.mjs", "// Run it in the Yarn workspace.\nexport {}\n");
    assert!(executables(&[plain], json!(["npx", "tsx", ".projections/extract.mjs"])));
    assert!(!executables(&[plain], json!(["node", ".projections/extract.mjs"])));
}

/// What can't be read from the extractor's source makes every lent workspace package count: `None`.
#[test]
fn what_its_source_does_not_say_it_loads_is_unread() {
    let unread = |files: &[(&str, &str)], command: Value| {
        assert_eq!(loaded(files, &ACME, command.clone()), None, "{files:?} {command}");
    };
    let node = json!(["node", "tools/extract.mjs"]);
    // An installed package reached by path, not name.
    unread(
        &[("tools/extract.mjs", "export {}\n")],
        json!(["node", "node_modules/@acme/core/bin.js"]),
    );
    for text in [
        "require('../node_modules/@acme/core')\n",
        "await import(new URL('../node_modules/@acme/core/x.js', import.meta.url))\n",
        // Resolution it doesn't read.
        "const path = require.resolve('@acme/core')\n",
        "const url = import.meta.resolve('@acme/core')\n",
        "import {createRequire} from 'node:module'\nconst load = createRequire(import.meta.url)\nload('@acme/core')\n",
        // Node run as a program.
        "import {spawnSync} from 'node:child_process'\nspawnSync('node', ['-e', script])\n",
        "import {execSync} from 'node:child_process'\nexecSync(`node -e \"require('@acme/core')\"`)\n",
        "import {fork} from 'node:child_process'\nfork(worker)\n",
    ] {
        unread(&[("tools/extract.mjs", text)], node.clone());
    }
    // A shell's command.
    unread(&[("tools/extract.mjs", "export {}\n")], json!(["sh", "-c", "npx acme extract"]));
    unread(&[("tools/extract.mjs", "export {}\n")], json!(["/bin/bash", "tools/extract.sh"]));
    // A program that isn't Node's but runs it, or a package's executable.
    for script in [
        "import subprocess\nsubprocess.run(['node', 'tools/helper.js'])\n",
        "import subprocess\nsubprocess.run(['yarn', 'tool'])\n",
        "import subprocess\nsubprocess.run(['./node_modules/@acme/core/bin.js'])\n",
    ] {
        unread(&[("tools/extract.py", script)], json!(["python3", "tools/extract.py"]));
    }
}

#[test]
fn a_computed_import_cannot_be_read() {
    for text in ["const m = await import(name)\n", "const m = require('items-' + name)\n"] {
        assert_eq!(
            loaded(&[("tools/extract.cjs", text)], &[], json!(["node", "tools/extract.cjs"])),
            None
        );
    }
}
