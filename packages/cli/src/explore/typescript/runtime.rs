//! A workspace package's entry points as Node resolves them when it loads an application (the `nestjs-di` loader
//! does), rather than as the TypeScript compiler does ([`super::entries`]): through `exports` with the conditions Node
//! matches for the application's module system ([`Mode`]), never `types`, else, for a package without `exports`, the
//! file Node finds for `main` or a path under the package. A package whose declarations are committed but whose
//! JavaScript is build output can't be loaded until it is built. Nor can a package whose native code isn't built, and
//! building that needs a compiler toolchain ([`native_toolchain`]).

use super::entries::{Ordered, code_target};
use super::tsconfig::join;
use serde_json::Value;

/// The module system an application loads as, which decides the `exports` condition Node matches besides those it
/// matches either way ([`ALWAYS`]).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in crate::explore) enum Mode {
    /// CommonJS (`require`): a package without `"type": "module"`.
    Require,
    /// ES modules (`import`): a package with `"type": "module"`.
    Import,
}

impl Mode {
    /// The module system of the package whose manifest is `manifest`, as Node decides it.
    pub(in crate::explore) fn of(manifest: &Value) -> Self {
        if manifest["type"] == "module" {
            Mode::Import
        } else {
            Mode::Require
        }
    }

    /// The module system the source `file` loads in, in a package of this one: `.mts` and `.mjs` files load as ES
    /// modules, `.cts` and `.cjs` ones as CommonJS, whatever the package says.
    pub(in crate::explore) fn of_file(self, file: &str) -> Self {
        if [".mts", ".mjs"].iter().any(|extension| file.ends_with(extension)) {
            Mode::Import
        } else if [".cts", ".cjs"].iter().any(|extension| file.ends_with(extension)) {
            Mode::Require
        } else {
            self
        }
    }

    fn condition(self) -> &'static str {
        match self {
            Mode::Require => "require",
            Mode::Import => "import",
        }
    }
}

/// The conditions Node matches whatever the module system.
const ALWAYS: [&str; 4] = ["node", "node-addons", "module-sync", "default"];

/// What Node tries for a path that names no file exactly, after the path itself: CommonJS's extensions and a
/// directory's index.
pub(super) const PROBES: [&str; 6] = [".js", ".json", ".node", "/index.js", "/index.json", "/index.node"];

/// The files Node falls back to at a package's root when `main` names none, or there is no `main`.
const ROOT_INDEXES: [&str; 3] = ["index.js", "index.json", "index.node"];

/// A package's run-time entry points: its `exports` subpaths (`.`, `./feature`, `./features/*`) with what each maps
/// to, or, without `exports`, its directory and `main`.
pub(super) enum Runtime {
    Exports(Vec<(String, Ordered)>, String),
    Legacy { directory: String, main: Option<String> },
}

impl Runtime {
    /// The run-time entry points of the package whose manifest is `text` in project-relative `directory`.
    pub(super) fn read(text: &[u8], directory: &str) -> Self {
        #[derive(serde::Deserialize, Default)]
        #[serde(default)]
        struct Manifest {
            exports: Ordered,
            main: Option<String>,
        }
        let directory = directory.to_owned();
        // An unreadable manifest names no entry point: Node loads `index.js`.
        let Ok(manifest) = serde_json::from_slice::<Manifest>(text) else {
            return Runtime::Legacy { directory, main: None };
        };
        match manifest.exports {
            // Node treats `"exports": null` as no `exports` at all.
            Ordered::Missing | Ordered::Null => Runtime::Legacy {
                directory,
                main: manifest.main,
            },
            Ordered::Object(map) if map.iter().any(|(key, _)| key.starts_with('.')) => Runtime::Exports(map, directory),
            exports => Runtime::Exports(vec![(".".to_owned(), exports)], directory),
        }
    }

    /// The files any of its entry points names for Node, in either module system: `main` without `exports`.
    pub(super) fn entry_points(&self) -> Vec<String> {
        match self {
            Runtime::Exports(map, _) => map
                .iter()
                .flat_map(|(subpath, _)| [Mode::Require, Mode::Import].map(|mode| self.targets(subpath, mode)))
                .flatten()
                .collect(),
            Runtime::Legacy { directory, main } => main.iter().filter_map(|main| join(directory, main)).collect(),
        }
    }

    /// The files Node may load for `subpath` (`.`, `./feature`) of the package in `mode`, the first the one it loads
    /// when it is there. With `exports`: the exact subpath's target, else the most specific pattern's with its `*`
    /// filled in, none when the package doesn't export it. Without: `main` (default `index.js`) for the package
    /// itself, the path under its directory for a deeper import, each probed as Node probes it.
    pub(super) fn targets(&self, subpath: &str, mode: Mode) -> Vec<String> {
        self.targets_under(subpath, mode, &[])
    }

    /// [`Runtime::targets`] with the `conditions` a command adds (`node --conditions=development`), which `exports`
    /// matches beside the module system's and Node's own.
    pub(super) fn targets_under(&self, subpath: &str, mode: Mode, conditions: &[String]) -> Vec<String> {
        match self {
            Runtime::Exports(map, directory) => {
                let Some((value, star)) = most_specific(map, subpath) else {
                    return Vec::new();
                };
                let mut found = Vec::new();
                resolve(value, mode, conditions, &mut found);
                found
                    .into_iter()
                    .map(|target| star.map_or(target.clone(), |star| target.replace('*', star)))
                    .filter(|target| loadable(target))
                    .filter_map(|target| join(directory, &target))
                    .collect()
            }
            Runtime::Legacy { directory, main } => {
                let probed = |relative: &str| -> Vec<String> {
                    join(directory, relative)
                        .map(|path| {
                            std::iter::once(path.clone())
                                .chain(PROBES.iter().map(|probe| format!("{path}{probe}")))
                                .collect()
                        })
                        .unwrap_or_default()
                };
                let indexes = ROOT_INDEXES.iter().filter_map(|index| join(directory, index));
                match (subpath, main) {
                    (".", Some(main)) => probed(main).into_iter().chain(indexes).collect(),
                    (".", None) => indexes.collect(),
                    (deeper, _) => probed(deeper),
                }
            }
        }
    }
}

/// What `exports` maps `subpath` to, as Node picks it: the exact subpath, else the pattern with the longest part before
/// its `*` (then the longest pattern), with the part its `*` stands for.
fn most_specific<'a, 'b>(map: &'a [(String, Ordered)], subpath: &'b str) -> Option<(&'a Ordered, Option<&'b str>)> {
    if let Some((_, value)) = map.iter().find(|(exported, _)| exported == subpath) {
        return Some((value, None));
    }
    map.iter()
        .filter_map(|(exported, value)| {
            let (before, after) = exported.split_once('*')?;
            let star = subpath.strip_prefix(before)?.strip_suffix(after)?;
            Some(((before.len(), exported.len()), value, star))
        })
        .max_by_key(|(specificity, ..)| *specificity)
        .map(|(_, value, star)| (value, Some(star)))
}

/// Whether Node can load `target`: JavaScript or TypeScript source (the loader transpiles it), JSON or a native addon.
fn loadable(target: &str) -> bool {
    code_target(target) || target.ends_with(".json") || target.ends_with(".node")
}

/// Adds the target Node resolves `value` to in `mode`, with the `conditions` a command adds: the first condition it
/// matches, in the order the manifest writes them, and the first of an array of fallbacks. Whether it resolved.
fn resolve(value: &Ordered, mode: Mode, conditions: &[String], found: &mut Vec<String>) -> bool {
    match value {
        Ordered::Text(target) => {
            found.push(target.clone());
            true
        }
        Ordered::List(items) => items.iter().any(|item| resolve(item, mode, conditions, found)),
        Ordered::Object(keys) => keys
            .iter()
            .filter(|(key, _)| key == mode.condition() || ALWAYS.contains(&key.as_str()) || conditions.contains(key))
            .any(|(_, item)| resolve(item, mode, conditions, found)),
        _ => false,
    }
}

/// The toolchain a package's build needs to compile its native code, from its `manifest`: a Rust toolchain for a
/// napi-rs package (a `napi` field, or `@napi-rs/cli` among its dependencies), a C and C++ toolchain for a node-gyp
/// one (`gypfile`, or `node-gyp` among its dependencies). `None` for a package of JavaScript and TypeScript alone.
pub(super) fn native_toolchain(manifest: &Value) -> Option<&'static str> {
    let depends = |package: &str| {
        ["dependencies", "devDependencies", "optionalDependencies"]
            .iter()
            .any(|field| manifest[*field].get(package).is_some())
    };
    if manifest.get("napi").is_some() || depends("@napi-rs/cli") {
        Some("a Rust toolchain, for napi-rs")
    } else if manifest["gypfile"] == true || depends("node-gyp") {
        Some("a C and C++ toolchain, for node-gyp")
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn node_loads_its_modes_condition_never_types() {
        let manifest = br#"{"exports": {".": {"types": "./index.d.ts", "import": "./src/index.mjs", "require": "./dist/index.cjs"}, "./*": "./src/*.js", "./feature/*": {"types": "./types/*.d.ts", "default": "./dist/feature/*.js"}, "./addon": "./build/addon.node", "./package.json": "./package.json"}}"#;
        let runtime = Runtime::read(manifest, "packages/sdk");
        assert_eq!(runtime.targets(".", Mode::Require), ["packages/sdk/dist/index.cjs"]);
        assert_eq!(runtime.targets(".", Mode::Import), ["packages/sdk/src/index.mjs"]);
        // The most specific pattern, not every one that matches.
        assert_eq!(
            runtime.targets("./feature/button", Mode::Require),
            ["packages/sdk/dist/feature/button.js"]
        );
        assert_eq!(runtime.targets("./other", Mode::Require), ["packages/sdk/src/other.js"]);
        // Native addons and JSON load too.
        assert_eq!(runtime.targets("./addon", Mode::Require), ["packages/sdk/build/addon.node"]);
        assert_eq!(runtime.targets("./package.json", Mode::Require), ["packages/sdk/package.json"]);
        // The first condition that matches wins, in the manifest's order.
        let ordered = br#"{"exports": {"node": "./dist/node.js", "browser": "./dist/browser.js", "default": "./dist/index.js"}}"#;
        assert_eq!(Runtime::read(ordered, "").targets(".", Mode::Import), ["dist/node.js"]);
        assert!(Runtime::read(ordered, "").targets("./missing", Mode::Import).is_empty());
    }

    #[test]
    fn a_package_that_compiles_native_code_names_its_toolchain() {
        let toolchain = |manifest: Value| native_toolchain(&manifest);
        assert_eq!(
            toolchain(serde_json::json!({"napi": {"binaryName": "native"}})),
            Some("a Rust toolchain, for napi-rs")
        );
        assert_eq!(
            toolchain(serde_json::json!({"devDependencies": {"@napi-rs/cli": "^3"}})),
            Some("a Rust toolchain, for napi-rs")
        );
        assert_eq!(
            toolchain(serde_json::json!({"gypfile": true})),
            Some("a C and C++ toolchain, for node-gyp")
        );
        assert_eq!(toolchain(serde_json::json!({"dependencies": {"left-pad": "^1"}})), None);
    }

    #[test]
    fn without_exports_node_probes_main_and_deeper_paths() {
        let probed = |path: &str| -> Vec<String> {
            std::iter::once(path.to_owned())
                .chain(PROBES.iter().map(|probe| format!("{path}{probe}")))
                .collect()
        };
        let legacy = Runtime::read(br#"{"main": "dist", "types": "index.d.ts"}"#, "native");
        let indexes = ["native/index.js", "native/index.json", "native/index.node"].map(str::to_owned);
        // A `main` that names no file falls back to the root's index.
        let main: Vec<String> = probed("native/dist").into_iter().chain(indexes.clone()).collect();
        assert_eq!(legacy.targets(".", Mode::Require), main);
        assert_eq!(legacy.targets("./dist/client.js", Mode::Require), probed("native/dist/client.js"));
        assert_eq!(Runtime::read(br#"{"name": "plain"}"#, "native").targets(".", Mode::Import), indexes);
        // `"exports": null` is no `exports`.
        let null = Runtime::read(br#"{"main": "dist", "exports": null}"#, "native");
        assert_eq!(null.targets(".", Mode::Require), main);
    }
}
