//! A package's own server, where no client configuration names one: a Node package's committed `bin`, or a uv-managed
//! Python package's script.

use super::{EntryPoint, MANIFESTS, directory_of, node_sdk};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

/// A Node package's server: its `bin` (the one named like the package or for MCP, else the first) when the package
/// depends on an MCP SDK, its own sources start a stdio server ([`serves_stdio`]) and the bin's file is committed, run
/// with `node` from the package's directory.
pub(super) fn node_bin(file: &str, files: &[String], read: &dyn Fn(&str) -> Option<String>) -> Option<EntryPoint> {
    let manifest = projections_extractor_sdk::parse_json(&read(file)?).ok()?;
    node_sdk(&manifest)?;
    let package = manifest["name"].as_str().unwrap_or_default();
    let short = package.rsplit('/').next().unwrap_or(package);
    let bins: Vec<(String, &str)> = match &manifest["bin"] {
        Value::String(target) => vec![(short.to_owned(), target.as_str())],
        Value::Object(map) => {
            let mut bins: Vec<(String, &str)> = map
                .iter()
                .filter_map(|(name, target)| Some((name.clone(), target.as_str()?)))
                .collect();
            bins.sort_by_key(|(name, _)| (name != short && !name.contains("mcp"), name.clone()));
            bins
        }
        _ => vec![],
    };
    let directory = directory_of(file);
    let (name, target) = bins.into_iter().find(|(_, target)| {
        let target = target.trim_start_matches("./");
        files.iter().any(|listed| listed == &format!("{directory}{target}"))
    })?;
    let target = target.trim_start_matches("./");
    if !serves_stdio(directory, &format!("{directory}{target}"), files, read) {
        return None;
    }
    let mut inputs = json!({"command": ["node", target]});
    if !directory.is_empty() {
        inputs["directory"] = json!(directory.trim_end_matches('/'));
    }
    Some(EntryPoint {
        name: if name.is_empty() { "server".to_owned() } else { name },
        inputs,
        file: file.to_owned(),
        scripts: vec![format!("{directory}{target}")],
        remaps: false,
        conditions: vec![],
    })
}

/// What in a source file says it starts a stdio MCP server: the official SDKs' stdio server transport
/// (`StdioServerTransport`, from `@modelcontextprotocol/sdk/server/stdio.js` or `@modelcontextprotocol/server`), or
/// FastMCP started on stdio by name. A client's `StdioClientTransport`, or a server only an HTTP transport serves,
/// isn't one.
static STDIO_SERVER: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\bStdioServerTransport\b|\btransportType\s*:\s*["']stdio["']"#).expect("valid pattern"));

/// A framework whose servers serve stdio unless they're given another transport.
struct Framework {
    /// An import of it.
    import: Regex,
    /// The transport a server is given, captured.
    transport: Regex,
}

/// The frameworks whose servers default to stdio: FastMCP (`server.start()`, unless its options' `transportType` is
/// `httpStream`, say) and mcp-framework (`new MCPServer()`, unless its `transport: { type: "http-stream" }`, say).
static STDIO_FRAMEWORKS: LazyLock<[Framework; 2]> = LazyLock::new(|| {
    let pattern = |expression: &str| Regex::new(expression).expect("valid pattern");
    [
        Framework {
            import: pattern(r#"["']fastmcp["']"#),
            transport: pattern(r#"\btransportType\s*:\s*["']([A-Za-z-]+)["']"#),
        },
        Framework {
            import: pattern(r#"["']mcp-framework["']"#),
            transport: pattern(r#"\btransport\s*:\s*\{\s*type\s*:\s*["']([A-Za-z-]+)["']"#),
        },
    ]
});

/// The extensions of the JavaScript and TypeScript sources a Node package's server is written in.
const SOURCE_EXTENSIONS: [&str; 8] = ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"];

/// The names, before their extension, of a package's standalone test files (`test.js`, `tests.ts`, `spec.mjs`).
const TEST_FILE_STEMS: [&str; 3] = ["test", "tests", "spec"];

/// Directories of a package's dependencies and tests: a stdio server in a test fixture (one a client's tests start to
/// connect to) isn't the package's.
const NOT_THE_PACKAGES_SERVER: [&str; 9] = [
    "node_modules",
    "__tests__",
    "__mocks__",
    "test",
    "tests",
    "spec",
    "fixture",
    "fixtures",
    "e2e",
];

/// Whether the Node package in `directory` starts a stdio server itself: its bin's file (`bin`), or one of its own
/// JavaScript or TypeScript sources outside its tests and the packages nested in it, starts one ([`starts_stdio_server`]). A package
/// that depends on an MCP SDK only to connect to servers (`@modelcontextprotocol/sdk/client/...`), or that serves MCP
/// over HTTP from a larger application, doesn't, so its `bin` isn't a server explore can start.
fn serves_stdio(directory: &str, bin: &str, files: &[String], read: &dyn Fn(&str) -> Option<String>) -> bool {
    let nested: Vec<&str> = files
        .iter()
        .filter_map(|file| file.strip_prefix(directory)?.strip_suffix("package.json"))
        .filter(|nested| nested.ends_with('/'))
        .collect();
    let own = |file: &&String| {
        file.strip_prefix(directory)
            .is_some_and(|relative| own_source(relative) && !nested.iter().any(|nested| relative.starts_with(nested)))
    };
    std::iter::once(bin)
        .chain(files.iter().filter(own).map(String::as_str))
        .any(|file| read(file).is_some_and(|text| starts_stdio_server(&text)))
}

/// Whether a source file's `text` starts a stdio server: it uses [`STDIO_SERVER`], or imports one of the
/// [`STDIO_FRAMEWORKS`] without giving it a transport other than stdio.
fn starts_stdio_server(text: &str) -> bool {
    if STDIO_SERVER.is_match(text) {
        true
    } else {
        STDIO_FRAMEWORKS.iter().any(|framework| {
            framework.import.is_match(text) && framework.transport.captures_iter(text).all(|transport| &transport[1] == "stdio")
        })
    }
}

/// Whether a package-relative file is one of the package's own JavaScript or TypeScript sources: not a test
/// (`*.test.ts`, `*.spec.js`, `test.js`) or in a directory of its dependencies or tests.
fn own_source(relative: &str) -> bool {
    let mut parts = relative.rsplit('/');
    let name = parts.next().unwrap_or(relative);
    let source = name
        .rsplit_once('.')
        .is_some_and(|(_, extension)| SOURCE_EXTENSIONS.contains(&extension));
    let stem = name.split('.').next().unwrap_or(name);
    let test = name.contains(".test.") || name.contains(".spec.") || TEST_FILE_STEMS.contains(&stem);
    source && !test && !parts.any(|directory| NOT_THE_PACKAGES_SERVER.contains(&directory))
}

/// A Python package's server: its first `[project.scripts]` entry, run with `uv run` from the package's directory,
/// when the package depends on the Python MCP SDK and has a `uv.lock`.
pub(super) fn python_script(file: &str, files: &[String], read: &dyn Fn(&str) -> Option<String>) -> Option<EntryPoint> {
    let directory = directory_of(file);
    if !files.iter().any(|listed| listed == &format!("{directory}uv.lock")) {
        return None;
    }
    let text = read(file)?;
    if !MANIFESTS[0].sdk.is_match(&text) {
        return None;
    }
    let script = scripts(&text).into_iter().next()?;
    let mut inputs = json!({"command": ["uv", "run", script]});
    if !directory.is_empty() {
        inputs["directory"] = json!(directory.trim_end_matches('/'));
    }
    Some(EntryPoint {
        name: script.to_owned(),
        inputs,
        file: file.to_owned(),
        scripts: vec![],
        remaps: false,
        conditions: vec![],
    })
}

/// The names `[project.scripts]` declares, in order.
fn scripts(pyproject: &str) -> Vec<&str> {
    static ENTRY: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"^\s*"?([A-Za-z0-9][A-Za-z0-9._-]*)"?\s*="#).expect("valid pattern"));
    let mut names = Vec::new();
    let mut inside = false;
    for line in pyproject.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            inside = trimmed == "[project.scripts]";
            continue;
        }
        if inside && let Some(captures) = ENTRY.captures(line) {
            names.extend(captures.get(1).map(|name| name.as_str()));
        }
    }
    names
}
