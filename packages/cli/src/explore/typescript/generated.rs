//! Code a package's public API imports that Git doesn't list: generated code (a Prisma client, GraphQL types) that a
//! build step writes and `.gitignore` leaves out, so no revision a sweep or comparison reads has it, however long the
//! working tree has had it.

use serde_json::{Value, json};
use std::collections::BTreeSet;
use std::path::Path;

use super::super::files::whole;
use super::imports::environment_file;
use super::install::{install_command, workspace_root};
use super::source_text::specifiers;
use super::tsconfig;

/// The largest manifest or generator configuration read, in bytes.
const MOST_CONFIG: u64 = 1024 * 1024;

/// Source files followed from the entry points at most.
const MOST_READ: usize = 2_000;

/// Extensions of the code a relative import may name, which the compiler resolves.
const CODE: [&str; 8] = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];

/// Extensions of what else a relative import may name (styles, data, images, documents), which the extractor doesn't
/// read.
const OTHER: [&str; 22] = [
    "css", "scss", "sass", "less", "json", "svg", "png", "jpg", "jpeg", "gif", "webp", "avif", "ico", "html", "md", "mdx", "txt", "yaml",
    "yml", "graphql", "gql", "wasm",
];

/// What the package in `directory` (its manifest `manifest`) needs generated first: the first relative import its
/// entry points (`entries`, source files) reach, through the relative imports of the files they import, that reaches no
/// file Git lists (`tracked`). Its message names the step that generates it ([`step`]): a script by its name
/// (`generate`, `codegen`), never by what it runs, else the command of a generator the package depends on (Prisma).
pub(super) fn ungenerated(project: &Path, tracked: &[String], directory: &str, manifest: &Value, entries: &[String]) -> Option<Value> {
    let listed: BTreeSet<&str> = tracked.iter().map(String::as_str).collect();
    let mut queue: Vec<String> = entries.iter().filter(|file| listed.contains(file.as_str())).cloned().collect();
    let mut seen: BTreeSet<String> = queue.iter().cloned().collect();
    let mut read = 0;
    while let Some(file) = queue.pop() {
        read += 1;
        if read > MOST_READ {
            break;
        }
        let Ok(text) = std::fs::read_to_string(project.join(&file)) else {
            continue;
        };
        let parent = file.rsplit_once('/').map_or("", |(parent, _)| parent);
        for specifier in specifiers(&text)
            .iter()
            .filter(|specifier| specifier.starts_with("./") || specifier.starts_with("../"))
        {
            // An import with a bundler's query (Vite's `./embed.css?inline`, `./shape.ts?raw`) is an asset the bundler
            // turns into a value, typed by its declarations for the query, never a module the compiler follows.
            if specifier.contains(['?', '#']) {
                continue;
            }
            let Some(path) = tsconfig::join(parent, specifier) else {
                continue;
            };
            let Some(candidates) = candidates(&path) else {
                continue;
            };
            match candidates.iter().find(|candidate| listed.contains(candidate.as_str())) {
                Some(found) => {
                    if seen.insert(found.clone()) {
                        queue.push(found.clone());
                    }
                }
                None => {
                    let local = candidates.iter().any(|candidate| project.join(candidate).is_file());
                    return Some(need(project, directory, manifest, &path, &file, local));
                }
            }
        }
    }
    None
}

/// The files a relative import of `path` may resolve to, as the compiler resolves it; none for one of something
/// other than code (styles, data, images), which the extractor doesn't read.
fn candidates(path: &str) -> Option<Vec<String>> {
    let name = path.rsplit('/').next().unwrap_or(path);
    if let Some(extension) = CODE.iter().find(|extension| name.ends_with(*extension)) {
        // A module names its source by its output (`./types.js` for `types.ts`): the compiler reads the source, then a
        // declaration, before the output itself.
        let stem = &path[..path.len() - extension.len()];
        let declaration = match *extension {
            ".mjs" | ".mts" => ".d.mts",
            ".cjs" | ".cts" => ".d.cts",
            _ => ".d.ts",
        };
        return Some(
            tsconfig::with_source_extensions(path)
                .into_iter()
                .chain([format!("{stem}{declaration}"), path.to_owned()])
                .collect(),
        );
    }
    if name
        .rsplit_once('.')
        .is_some_and(|(_, extension)| OTHER.contains(&extension.to_ascii_lowercase().as_str()))
    {
        return None;
    }
    Some(
        [
            "",
            ".ts",
            ".tsx",
            ".d.ts",
            ".mts",
            ".cts",
            ".js",
            ".jsx",
            ".mjs",
            ".cjs",
            "/index.ts",
            "/index.tsx",
            "/index.d.ts",
            "/index.js",
            "/index.jsx",
        ]
        .iter()
        .map(|suffix| format!("{path}{suffix}"))
        .collect(),
    )
}

/// The names of the scripts that generate code, in the order a step is chosen from them. Only a script's name is read,
/// never what it runs: a script is a shell command line, which Projections never parses (decision record 0033).
const GENERATING_SCRIPTS: [&str; 4] = ["generate", "prisma:generate", "codegen", "graphql:codegen"];

/// A code generator a package uses, as its manifest and files show it.
struct Generator {
    /// What the need calls it.
    name: &'static str,
    /// The package that brings its command, a dependency of the package's: a client library alone (`@prisma/client`)
    /// doesn't bring it.
    package: &'static str,
    /// The manifest field (`prisma.schema`) that names the file it generates from, instead of [`Generator::files`].
    field: Option<[&'static str; 2]>,
    /// The files it generates from by default, relative to the package; any one of them is enough.
    files: &'static [&'static str],
    /// Whether the file found (project-relative, in `project`), which its command reads, configures something to
    /// generate.
    configures: fn(&Path, &str) -> bool,
    /// The arguments of its command that generates the code, after the program that runs a package's binary.
    run: &'static [&'static str],
}

/// The code generators a package's dependencies and files show it uses.
const GENERATORS: [Generator; 3] = [
    Generator {
        name: "Prisma",
        package: "prisma",
        field: Some(["prisma", "schema"]),
        // A schema directory (`prisma/schema`) is found only where `prisma.schema` names it.
        files: &["prisma/schema.prisma", "schema.prisma"],
        configures: |_, _| true,
        run: &["prisma", "generate"],
    },
    Generator {
        name: "GraphQL Code Generator",
        package: "@graphql-codegen/cli",
        field: None,
        // The names `graphql-codegen` finds without `--config`.
        files: &[
            "codegen.ts",
            "codegen.js",
            "codegen.config.js",
            "codegen.json",
            "codegen.yml",
            "codegen.yaml",
        ],
        configures: |_, _| true,
        run: &["graphql-codegen"],
    },
    Generator {
        name: "OpenAPI Generator",
        package: "@openapitools/openapi-generator-cli",
        field: None,
        files: &["openapitools.json"],
        configures: configures_openapi,
        run: &["openapi-generator-cli", "generate"],
    },
];

/// Whether `openapitools.json` (`file`) lists a generator that isn't `disabled` under `generator-cli.generators`:
/// without one, `openapi-generator-cli generate` has nothing to generate.
fn configures_openapi(project: &Path, file: &str) -> bool {
    let Some(config) = whole(project, file, MOST_CONFIG)
        .and_then(|text| serde_json::from_str::<Value>(projections_extractor_sdk::without_bom(&text)).ok())
    else {
        return false;
    };
    config["generator-cli"]["generators"]
        .as_object()
        .is_some_and(|generators| generators.values().any(|generator| generator["disabled"] != true))
}

/// A prepare step that may generate a package's code: the argument list it runs and the project-relative directory it
/// runs in.
#[derive(Debug, PartialEq)]
struct Step {
    run: Vec<String>,
    directory: String,
    /// What it runs: a script of the package's or its workspace root's, by name, or a generator's command.
    from: Source,
}

#[derive(Debug, PartialEq)]
enum Source {
    Script(String),
    WorkspaceScript(String),
    Generator(&'static str),
}

/// The package manager that installs `directory` (project-relative), as its install command names it.
fn package_manager(project: &Path, directory: &str) -> &'static str {
    match install_command(project, directory) {
        "bun install" => "bun",
        "pnpm install" => "pnpm",
        "yarn install" => "yarn",
        _ => "npm",
    }
}

/// The argument list that runs the first of the manifest's scripts that [`GENERATING_SCRIPTS`] names, by its name,
/// with the package manager (`pnpm run generate`), and that name.
fn script(project: &Path, directory: &str, manifest: &Value) -> Option<(Vec<String>, String)> {
    let scripts = manifest["scripts"].as_object()?;
    let name = GENERATING_SCRIPTS
        .into_iter()
        .find(|name| scripts.get(*name).is_some_and(Value::is_string))?;
    let run = [package_manager(project, directory), "run", name].map(str::to_owned).to_vec();
    Some((run, name.to_owned()))
}

/// The argument list of the first of [`GENERATORS`] the package in `directory` depends on (`dependencies` or
/// `devDependencies`) and has the files of, with the program that runs a package's binary (`npx prisma generate`), and
/// its name.
fn generator(project: &Path, directory: &str, manifest: &Value) -> Option<(Vec<String>, &'static str)> {
    let depends = |package: &str| {
        ["dependencies", "devDependencies"]
            .iter()
            .any(|field| manifest[field].get(package).is_some())
    };
    let found = GENERATORS.iter().find(|generator| {
        let has = |file: &str| {
            let relative = within(directory, file);
            Path::new(file).is_relative() && project.join(&relative).exists() && (generator.configures)(project, &relative)
        };
        let configured = generator.field.and_then(|[section, key]| manifest[section][key].as_str());
        depends(generator.package)
            && match configured {
                Some(file) => has(file),
                None => generator.files.iter().any(|file| has(file)),
            }
    })?;
    let program: &[&str] = match package_manager(project, directory) {
        "bun" => &["bunx"],
        "pnpm" => &["pnpm", "exec"],
        "yarn" => &["yarn"],
        _ => &["npx"],
    };
    let run = program.iter().chain(found.run).map(|word| (*word).to_owned()).collect();
    Some((run, found.name))
}

/// `file` in the project-relative `directory`.
fn within(directory: &str, file: &str) -> String {
    match directory {
        "" => file.to_owned(),
        directory => format!("{directory}/{file}"),
    }
}

/// The step that generates the code of the package in `directory` (its manifest `manifest`): its own script named for
/// generating ([`GENERATING_SCRIPTS`]), else the command of the generator its dependencies and files show
/// ([`GENERATORS`]); for a workspace member without either, its workspace root's, run there.
fn step(project: &Path, directory: &str, manifest: &Value) -> Option<Step> {
    let found = |manifest: &Value, directory: &str, root: bool| {
        let script = script(project, directory, manifest).map(|(run, name)| {
            let from = if root {
                Source::WorkspaceScript(name)
            } else {
                Source::Script(name)
            };
            (run, from)
        });
        script
            .or_else(|| generator(project, directory, manifest).map(|(run, name)| (run, Source::Generator(name))))
            .map(|(run, from)| Step {
                run,
                directory: directory.to_owned(),
                from,
            })
    };
    found(manifest, directory, false).or_else(|| {
        let root = workspace_root(project, directory)?;
        let manifest: Value = whole(project, &within(root, "package.json"), MOST_CONFIG)
            .and_then(|text| serde_json::from_str(projections_extractor_sdk::without_bom(&text)).ok())?;
        found(&manifest, root, true)
    })
}

/// The need of a package whose `file` imports `path`, which Git doesn't list; `local` when the working tree has it.
fn need(project: &Path, directory: &str, manifest: &Value, path: &str, file: &str, local: bool) -> Value {
    let step = match step(project, directory, manifest) {
        Some(step) => {
            let from = match &step.from {
                Source::Script(name) => format!("its {name} script"),
                Source::WorkspaceScript(name) => format!("its workspace root's {name} script"),
                Source::Generator(name) => format!("{name}'s command"),
            };
            let at = match step.directory.as_str() {
                "" => String::new(),
                directory => format!(", `directory: {directory}`"),
            };
            format!(" ({from}, `run: {}`{at})", json!(step.run))
        }
        None => String::new(),
    };
    let generated = if local {
        ", generated only in this working tree"
    } else {
        ", not generated yet"
    };
    let package = if directory.is_empty() { "the package" } else { directory };
    json!({"kind": "build", "message": format!(
        "its public API imports {path} (from {file}), which Git doesn't list{generated}: no revision a sweep or comparison reads has it, so {package} gets its own proposal, and needs a prepare step that generates it{step} in {}, which runs in each revision's workspace (with --trust)",
        environment_file())})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_relative_import_resolves_to_code_files_only() {
        assert_eq!(candidates("src/styles.css"), None);
        assert_eq!(candidates("src/data.json"), None);
        let types = candidates("generated/types").unwrap();
        assert!(types.contains(&"generated/types.ts".to_owned()) && types.contains(&"generated/types/index.d.ts".to_owned()));
        // The source first, then its declaration, then the output.
        let module = candidates("generated/types.js").unwrap();
        assert_eq!(module.first().map(String::as_str), Some("generated/types.ts"));
        assert_eq!(&module[module.len() - 2..], ["generated/types.d.ts", "generated/types.js"]);
        let module = candidates("client.mjs").unwrap();
        assert_eq!(module.first().map(String::as_str), Some("client.mts"));
        assert!(module.contains(&"client.d.mts".to_owned()));
        assert!(candidates("src/component").unwrap().contains(&"src/component/index.jsx".to_owned()));
        // A dotted name that isn't an extension is still a module.
        assert!(candidates("src/v1.2-client").unwrap().contains(&"src/v1.2-client.ts".to_owned()));
        assert!(candidates("src/user.model").unwrap().contains(&"src/user.model.ts".to_owned()));
    }

    /// The need's message for `packages/db`, whose manifest is `manifest`, importing a file Git doesn't list.
    fn message(project: &Path, manifest: &Value) -> String {
        need(
            project,
            "packages/db",
            manifest,
            "packages/db/generated/types",
            "packages/db/index.ts",
            true,
        )["message"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn write(project: &Path, file: &str, text: &str) {
        let path = project.join(file);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    #[test]
    fn a_generator_is_known_from_its_dependency_and_files_not_from_a_script() {
        let project = tempfile::tempdir().unwrap();
        let project = project.path();
        // No script mentions Prisma: the dependency and the schema show it.
        let prisma = json!({"name": "@acme/db", "devDependencies": {"prisma": "6.0.0"}, "scripts": {"build": "tsc"}});
        assert!(!message(project, &prisma).contains("Prisma"));
        write(project, "packages/db/prisma/schema.prisma", "generator client {}");
        let text = message(project, &prisma);
        assert!(
            text.contains(r#"(Prisma's command, `run: ["npx","prisma","generate"]`, `directory: packages/db`)"#),
            "{text}"
        );
        // The client library alone doesn't bring the command.
        assert_eq!(
            step(project, "packages/db", &json!({"dependencies": {"@prisma/client": "6.0.0"}})),
            None
        );
        // `prisma.schema` names the schema (here a directory) instead of the default.
        let moved = json!({"devDependencies": {"prisma": "6.0.0"}, "prisma": {"schema": "db/schema"}});
        assert_eq!(step(project, "packages/db", &moved), None);
        write(project, "packages/db/db/schema/models.prisma", "model User {}");
        assert_eq!(
            step(project, "packages/db", &moved).map(|step| step.run),
            Some(["npx", "prisma", "generate"].map(str::to_owned).to_vec())
        );
        // The schema without the dependency is no generator, nor is the dependency without its files.
        assert_eq!(step(project, "packages/db", &json!({})), None);
        let codegen = json!({"devDependencies": {"@graphql-codegen/cli": "5.0.0"}});
        assert_eq!(step(project, "packages/db", &codegen), None);
        // Only a configuration `graphql-codegen` finds by itself.
        write(project, "packages/db/codegen.mts", "export default {};");
        assert_eq!(step(project, "packages/db", &codegen), None);
        write(project, "packages/db/codegen.ts", "export default {};");
        assert_eq!(
            step(project, "packages/db", &codegen).map(|step| step.run),
            Some(["npx", "graphql-codegen"].map(str::to_owned).to_vec())
        );
        // OpenAPI Generator's configuration needs a generator that isn't disabled.
        let openapi = json!({"devDependencies": {"@openapitools/openapi-generator-cli": "2.0.0"}});
        write(
            project,
            "packages/db/openapitools.json",
            r#"{"generator-cli": {"version": "7.0.0"}}"#,
        );
        assert_eq!(step(project, "packages/db", &openapi), None);
        write(
            project,
            "packages/db/openapitools.json",
            r#"{"generator-cli": {"generators": {"api": {"disabled": true}}}}"#,
        );
        assert_eq!(step(project, "packages/db", &openapi), None);
        write(
            project,
            "packages/db/openapitools.json",
            r#"{"generator-cli": {"generators": {"api": {"generatorName": "typescript-fetch"}}}}"#,
        );
        assert_eq!(
            step(project, "packages/db", &openapi).map(|step| step.run),
            Some(["npx", "openapi-generator-cli", "generate"].map(str::to_owned).to_vec())
        );
        // A configuration that is a symbolic link isn't read.
        #[cfg(unix)]
        {
            std::fs::rename(project.join("packages/db/openapitools.json"), project.join("openapitools.json")).unwrap();
            std::os::unix::fs::symlink(project.join("openapitools.json"), project.join("packages/db/openapitools.json")).unwrap();
            assert_eq!(step(project, "packages/db", &openapi), None);
        }
    }

    #[test]
    fn a_scripts_text_is_never_read() {
        let project = tempfile::tempdir().unwrap();
        let project = project.path();
        // Scripts that run `prisma generate` or a code generator, without the dependency or the schema, name no step;
        // nor do its workspace root's, whatever they run, unless one is named for generating.
        write(
            project,
            "package.json",
            r#"{"workspaces": ["packages/*"], "scripts": {"build": "turbo run codegen", "db": "prisma generate --schema packages/db/schema.prisma"}}"#,
        );
        let manifest =
            json!({"name": "@acme/db", "scripts": {"db:types": "prisma generate", "types": "graphql-codegen > generated/types.ts"}});
        let text = message(project, &manifest);
        assert!(text.contains("needs a prepare step that generates it in "), "{text}");
    }

    #[test]
    fn a_script_runs_by_its_name_with_the_package_manager() {
        for (file, text, manager) in [
            ("package-lock.json", "{}", "npm"),
            ("pnpm-lock.yaml", "", "pnpm"),
            ("yarn.lock", "", "yarn"),
            ("bun.lock", "{}", "bun"),
            ("package.json", r#"{"packageManager": "pnpm@10.0.0"}"#, "pnpm"),
        ] {
            let project = tempfile::tempdir().unwrap();
            let project = project.path();
            write(project, file, text);
            // The package's own script named for generating, whatever it runs, from the package's directory.
            let manifest =
                json!({"devDependencies": {"prisma": "6.0.0"}, "scripts": {"build": "tsc", "prisma:generate": "x", "codegen": "y"}});
            let text = message(project, &manifest);
            assert!(
                text.contains(&format!(
                    r#"(its prisma:generate script, `run: ["{manager}","run","prisma:generate"]`, `directory: packages/db`)"#
                )),
                "{file}: {text}"
            );
        }
        // Without one of its own, its workspace root's, run there; a package of no workspace gets none.
        let project = tempfile::tempdir().unwrap();
        let project = project.path();
        write(project, "package.json", r#"{"scripts": {"generate": "x"}}"#);
        write(project, "yarn.lock", "");
        assert_eq!(step(project, "packages/db", &json!({"name": "@acme/db"})), None);
        write(
            project,
            "package.json",
            r#"{"workspaces": ["packages/*"], "scripts": {"generate": "x"}}"#,
        );
        let text = message(project, &json!({"name": "@acme/db"}));
        assert!(
            text.contains(r#"(its workspace root's generate script, `run: ["yarn","run","generate"]`) in "#),
            "{text}"
        );
        // A nested workspace's root, not the project's.
        write(project, "package.json", r#"{"scripts": {"generate": "x"}}"#);
        write(
            project,
            "packages/package.json",
            r#"{"workspaces": ["db"], "scripts": {"codegen": "y"}}"#,
        );
        let text = message(project, &json!({"name": "@acme/db"}));
        assert!(
            text.contains(r#"(its workspace root's codegen script, `run: ["yarn","run","codegen"]`, `directory: packages`) in "#),
            "{text}"
        );
    }

    #[test]
    fn a_bundler_query_on_a_committed_file_needs_nothing_generated() {
        let project = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(project.path().join("x/src")).unwrap();
        std::fs::write(
            project.path().join("x/src/embed.ts"),
            "import css from \"./embed.css?inline\";\nimport raw from \"./shape.ts?raw\";\nexport { css, raw };",
        )
        .unwrap();
        let tracked: Vec<String> = ["x/src/embed.ts", "x/src/embed.css", "x/src/shape.ts"].map(String::from).to_vec();
        let manifest = json!({"name": "x", "scripts": {"tailwind": "tailwindcss --output ./src/tailwind.generated.css"}});
        assert_eq!(
            ungenerated(project.path(), &tracked, "x", &manifest, &["x/src/embed.ts".to_owned()]),
            None
        );
        // Nor is it followed: the imports of a module imported as text aren't the API's.
        std::fs::write(project.path().join("x/src/shape.ts"), "import { t } from \"./generated/types\";").unwrap();
        assert_eq!(
            ungenerated(project.path(), &tracked, "x", &manifest, &["x/src/embed.ts".to_owned()]),
            None
        );
    }
}
