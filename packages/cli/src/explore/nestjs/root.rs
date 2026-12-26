//! What the `nestjs-di` loader loads, for the build need rule ([`super::super::typescript::unbuilt_package`]): the
//! application's root module, the class its bootstrap file passes to `NestFactory`, read with the compiler options
//! nearest it, and the modules it imports as Node does, never the bootstrap file itself, which never runs, nor tests.

use super::directory;
use crate::explore::typescript::{Mode, Reader, test_source, tsconfig, unbuilt_package};
use serde_json::Value;
use std::path::Path;
use std::sync::LazyLock;

/// The build needs of the application in the package `application` of the project at `project`, whose bootstrap file
/// (or, when `inputs.module` names one, root module file) is `entry` and detected modules `matched` (among `files`;
/// `tracked` lists every committed file), configured by the adopted definition's `inputs`.
pub(super) fn unbuilt(
    project: &Path,
    files: &[String],
    tracked: &[String],
    application: &str,
    entry: Option<&str>,
    matched: &[(&str, &String)],
    inputs: Option<&Value>,
) -> Vec<Value> {
    let root = root_module(project, files, entry, matched, inputs);
    let tsconfig = inputs
        .and_then(|inputs| inputs["tsconfig"].as_str())
        .map(str::to_owned)
        .or_else(|| nearest_tsconfig(files, root.as_deref().map_or("", directory)));
    // A root module `inputs.module` names loads; only a bootstrap file doesn't.
    let bootstrap = entry.filter(|_| module(inputs).is_none());
    // What the loader loads, each source in its own module system.
    let package = mode(project, application);
    let mut imports: Vec<(Reader, Vec<String>)> = [Mode::Require, Mode::Import].map(|mode| (Reader::Node(mode), Vec::new())).into();
    // Every committed source, vendored and generated ones too, the root module first so others never crowd it out.
    let sources = root
        .iter()
        .chain(tracked.iter().filter(|file| Some(*file) != root.as_ref()))
        .filter(|file| application.is_empty() || file.starts_with(&format!("{application}/")))
        .filter(|file| !file.split('/').any(|segment| segment == INSTALLED))
        .filter(|file| loads(file, bootstrap) && Reader::Node(package).reads(file))
        .take(MOST_READ);
    for file in sources {
        let Ok(text) = std::fs::read_to_string(project.join(file)) else {
            continue;
        };
        let reader = Reader::Node(package.of_file(file));
        if let Some((_, specifiers)) = imports.iter_mut().find(|(known, _)| *known == reader) {
            specifiers.extend(reader.imports(&text));
        }
    }
    unbuilt_package(project, files, tracked, application, tsconfig.as_deref(), &imports)
}

/// Sources read for their imports at most.
const MOST_READ: usize = 2_000;

/// The directory installed packages are in, whose sources are none of the application's.
const INSTALLED: &str = "node_modules";

/// The module system the application's package loads as, from its `package.json`; CommonJS when it can't be read.
fn mode(project: &Path, application: &str) -> Mode {
    let manifest = tsconfig::join(application, "package.json").unwrap_or_else(|| "package.json".to_owned());
    std::fs::read_to_string(project.join(manifest))
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(text.trim_start_matches('\u{feff}')).ok())
        .map_or(Mode::Require, |manifest| Mode::of(&manifest))
}

/// Whether the loader may load `file`: anything but the bootstrap file `entry`, which it reads for the root module but
/// never runs, and tests ([`test_source`]). Files no module imports are counted too: the import graph isn't followed.
fn loads(file: &str, entry: Option<&str>) -> bool {
    Some(file) != entry && !test_source(file)
}

/// The root module file `inputs.module` names (`<file>#<class>`), if it names one.
fn module(inputs: Option<&Value>) -> Option<&str> {
    inputs
        .and_then(|inputs| inputs["module"].as_str())
        .and_then(|module| module.split('#').next())
        .filter(|file| !file.is_empty())
}

/// The class a bootstrap file passes to `NestFactory`.
static FACTORY: LazyLock<Option<regex::Regex>> = LazyLock::new(|| {
    regex::Regex::new(r"NestFactory\s*\.\s*(?:create|createApplicationContext|createMicroservice)\s*(?:<[^>]*>)?\s*\(\s*([A-Za-z_$][\w$]*)")
        .ok()
});

/// An import from a relative path: its bindings and its specifier.
static RELATIVE_IMPORT: LazyLock<Option<regex::Regex>> =
    LazyLock::new(|| regex::Regex::new(r#"import\s+([^;]*?)\s*from\s*['"](\.{1,2}/[^'"\n]+)['"]"#).ok());

/// The application's root module file, whose nearest tsconfig the loader reads by default: the file `inputs.module`
/// names, else the detected module (among `matched`) the bootstrap file `entry` imports, by a relative path, the class
/// it passes to `NestFactory` from (else the first it imports), else the bootstrap file itself. An import through a
/// `paths` alias isn't followed.
fn root_module(
    project: &Path,
    files: &[String],
    entry: Option<&str>,
    matched: &[(&str, &String)],
    inputs: Option<&Value>,
) -> Option<String> {
    if let Some(module) = module(inputs) {
        return Some(module.to_owned());
    }
    let entry = entry?;
    // An unreadable bootstrap file names no root module: it stands in.
    let Ok(text) = std::fs::read_to_string(project.join(entry)) else {
        return Some(entry.to_owned());
    };
    let class = FACTORY
        .as_ref()
        .and_then(|factory| factory.captures(&text))
        .map(|found| found[1].to_owned());
    let module = |specifier: &str| {
        let path = tsconfig::join(directory(entry), specifier)?;
        let stem = path.strip_suffix(".js").unwrap_or(&path).to_owned();
        matched
            .iter()
            .map(|(_, file)| file.as_str())
            .find(|file| {
                [format!("{stem}.ts"), format!("{stem}/index.ts")]
                    .iter()
                    .any(|candidate| candidate == file)
            })
            .filter(|file| files.iter().any(|listed| listed == file))
    };
    let imports: Vec<(String, String)> = RELATIVE_IMPORT
        .as_ref()
        .into_iter()
        .flat_map(|pattern| pattern.captures_iter(&text))
        .map(|found| (found[1].to_owned(), found[2].to_owned()))
        .collect();
    let binds = |bindings: &str, class: &str| {
        bindings
            .split(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$'))
            .any(|word| word == class)
    };
    let root = class
        .and_then(|class| {
            imports
                .iter()
                .filter(|(bindings, _)| binds(bindings, &class))
                .find_map(|(_, specifier)| module(specifier))
        })
        .or_else(|| imports.iter().find_map(|(_, specifier)| module(specifier)));
    Some(root.unwrap_or(entry).to_owned())
}

/// The tsconfig the extractor reads when no `inputs.tsconfig` names one: the nearest `tsconfig.json` among `files` in
/// the directory `start` (the root module's) or above it.
fn nearest_tsconfig(files: &[String], start: &str) -> Option<String> {
    let mut directory = start;
    loop {
        let candidate = tsconfig::join(directory, "tsconfig.json").unwrap_or_else(|| "tsconfig.json".to_owned());
        if files.contains(&candidate) {
            return Some(candidate);
        }
        if directory.is_empty() {
            return None;
        }
        directory = super::directory(directory);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_default_tsconfig_is_the_one_nearest_the_root_module() {
        let root = tempfile::tempdir().unwrap();
        let write = |path: &str, text: &str| {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        // The class passed to NestFactory, not the first module imported.
        write(
            "server/src/main.ts",
            "import {ConfigModule} from './config/config.module'\nimport {AppModule} from './app/app.module.js'\nNestFactory.create<NestApplication>(AppModule)\n",
        );
        let files: Vec<String> = [
            "server/src/main.ts",
            "server/src/app/app.module.ts",
            "server/src/app/tsconfig.json",
            "server/src/config/config.module.ts",
            "server/src/config/tsconfig.json",
            "server/tsconfig.json",
        ]
        .map(str::to_owned)
        .into();
        let matched: Vec<(&str, &String)> = vec![("**/*.module.ts", &files[3]), ("**/*.module.ts", &files[1])];
        let found = root_module(root.path(), &files, Some("server/src/main.ts"), &matched, None).unwrap();
        assert_eq!(found, "server/src/app/app.module.ts");
        assert_eq!(
            nearest_tsconfig(&files, directory(&found)).as_deref(),
            Some("server/src/app/tsconfig.json")
        );
        // `inputs.module` names it, and without either the bootstrap file stands in.
        let inputs = json!({"module": "server/lib/root.module.ts#Root"});
        let named = root_module(root.path(), &files, None, &matched, Some(&inputs));
        assert_eq!(named.as_deref(), Some("server/lib/root.module.ts"));
        assert_eq!(nearest_tsconfig(&files, "server/lib").as_deref(), Some("server/tsconfig.json"));
        write("server/src/main.ts", "import {AppModule} from '@app/app.module'\n");
        let aliased = root_module(root.path(), &files, Some("server/src/main.ts"), &matched, None);
        assert_eq!(aliased.as_deref(), Some("server/src/main.ts"));
    }

    #[test]
    fn a_root_module_inputs_module_names_is_scanned() {
        let root = tempfile::tempdir().unwrap();
        let write = |path: &str, text: &str| {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write("packages/sdk/package.json", r#"{"name": "@acme/sdk", "main": "dist/index.js"}"#);
        write(
            "server/package.json",
            r#"{"name": "server", "dependencies": {"@acme/sdk": "workspace:*"}}"#,
        );
        write(
            "server/src/app.module.ts",
            "import {sdk} from '@acme/sdk'\nexport class AppModule {}\n",
        );
        let files: Vec<String> = ["packages/sdk/package.json", "server/package.json", "server/src/app.module.ts"]
            .map(str::to_owned)
            .into();
        let inputs = json!({"module": "server/src/app.module.ts#AppModule"});
        let entry = Some("server/src/app.module.ts");
        let found = unbuilt(root.path(), &files, &files, "server", entry, &[], Some(&inputs));
        assert_eq!(found.len(), 1, "{found:?}");
        // The same file as a bootstrap file is read for its root module, not loaded.
        assert!(unbuilt(root.path(), &files, &files, "server", entry, &[], None).is_empty());
    }

    #[test]
    fn the_root_module_and_vendored_sources_are_scanned_first_and_too() {
        let root = tempfile::tempdir().unwrap();
        let write = |path: &str, text: &str| {
            let path = root.path().join(path);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        };
        write("packages/sdk/package.json", r#"{"name": "@acme/sdk", "main": "dist/index.js"}"#);
        write("packages/shim/package.json", r#"{"name": "@acme/shim", "main": "dist/index.js"}"#);
        write(
            "server/package.json",
            r#"{"name": "server", "dependencies": {"@acme/sdk": "workspace:*", "@acme/shim": "workspace:*"}}"#,
        );
        write(
            "server/src/zapp.module.ts",
            "import {sdk} from '@acme/sdk'\nexport class AppModule {}\n",
        );
        write("server/src/vendor/shim.js", "require('@acme/shim')\n");
        // More sources sorting before the root module than are read.
        let mut tracked: Vec<String> = (0..MOST_READ).map(|index| format!("server/src/a/{index:04}.ts")).collect();
        tracked.extend(
            [
                "packages/sdk/package.json",
                "packages/shim/package.json",
                "server/package.json",
                "server/src/vendor/shim.js",
                "server/src/zapp.module.ts",
            ]
            .map(str::to_owned),
        );
        // Detection's listing leaves vendored files out; the loader doesn't.
        let files: Vec<String> = tracked.iter().filter(|file| !file.contains("/vendor/")).cloned().collect();
        let inputs = json!({"module": "server/src/zapp.module.ts#AppModule"});
        let found = unbuilt(
            root.path(),
            &files,
            &tracked,
            "server",
            Some("server/src/zapp.module.ts"),
            &[],
            Some(&inputs),
        );
        let messages: Vec<&str> = found.iter().map(|need| need["message"].as_str().unwrap()).collect();
        assert!(
            messages.iter().any(|message| message.starts_with("its sources import @acme/sdk")),
            "{messages:?}"
        );
        tracked.retain(|file| !file.starts_with("server/src/a/"));
        let found = unbuilt(
            root.path(),
            &files,
            &tracked,
            "server",
            Some("server/src/zapp.module.ts"),
            &[],
            Some(&inputs),
        );
        assert_eq!(found.len(), 2, "{found:?}");
    }

    #[test]
    fn the_loader_never_loads_the_bootstrap_file_or_tests() {
        let entry = Some("server/src/main.ts");
        assert!(!loads("server/src/main.ts", entry));
        assert!(!loads("server/src/app.service.spec.ts", entry));
        assert!(!loads("server/test/app.e2e-spec.ts", entry));
        assert!(loads("server/src/app.module.ts", entry));
        assert!(loads("server/src/legacy/service.mjs", entry));
    }
}
