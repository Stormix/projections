//! Where a client configuration's server runs and whether what it runs is the project's own code: its working
//! directory, and its command and arguments read against the project's files.

use super::name_of;

/// A configuration's `cwd` as a project-relative directory (`""` or ending in `/`): `${workspaceFolder}/servers/notes`
/// or `servers/notes`. `None` for one outside the project or that only a person can resolve.
pub(super) fn working_directory(cwd: &str) -> Option<String> {
    let path = match cwd.strip_prefix("${workspaceFolder}") {
        Some(rest) => rest.trim_start_matches(['/', '\\']),
        None => cwd,
    };
    let path = path.trim_start_matches("./").trim_end_matches(['/', '\\']);
    if path.contains("${") || path.starts_with("..") || path.starts_with('/') || path.contains(':') {
        return None;
    }
    Some(if path.is_empty() { String::new() } else { format!("{path}/") })
}

/// What a file with one of these extensions holds is data or configuration a server reads, not code it runs.
const DATA_EXTENSIONS: [&str; 16] = [
    "json", "jsonc", "json5", "yaml", "yml", "toml", "ini", "env", "txt", "md", "csv", "xml", "lock", "db", "sqlite", "sql",
];

/// The toolchains that build and run a directory they're given: `go run ./cmd/server`, `dotnet run --project server`.
const DIRECTORY_RUNNERS: [&str; 2] = ["go", "dotnet"];

/// Whether a command's argument is the project's code it runs: a script (`server.mjs`, `bin/server`), or a directory a
/// toolchain builds. A configuration file or a directory given to someone else's server (`--config config.json`,
/// `./docs`) is what that server reads.
pub(super) fn runs_code(command: &str, part: &str, directory: &str, files: &[String]) -> bool {
    let path = part.rsplit(['/', '\\']).next().unwrap_or(part);
    let data = path
        .rsplit_once('.')
        .is_some_and(|(_, extension)| DATA_EXTENSIONS.contains(&extension.to_ascii_lowercase().as_str()));
    let file = names_a_file(part, directory, files);
    let runner = DIRECTORY_RUNNERS.contains(&name_of(command));
    names_a_path(part, directory, files) && !data && (file || runner)
}

/// Whether a command's part names a file of the project (not a directory), as [`names_a_path`] reads it.
fn names_a_file(part: &str, directory: &str, files: &[String]) -> bool {
    files.contains(&project_path(part, directory))
}

/// The project-relative path a command's part names, from where it runs (`directory`) or `${workspaceFolder}`.
fn project_path(part: &str, directory: &str) -> String {
    let (base, path) = match part.strip_prefix("${workspaceFolder}") {
        Some(rest) => ("", rest.trim_start_matches(['/', '\\'])),
        None => (directory, part),
    };
    format!("{base}{}", path.trim_start_matches("./"))
}

/// Node's options that take the next argument as their value unless written `--name=value` (`--require ./setup.cjs`,
/// `--diagnostic-dir logs`), so it is no script: those `node --help` lists with a value.
const NODE_VALUED: [&str; 80] = [
    "-r",
    "--require",
    "--import",
    "--loader",
    "--experimental-loader",
    "-C",
    "--conditions",
    "--allow-fs-read",
    "--allow-fs-write",
    "--bench-isolation",
    "--bench-name-pattern",
    "--bench-reporter",
    "--bench-reporter-destination",
    "--bench-samples",
    "--bench-warmup",
    "--build-sea",
    "--build-snapshot-config",
    "--cpu-prof-dir",
    "--cpu-prof-interval",
    "--cpu-prof-name",
    "--debug-port",
    "--diagnostic-dir",
    "--disable-proto",
    "--disable-warning",
    "--dns-result-order",
    "--env-file",
    "--env-file-if-exists",
    "--experimental-package-map",
    "--experimental-sea-config",
    "--experimental-test-tag-filter",
    "--heap-prof-dir",
    "--heap-prof-interval",
    "--heap-prof-name",
    "--heapsnapshot-near-heap-limit",
    "--heapsnapshot-signal",
    "--icu-data-dir",
    "--input-type",
    "--inspect-port",
    "--inspect-publish-uid",
    "--localstorage-file",
    "--max-http-header-size",
    "--max-old-space-size-percentage",
    "--network-family-autoselection-attempt-timeout",
    "--openssl-config",
    "--process-timeout",
    "--redirect-warnings",
    "--report-dir",
    "--report-directory",
    "--report-filename",
    "--report-signal",
    "--secure-heap",
    "--secure-heap-min",
    "--snapshot-blob",
    "--test-concurrency",
    "--test-coverage-branches",
    "--test-coverage-exclude",
    "--test-coverage-functions",
    "--test-coverage-include",
    "--test-coverage-lines",
    "--test-global-setup",
    "--test-name-pattern",
    "--test-random-seed",
    "--test-reporter",
    "--test-reporter-destination",
    "--test-rerun-failures",
    "--test-shard",
    "--test-skip-pattern",
    "--test-timeout",
    "--title",
    "--tls-cipher-list",
    "--tls-keylog",
    "--trace-event-categories",
    "--trace-event-file-pattern",
    "--trace-require-module",
    "--unhandled-rejections",
    "--use-largepages",
    "--v8-pool-size",
    "--vfs-load",
    "--watch-kill-signal",
    "--watch-path",
];

/// Node's options whose value is a module it loads before the script (`--require ./setup.cjs`, `--import ./register.mjs`).
const NODE_PRELOADS: [&str; 5] = ["-r", "--require", "--import", "--loader", "--experimental-loader"];

/// Node's options that run code they are given, or a package's script (`--run`), instead of a script file, after which
/// every argument is theirs.
const NODE_EVALUATES: [&str; 5] = ["-e", "--eval", "-p", "--print", "--run"];

mod url;

use url::url_path;

/// Node's options whose value is a module it preloads with `require`, which resolves it as CommonJS does.
const NODE_REQUIRES: [&str; 2] = ["-r", "--require"];

/// Node's options whose value is a condition it resolves packages' `exports` with (`--conditions=development`).
const NODE_CONDITIONS: [&str; 2] = ["-C", "--conditions"];

/// What CommonJS tries after a path that names no file exactly: its extensions.
const REQUIRE_EXTENSIONS: [&str; 3] = [".js", ".json", ".node"];

/// What CommonJS tries in a directory, after the `main` its `package.json` names: its index.
const REQUIRE_INDEXES: [&str; 3] = ["/index.js", "/index.json", "/index.node"];

/// TypeScript loaders a `node` command can preload (`--import tsx`, `-r ts-node/register`), which resolve an import of a
/// source's output (`./x.js`) to the source (`x.ts`).
const TYPESCRIPT_LOADERS: [&str; 7] = [
    "tsx",
    "ts-node",
    "@swc-node/register",
    "@esbuild-kit",
    "esbuild-register",
    "jiti",
    "@swc/register",
];

/// Whether a `node` command preloads one of the [`TYPESCRIPT_LOADERS`]: an option's value (`--import tsx`,
/// `--loader=ts-node/esm`) that names one, or a subpath of one.
pub(super) fn typescript_loader(command: &str, arguments: &[&str]) -> bool {
    if name_of(command) != "node" {
        return false;
    }
    let loader = |value: &str| {
        TYPESCRIPT_LOADERS
            .iter()
            .any(|loader| value == *loader || value.strip_prefix(loader).is_some_and(|rest| rest.starts_with('/')))
    };
    node_parts(arguments)
        .0
        .iter()
        .any(|(option, value)| NODE_PRELOADS.contains(option) && value.is_some_and(loader))
}

/// A `node` command's own options that take a value, each with its value, and its entry script: the first argument
/// that isn't an option or an option's value, or the one after `--`. What follows the script, or code it evaluates, is
/// the server's, never Node's.
fn node_parts<'a>(arguments: &[&'a str]) -> (Vec<(&'a str, Option<&'a str>)>, Option<&'a str>) {
    let mut options = Vec::new();
    let mut parts = arguments.iter().copied();
    while let Some(part) = parts.next() {
        let (option, inline) = part.split_once('=').map_or((part, None), |(option, value)| (option, Some(value)));
        if part == "--" {
            return (options, parts.next());
        } else if NODE_EVALUATES.contains(&option) {
            break;
        } else if NODE_VALUED.contains(&option) {
            options.push((option, inline.or_else(|| parts.next())));
        } else if !part.starts_with('-') {
            return (options, Some(part));
        }
    }
    (options, None)
}

/// The `exports` conditions a `node` command adds, in order: each value of its own `--conditions` and `-C`.
pub(super) fn node_conditions(command: &str, arguments: &[&str]) -> Vec<String> {
    if name_of(command) != "node" {
        return vec![];
    }
    node_parts(arguments)
        .0
        .into_iter()
        .filter(|(option, _)| NODE_CONDITIONS.contains(option))
        .filter_map(|(_, value)| value.map(str::to_owned))
        .collect()
}

/// The project's scripts a `node` command runs, project-relative: each module it preloads that is code of the project
/// (`--import`'s exactly as [`runs_code`] reads it, `--require`'s as CommonJS resolves it: [`required`]), then its entry
/// script, the first argument that isn't an option or an option's
/// value, when that is code of the project. None for another program.
pub(super) fn node_scripts(
    command: &str,
    arguments: &[&str],
    directory: &str,
    files: &[String],
    read: &dyn Fn(&str) -> Option<String>,
) -> Vec<String> {
    if name_of(command) != "node" {
        return vec![];
    }
    // A path from where the command runs (`../setup.mjs` too), as the project's file it names, when that is code.
    let code = |part: &str| {
        let path = normalized(&project_path(part, directory))?;
        runs_code(command, &path, "", files).then_some(path)
    };
    let (options, script) = node_parts(arguments);
    let mut scripts = Vec::new();
    for (option, value) in options {
        if NODE_REQUIRES.contains(&option) {
            scripts.extend(value.and_then(|value| required(value, directory, files, read)));
        } else if NODE_PRELOADS.contains(&option) {
            scripts.extend(value.and_then(url_path).and_then(|path| code(&path)));
        }
    }
    scripts.extend(script.and_then(code));
    scripts
}

/// Whether a command's part names a file or directory of the project: `${workspaceFolder}/server.mjs`, or, from where it
/// runs (`directory`), `./cmd/server` or `dist/index.js`.
pub(super) fn names_a_path(part: &str, directory: &str, files: &[String]) -> bool {
    let (base, path) = match part.strip_prefix("${workspaceFolder}") {
        Some(rest) => ("", rest.trim_start_matches(['/', '\\'])),
        None => (directory, part),
    };
    let path = path.trim_start_matches("./").trim_end_matches('/');
    if path.is_empty() || path.starts_with('-') || path.contains("${") || path.starts_with("..") || path.starts_with('/') {
        return false;
    }
    let path = format!("{base}{path}");
    let inside = format!("{path}/");
    files.iter().any(|file| *file == path || file.starts_with(&inside))
}

/// Whether a command runs the project's own package with its toolchain, in the directory it runs in: `cargo run`,
/// `uv run`, `dotnet run`, or a script of the package.json there.
pub(super) fn runs_a_project(command: &str, arguments: &[&str], directory: &str, files: &[String]) -> bool {
    let has = |manifest: &str| files.iter().any(|file| *file == format!("{directory}{manifest}"));
    let first = arguments.first().copied();
    let project = |file: &String| {
        file.strip_prefix(directory)
            .is_some_and(|name| !name.contains('/') && name.ends_with(".csproj"))
    };
    match command {
        "cargo" => first == Some("run") && has("Cargo.toml"),
        "uv" => first == Some("run") && has("pyproject.toml"),
        "dotnet" => first == Some("run") && files.iter().any(project),
        "npm" | "pnpm" | "yarn" | "bun" => matches!(first, Some("run" | "start")) && has("package.json"),
        _ => false,
    }
}

/// The project's code a `--require` preload (`./setup`, `../setup`, from where the command runs) loads, as CommonJS
/// resolves it: the path, then with each of [`REQUIRE_EXTENSIONS`], then, for a directory, the `main` its committed
/// `package.json` names (read with `read`), probed the same way, then its index ([`REQUIRE_INDEXES`]). `None` for a
/// package's (`dotenv/config`), one that leaves the project, or one that is data.
fn required(part: &str, directory: &str, files: &[String], read: &dyn Fn(&str) -> Option<String>) -> Option<String> {
    if !(matches!(part, "." | "..") || ["./", "../", "${workspaceFolder}"].iter().any(|start| part.starts_with(start))) {
        return None;
    }
    let path = normalized(&project_path(part, directory))?;
    // The project's root (`--require ..` from a subdirectory) is a directory: its manifest and index, no file of its own.
    let probed = |path: &str| -> Vec<String> {
        (!path.is_empty())
            .then(|| std::iter::once(path.to_owned()).chain(REQUIRE_EXTENSIONS.iter().map(|probe| format!("{path}{probe}"))))
            .into_iter()
            .flatten()
            .collect()
    };
    let indexes = |path: &str| -> Vec<String> {
        REQUIRE_INDEXES
            .iter()
            .map(|index| format!("{path}{index}").trim_start_matches('/').to_owned())
            .collect()
    };
    let manifest = format!("{path}/package.json").trim_start_matches('/').to_owned();
    let main = files
        .contains(&manifest)
        .then(|| read(&manifest))
        .flatten()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(text.trim_start_matches('\u{feff}')).ok())
        .and_then(|manifest| normalized(&format!("{path}/{}", manifest["main"].as_str()?)));
    let mut candidates = probed(&path);
    if let Some(main) = main {
        candidates.extend(probed(&main));
        candidates.extend(indexes(&main));
    }
    candidates.extend(indexes(&path));
    candidates
        .into_iter()
        .find(|file| files.contains(file))
        .filter(|file| runs_code("node", file, "", files))
}

/// `path` with its `.` and `..` segments resolved, project-relative; `None` when it leaves the project.
fn normalized(path: &str) -> Option<String> {
    let mut parts: Vec<&str> = vec![];
    for part in path.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            part => parts.push(part),
        }
    }
    Some(parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_typescript_loader_is_one_node_preloads_among_its_own_options() {
        assert!(typescript_loader("node", &["--import", "tsx", "src/server.ts"]));
        assert!(typescript_loader("node", &["--loader=ts-node/esm", "src/server.ts"]));
        assert!(!typescript_loader("node", &["--import", "./tsx-like.mjs", "src/server.ts"]));
        // After the script, or as another option's value, it is the server's argument, not Node's loader.
        assert!(!typescript_loader("node", &["src/server.ts", "--import", "tsx"]));
        assert!(!typescript_loader("node", &["--title", "--import", "src/server.ts"]));
    }

    #[test]
    fn a_node_commands_conditions_are_its_own_options_values() {
        let arguments = ["--conditions=development", "-C", "edge", "server.mjs", "--conditions", "test"];
        assert_eq!(node_conditions("node", &arguments), ["development", "edge"]);
        assert!(node_conditions("deno", &arguments).is_empty());
    }

    #[test]
    fn a_require_preload_of_a_directory_loads_its_index() {
        let files = ["index.js".to_owned(), "server/main.mjs".to_owned()];
        let scripts = node_scripts("node", &["--require", "..", "main.mjs"], "server/", &files, &|_| None);
        assert_eq!(scripts, ["index.js", "server/main.mjs"]);
    }

    #[test]
    fn an_es_modules_preload_names_its_decoded_path() {
        let files = ["setup hook.mjs".to_owned(), "server.mjs".to_owned()];
        let scripts = node_scripts("node", &["--import", "./setup%20hook.mjs?v=1", "server.mjs"], "", &files, &|_| None);
        assert_eq!(scripts, ["setup hook.mjs", "server.mjs"]);
        assert_eq!(url_path("./a%2Fb.mjs"), None);
    }
}
