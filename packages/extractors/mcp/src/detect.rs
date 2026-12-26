//! Which servers a repository can be projected for without asking anyone: what `projections explore` proposes. A
//! project is an MCP server when it depends on an MCP SDK or publishes a server manifest (`server.json`), and it is
//! proposed only where a stdio entry point that runs the repository's own code can be identified: a server its MCP
//! client configuration starts from the repository, the committed `bin` of a Node package whose own sources start a
//! stdio server, or a Python package's script run with uv.

mod commands;
mod packages;

use crate::launch::{CONFIGURATION_FILES, parse_jsonc, servers, stdio_entry};
use commands::{names_a_path, node_scripts, runs_a_project, runs_code, working_directory};
use packages::{node_bin, python_script};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::LazyLock;

/// A dependency on an MCP SDK, or a server manifest, that says a project is an MCP server.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Signal {
    /// The manifest it was found in, project-relative.
    pub file: String,
    /// What it is: an SDK's package, or `server.json`.
    pub what: String,
}

/// A stdio server explore can propose.
#[derive(Debug, Clone, PartialEq)]
pub struct EntryPoint {
    /// The server's name: its configuration's, or its package's.
    pub name: String,
    /// The definition's inputs that start it.
    pub inputs: Value,
    /// The file it was identified from, project-relative.
    pub file: String,
    /// The project-relative scripts it runs with `node`, when it runs any: a Node package's `bin`, or the modules a
    /// configuration's `node` command preloads, then its entry script. What they import must be there at every
    /// revision.
    pub scripts: Vec<String>,
    /// Whether its `node` command preloads a TypeScript loader (`--import tsx`), which resolves an import of a source's
    /// output (`./x.js`) to the source (`x.ts`).
    pub remaps: bool,
    /// The `exports` conditions its `node` command adds (`--conditions=development`, `-C development`), which Node
    /// resolves a package's `exports` with beside its own.
    pub conditions: Vec<String>,
}

/// The TypeScript packages that make a Node package an MCP server.
pub const NODE_SDKS: [&str; 4] = [
    "@modelcontextprotocol/sdk",
    "@modelcontextprotocol/server",
    "fastmcp",
    "mcp-framework",
];

/// A kind of manifest, by its file name, and what in it names an MCP SDK.
struct Manifest {
    named: fn(&str) -> bool,
    sdk: Regex,
    what: &'static str,
}

fn python_manifest(name: &str) -> bool {
    name == "pyproject.toml" || name == "Pipfile" || (name.starts_with("requirements") && name.ends_with(".txt"))
}

/// Each other ecosystem's manifests, the Python one first.
static MANIFESTS: LazyLock<[Manifest; 6]> = LazyLock::new(|| {
    let pattern = |expression: &str| Regex::new(expression).expect("valid pattern");
    [
        Manifest {
            named: python_manifest,
            sdk: pattern(r#"(?m)(^|["'\s])(mcp|fastmcp)(\[[^\]]*\])?\s*([<>=!~;,"']|$)"#),
            what: "the Python MCP SDK",
        },
        Manifest {
            named: |name| name == "go.mod",
            sdk: pattern(r"github\.com/(modelcontextprotocol/go-sdk|mark3labs/mcp-go)\b"),
            what: "a Go MCP SDK",
        },
        Manifest {
            named: |name| name == "Cargo.toml",
            sdk: pattern(r"(?m)^\s*(rmcp\s*=|\[(dev-)?dependencies\.rmcp\])"),
            what: "the Rust MCP SDK (rmcp)",
        },
        Manifest {
            named: |name| name.ends_with(".csproj"),
            sdk: pattern(r#"Include="ModelContextProtocol(\.[A-Za-z.]+)?""#),
            what: "the C# MCP SDK",
        },
        Manifest {
            named: |name| name == "pom.xml" || name == "build.gradle" || name == "build.gradle.kts",
            sdk: pattern(r"io\.modelcontextprotocol"),
            what: "the Java MCP SDK",
        },
        Manifest {
            named: |name| name == "server.json",
            sdk: pattern(r"modelcontextprotocol\.io/schemas/"),
            what: "an MCP server manifest (server.json)",
        },
    ]
});

/// The file name of a project-relative path.
fn name_of(file: &str) -> &str {
    file.rsplit('/').next().unwrap_or(file)
}

/// The directory of a project-relative path: `""` or ending in `/`.
fn directory_of(file: &str) -> &str {
    file.rfind('/').map_or("", |at| &file[..=at])
}

/// The Node SDK a package.json depends on, if any.
fn node_sdk(manifest: &Value) -> Option<&'static str> {
    ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"]
        .iter()
        .filter_map(|field| manifest.get(*field).and_then(Value::as_object))
        .find_map(|dependencies| NODE_SDKS.into_iter().find(|sdk| dependencies.contains_key(*sdk)))
}

/// The MCP SDKs and server manifests among `files` (project-relative, sorted), whose text `read` gives.
pub fn signals(files: &[String], read: &dyn Fn(&str) -> Option<String>) -> Vec<Signal> {
    let mut found = Vec::new();
    for file in files {
        let name = name_of(file);
        if name == "package.json" {
            let sdk = read(file)
                .and_then(|text| projections_extractor_sdk::parse_json(&text).ok())
                .and_then(|manifest| node_sdk(&manifest));
            if let Some(sdk) = sdk {
                found.push(Signal {
                    file: file.clone(),
                    what: sdk.to_owned(),
                });
            }
            continue;
        }
        let Some(manifest) = MANIFESTS.iter().find(|manifest| (manifest.named)(name)) else {
            continue;
        };
        if read(file).is_some_and(|text| manifest.sdk.is_match(&text)) {
            found.push(Signal {
                file: file.clone(),
                what: manifest.what.to_owned(),
            });
        }
    }
    found
}

/// The stdio servers among `files` that run the repository's own code: those the project's MCP client configurations
/// start from it, else each Node package's committed `bin` (where the package's own sources start a stdio server) and
/// each uv-managed Python package's script, of a package that depends on an MCP SDK. Nothing when the project has no
/// [`signals`].
pub fn entry_points(files: &[String], read: &dyn Fn(&str) -> Option<String>) -> Vec<EntryPoint> {
    if signals(files, read).is_empty() {
        return vec![];
    }
    let configured = configured(files, read);
    if !configured.is_empty() {
        return configured;
    }
    let mut found = Vec::new();
    for file in files {
        let entry = match name_of(file) {
            "package.json" => node_bin(file, files, read),
            "pyproject.toml" => python_script(file, files, read),
            _ => None,
        };
        found.extend(entry);
    }
    found
}

/// The stdio servers the project's own MCP client configurations start from the repository.
fn configured(files: &[String], read: &dyn Fn(&str) -> Option<String>) -> Vec<EntryPoint> {
    let mut found: Vec<EntryPoint> = Vec::new();
    for (file, _) in CONFIGURATION_FILES {
        if !files.iter().any(|listed| listed == file) {
            continue;
        }
        let Some(configuration) = read(file).and_then(|text| parse_jsonc(&text).ok()) else {
            continue;
        };
        for (name, entry) in servers(&configuration).into_iter().flatten() {
            let Ok(entry) = stdio_entry(entry) else {
                continue;
            };
            // Where it runs, as the project names it: a `cwd` outside the project, or that a person resolves, isn't followed.
            let Some(directory) = entry.directory.map_or(Some(String::new()), working_directory) else {
                continue;
            };
            let runs_here = names_a_path(entry.command, &directory, files)
                || entry.arguments.iter().any(|part| runs_code(entry.command, part, &directory, files))
                || runs_a_project(entry.command, &entry.arguments, &directory, files);
            // The same server in two clients' configurations is proposed once, from the first.
            if runs_here && !found.iter().any(|known| &known.name == name) {
                found.push(EntryPoint {
                    name: name.clone(),
                    inputs: json!({"configuration": {"file": file, "server": name}}),
                    file: file.to_owned(),
                    scripts: node_scripts(entry.command, &entry.arguments, &directory, files, read),
                    remaps: commands::typescript_loader(entry.command, &entry.arguments),
                    conditions: commands::node_conditions(entry.command, &entry.arguments),
                });
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    /// A source that starts a stdio server with the TypeScript SDK.
    const STDIO: &str = "import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';\n";

    fn project(files: &[(&str, &str)]) -> (Vec<String>, BTreeMap<String, String>) {
        let texts: BTreeMap<String, String> = files.iter().map(|(file, text)| ((*file).to_owned(), (*text).to_owned())).collect();
        (texts.keys().cloned().collect(), texts)
    }

    fn found(files: &[(&str, &str)]) -> Vec<EntryPoint> {
        let (listed, texts) = project(files);
        entry_points(&listed, &|file| texts.get(file).cloned())
    }

    #[test]
    fn a_configured_server_that_runs_the_repository_is_proposed() {
        let found = found(&[
            (
                "package.json",
                r#"{"dependencies": {"@modelcontextprotocol/sdk": "^1"}, "bin": "dist/index.js"}"#,
            ),
            ("src/server.ts", ""),
            ("config.json", "{}"),
            ("docs/notes.txt", ""),
            ("cmd/server/main.go", ""),
            (
                ".vscode/mcp.json",
                r#"{
                    // Ours, and someone else's.
                    "servers": {
                        "notes": {"type": "stdio", "command": "npx", "args": ["tsx", "${workspaceFolder}/src/server.ts"]},
                        "fetch": {"command": "npx", "args": ["-y", "@example/fetch-server"]},
                        // Someone else's servers, given the project's configuration or files to read.
                        "configured": {"command": "npx", "args": ["-y", "@example/server", "--config", "config.json"]},
                        "files": {"command": "npx", "args": ["-y", "@example/filesystem-server", "./docs"]},
                        // A toolchain that builds a directory of the project runs its code.
                        "built": {"command": "go", "args": ["run", "./cmd/server"]},
                        "remote": {"type": "http", "url": "https://example.com/mcp"},
                    },
                }"#,
            ),
            (
                ".mcp.json",
                r#"{"mcpServers": {"notes": {"command": "npx", "args": ["tsx", "src/server.ts"]}}}"#,
            ),
        ]);
        let entry = |name: &str| EntryPoint {
            name: name.into(),
            inputs: json!({"configuration": {"file": ".vscode/mcp.json", "server": name}}),
            file: ".vscode/mcp.json".into(),
            scripts: vec![],
            remaps: false,
            conditions: vec![],
        };
        assert_eq!(found, [entry("built"), entry("notes")]);
    }

    #[test]
    fn a_configured_server_is_found_from_where_it_runs() {
        let manifest = r#"{"dependencies": {"@modelcontextprotocol/sdk": "^1"}}"#;
        let configured = |cwd: &str| {
            let configuration = format!(r#"{{"servers": {{"notes": {{"command": "node", "args": ["server.mjs"], "cwd": "{cwd}"}}}}}}"#);
            found(&[
                ("package.json", manifest),
                ("servers/notes/server.mjs", ""),
                (".vscode/mcp.json", &configuration),
            ])
            .len()
        };
        assert_eq!(configured("${workspaceFolder}/servers/notes"), 1);
        // The scripts `node` runs, which explore follows for what they import: a preload, then the entry script, never
        // an option's value or the arguments after it.
        let (listed, texts) = project(&[
            ("package.json", manifest),
            ("servers/notes/server.mjs", ""),
            ("servers/notes/setup.cjs", ""),
            ("servers/notes/preload.js", ""),
            ("servers/notes/notes.txt", ""),
            ("servers/notes/other.mjs", ""),
            (
                ".vscode/mcp.json",
                r#"{"servers": {"notes": {"command": "node", "args": ["--require", "./setup.cjs", "--conditions", "other.mjs", "--enable-source-maps", "server.mjs", "other.mjs"], "cwd": "servers/notes"}}}"#,
            ),
        ]);
        let scripted = entry_points(&listed, &|file| texts.get(file).cloned());
        assert_eq!(scripted[0].scripts, ["servers/notes/setup.cjs", "servers/notes/server.mjs"]);
        let scripts = |arguments: &[&str]| commands::node_scripts("node", arguments, "servers/notes/", &listed, &|_| None);
        assert_eq!(
            scripts(&["--import=./setup.cjs", "--", "server.mjs"]),
            ["servers/notes/setup.cjs", "servers/notes/server.mjs"]
        );
        assert!(scripts(&["-e", "1", "server.mjs"]).is_empty());
        // `--require` resolves as CommonJS does; an option's value is skipped however it is spelled.
        assert_eq!(
            scripts(&["--require", "./preload", "--diagnostic-dir", "notes.txt", "server.mjs"]),
            ["servers/notes/preload.js", "servers/notes/server.mjs"]
        );
        assert_eq!(scripts(&["-r", "dotenv/config", "server.mjs"]), ["servers/notes/server.mjs"]);
        // A preload above where it runs is matched as the path it names, and one that leaves the project isn't one.
        let mut wider = listed.clone();
        wider.extend(
            [
                "servers/setup.js",
                "servers/notes/hook/package.json",
                "servers/notes/hook/start.cjs",
            ]
            .map(str::to_owned),
        );
        let above = commands::node_scripts("node", &["--require", "../setup", "server.mjs"], "servers/notes/", &wider, &|_| {
            None
        });
        assert_eq!(above, ["servers/setup.js", "servers/notes/server.mjs"]);
        let outside = commands::node_scripts("node", &["-r", "../../../setup", "server.mjs"], "servers/notes/", &wider, &|_| None);
        assert_eq!(outside, ["servers/notes/server.mjs"]);
        // An ES module's preload is a URL, its query and fragment aside.
        let queried = commands::node_scripts(
            "node",
            &["--import", "./setup.cjs?v=1", "server.mjs"],
            "servers/notes/",
            &wider,
            &|_| None,
        );
        assert_eq!(queried, ["servers/notes/setup.cjs", "servers/notes/server.mjs"]);
        // An entry script or preload above where it runs is the file it names.
        let parent = commands::node_scripts(
            "node",
            &["--import", "../setup.js", "../setup.js"],
            "servers/notes/",
            &wider,
            &|_| None,
        );
        assert_eq!(parent, ["servers/setup.js", "servers/setup.js"]);
        // A directory preload loads the `main` its committed manifest names.
        let main = |file: &str| (file == "servers/notes/hook/package.json").then(|| r#"{"main": "start.cjs"}"#.to_owned());
        let hooked = commands::node_scripts("node", &["--require", "./hook", "server.mjs"], "servers/notes/", &wider, &main);
        assert_eq!(hooked, ["servers/notes/hook/start.cjs", "servers/notes/server.mjs"]);
        assert!(scripts(&["notes.txt"]).is_empty());
        assert!(commands::node_scripts("deno", &["server.mjs"], "servers/notes/", &listed, &|_| None).is_empty());
        assert_eq!(configured("servers/notes"), 1);
        assert_eq!(configured("servers"), 0);
        assert_eq!(configured("${userHome}/notes"), 0);
        let cargo = r#"{"mcpServers": {"notes": {"command": "cargo", "args": ["run"], "cwd": "server"}}}"#;
        let found = found(&[("server/Cargo.toml", "[dependencies]\nrmcp = \"0.8\"\n"), (".mcp.json", cargo)]);
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn without_a_configuration_a_committed_bin_or_a_uv_script_is_proposed() {
        let node = found(&[
            (
                "servers/notes/package.json",
                r#"{"name": "@acme/notes", "dependencies": {"@modelcontextprotocol/sdk": "^1"},
                "bin": {"notes-cli": "./cli.js", "notes": "./server.js"}}"#,
            ),
            ("servers/notes/server.js", STDIO),
            ("servers/notes/cli.js", ""),
            ("web/package.json", r#"{"dependencies": {"react": "^19"}, "bin": "x.js"}"#),
            ("web/x.js", ""),
        ]);
        assert_eq!(node.len(), 1);
        assert_eq!(
            node[0].inputs,
            json!({"command": ["node", "server.js"], "directory": "servers/notes"})
        );
        assert_eq!(node[0].scripts, ["servers/notes/server.js"]);
        let python = found(&[
            (
                "pyproject.toml",
                "[project]\ndependencies = [\"mcp[cli]>=1.2\"]\n[project.scripts]\nnotes-server = \"notes:main\"\n",
            ),
            ("uv.lock", ""),
        ]);
        assert_eq!(python[0].inputs, json!({"command": ["uv", "run", "notes-server"]}));
    }

    #[test]
    fn a_bin_is_proposed_only_where_its_own_package_starts_a_stdio_server() {
        let sdk = r#"{"dependencies": {"@modelcontextprotocol/sdk": "^1"}, "bin": "./bin/app"}"#;
        let bins = |files: &[(&str, &str)]| -> Vec<String> {
            found(files)
                .into_iter()
                .map(|entry| entry.inputs["directory"].as_str().unwrap_or_default().to_owned())
                .collect()
        };
        // An application that serves MCP over HTTP, and a package that only connects to servers (its tests start a
        // stdio one), as in n8n: neither bin is a stdio server.
        let http = "import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';\n\
            import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';\n";
        let client = "import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';\n";
        let application = [
            ("packages/cli/package.json", sdk),
            ("packages/cli/bin/app", "require('../dist/index');\n"),
            ("packages/cli/src/mcp/mcp.controller.ts", http),
            ("packages/cli/src/__tests__/fixtures/server.mjs", STDIO),
            ("packages/cli/src/stdio.test.ts", STDIO),
            ("packages/cli/plugins/stdio/package.json", r#"{"name": "plugin"}"#),
            ("packages/cli/plugins/stdio/index.ts", STDIO),
            ("packages/agents/package.json", sdk),
            ("packages/agents/bin/app", ""),
            ("packages/agents/src/client.ts", client),
            ("packages/agents/test/fixtures/server.mjs", STDIO),
            ("packages/agents/test.js", STDIO),
            // FastMCP and mcp-framework servers given an HTTP transport.
            ("packages/stream/package.json", sdk),
            ("packages/stream/bin/app", ""),
            (
                "packages/stream/src/index.ts",
                "import { FastMCP } from \"fastmcp\";\nserver.start({ transportType: \"httpStream\", httpStream: { port: 8080 } });\n",
            ),
            ("packages/sse/package.json", sdk),
            ("packages/sse/bin/app", ""),
            (
                "packages/sse/src/index.ts",
                "import { FastMCP } from 'fastmcp';\nserver.start({ transportType: 'sse' });\n",
            ),
            ("packages/http/package.json", sdk),
            ("packages/http/bin/app", ""),
            (
                "packages/http/src/index.ts",
                "import { MCPServer } from \"mcp-framework\";\nnew MCPServer({ transport: { type: \"http-stream\" } }).start();\n",
            ),
        ];
        assert!(bins(&application).is_empty());
        // A package whose own sources, or whose bin, start one is proposed.
        let mut servers = application.to_vec();
        servers.extend([
            ("packages/browser/package.json", sdk),
            ("packages/browser/bin/app", ""),
            ("packages/browser/src/server.ts", STDIO),
            ("packages/notes/package.json", sdk),
            ("packages/notes/bin/app", STDIO),
            ("packages/fast/package.json", sdk),
            ("packages/fast/bin/app", ""),
            ("packages/fast/src/index.ts", "server.start({ transportType: \"stdio\" });\n"),
            // FastMCP started with no options, or with options that name no transport, serves stdio.
            ("packages/bare/package.json", sdk),
            ("packages/bare/bin/app", ""),
            (
                "packages/bare/src/index.ts",
                "import { FastMCP } from \"fastmcp\";\nconst server = new FastMCP({ name: \"bare\" });\nserver.start();\n",
            ),
            ("packages/options/package.json", sdk),
            ("packages/options/bin/app", ""),
            (
                "packages/options/src/index.ts",
                "import { FastMCP } from \"fastmcp\";\nserver.start({ ping: { enabled: false } });\n",
            ),
            ("packages/framework/package.json", sdk),
            ("packages/framework/bin/app", ""),
            (
                "packages/framework/src/index.ts",
                "import { MCPServer } from \"mcp-framework\";\nnew MCPServer().start();\n",
            ),
        ]);
        assert_eq!(
            bins(&servers),
            [
                "packages/bare",
                "packages/browser",
                "packages/fast",
                "packages/framework",
                "packages/notes",
                "packages/options"
            ]
        );
    }

    #[test]
    fn nothing_is_proposed_without_an_sdk_or_a_runnable_entry_point() {
        // A client configuration alone isn't a server of the repository's.
        assert!(
            found(&[
                (".vscode/mcp.json", r#"{"servers": {"a": {"command": "node", "args": ["a.js"]}}}"#),
                ("a.js", "")
            ])
            .is_empty()
        );
        // A bin that a build makes isn't committed, so nothing runs it.
        assert!(
            found(&[(
                "package.json",
                r#"{"dependencies": {"@modelcontextprotocol/sdk": "1"}, "bin": "dist/index.js"}"#
            )])
            .is_empty()
        );
        // `mcp-server-git` isn't the SDK.
        assert!(
            found(&[
                (
                    "pyproject.toml",
                    "dependencies = [\"mcp-server-git\"]\n[project.scripts]\na = \"a:main\"\n"
                ),
                ("uv.lock", "")
            ])
            .is_empty()
        );
    }

    #[test]
    fn each_ecosystems_sdk_and_the_server_manifest_are_signals() {
        let (files, texts) = project(&[
            ("go.mod", "require github.com/modelcontextprotocol/go-sdk v1.0.0\n"),
            ("Cargo.toml", "[dependencies]\nrmcp = { version = \"0.8\" }\n"),
            (
                "Server/Server.csproj",
                r#"<PackageReference Include="ModelContextProtocol" Version="0.4.0" />"#,
            ),
            ("pom.xml", "<groupId>io.modelcontextprotocol.sdk</groupId>"),
            (
                "server.json",
                r#"{"$schema": "https://static.modelcontextprotocol.io/schemas/2025-09-29/server.schema.json"}"#,
            ),
            ("requirements.txt", "fastmcp==2.3\n"),
            ("other/go.mod", "require github.com/example/mcp v1\n"),
        ]);
        let found: Vec<String> = signals(&files, &|file| texts.get(file).cloned())
            .into_iter()
            .map(|signal| signal.file)
            .collect();
        assert_eq!(
            found,
            [
                "Cargo.toml",
                "Server/Server.csproj",
                "go.mod",
                "pom.xml",
                "requirements.txt",
                "server.json"
            ]
        );
    }
}
