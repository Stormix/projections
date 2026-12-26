//! `mcp-server` proposals need a server that runs the repository's own code: its detection patterns match every
//! dependency manifest and MCP client configuration, so a candidate is the extractor's own detection
//! (`candidacy::mcp_server`): a project that depends on an MCP SDK or publishes a server manifest, and one proposal
//! per stdio entry point it identifies, named for its server when there are several. A proposal's signal is its own
//! package's, when the entry point is a package's. A server whose scripts, run with `node`, import build output that
//! isn't committed (its package's `dist/`, a workspace package's) needs that built at every revision first: a `build`
//! need, by the build need rule TypeScript proposals share ([`super::typescript::unbuilt_script`]).

use super::policies::{Outcome, Policy, Scan};
use projections_extractor_catalog::candidacy::mcp_server as detect;
use serde_json::{Value, json};

const EXTRACTOR: &str = "mcp-server";

/// Bytes of a manifest or client configuration read at most.
const MAX_MANIFEST: u64 = 1024 * 1024;

/// Proposed per entry point, wherever its project shows it is an MCP server.
pub(super) const POLICIES: &[Policy] = &[Policy::template(EXTRACTOR).propose(|scan, _| Outcome::of(proposals(scan)))];

/// One proposal per stdio entry point the project's files identify.
fn proposals(scan: &Scan) -> Vec<Value> {
    let project = crate::project::directory(scan.root);
    let read = |file: &str| super::files::whole(&project, file, MAX_MANIFEST);
    let files = scan.listing.files;
    let signals = detect::signals(files, &read);
    let entries = detect::entry_points(files, &read);
    let several = entries.len() > 1;
    let mut taken = std::collections::BTreeSet::new();
    entries
        .into_iter()
        .map(|entry| {
            let id = proposal_id(&entry, several, &mut taken);
            let mut definition = scan.descriptor["template"].clone();
            definition["id"] = json!(id);
            definition["title"] = json!(format!("MCP server: {}", entry.name));
            definition["inputs"] = entry.inputs.clone();
            let adopted = scan
                .authored
                .iter()
                .find(|item| item["id"] == id.as_str() || (item["extractor"] == EXTRACTOR && item["inputs"] == entry.inputs))
                .and_then(|item| item["id"].as_str());
            let mut basis = json!({"pattern": entry.file, "count": 1, "examples": [entry.file], "file": entry.file});
            let own = signals.iter().find(|signal| signal.file == entry.file);
            if let Some(signal) = own.or(signals.first()) {
                basis["signal"] = json!({"file": signal.file, "what": signal.what});
            }
            let mut candidate = super::candidate(scan.descriptor, &id, basis, adopted, definition);
            // What each script imports; a workspace package two of them load is one need.
            let mut needs: Vec<Value> = Vec::new();
            for script in &entry.scripts {
                for need in
                    super::typescript::unbuilt_script(&project, files, scan.listing.every, script, (entry.remaps, &entry.conditions))
                {
                    if !needs.contains(&need) {
                        needs.push(need);
                    }
                }
            }
            if !needs.is_empty() {
                candidate["needs"] = json!(needs);
            }
            candidate
        })
        .collect()
}

/// A proposal's ID, never one already `taken`: `mcp-server` for a project's only server; else its server's name, then
/// that with the file it was found in (two packages can name their bins alike), then numbered.
fn proposal_id(entry: &detect::EntryPoint, several: bool, taken: &mut std::collections::BTreeSet<String>) -> String {
    let named = format!("{EXTRACTOR}-{}", super::slug(&entry.name));
    let placed = format!("{named}-{}", super::slug(entry.file.trim_end_matches(".json")));
    let first = if several { named } else { EXTRACTOR.to_owned() };
    [first, placed.clone()]
        .into_iter()
        .chain((2..).map(|number| format!("{placed}-{number}")))
        .find(|id| taken.insert(id.clone()))
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The `mcp-server` candidate explore proposes for a repository at `root`, whose files are `files`.
    fn proposed(files: &[(&str, &str)]) -> Value {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let output = std::process::Command::new("git")
            .args(["init", "-q", "--template="])
            .current_dir(&root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .output()
            .unwrap();
        assert!(output.status.success(), "{output:?}");
        for (file, text) in files {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let found = crate::explore::candidates(&crate::runtime::Runner::new(root.clone(), false), &root).unwrap();
        found
            .into_iter()
            .find(|candidate| candidate["extractor"] == EXTRACTOR)
            .expect("an mcp-server candidate")
    }

    #[test]
    fn a_server_whose_bin_imports_ignored_build_output_needs_it_built() {
        let manifest =
            r#"{"name": "@acme/mcp", "type": "module", "bin": {"mcp": "bin/mcp.js"}, "dependencies": {"@modelcontextprotocol/sdk": "^1"}}"#;
        let server = |bin: &str| {
            proposed(&[
                (".gitignore", "dist/\n"),
                ("packages/mcp/package.json", manifest),
                ("packages/mcp/bin/mcp.js", bin),
                // The committed source the build compiles: it starts a stdio server.
                (
                    "packages/mcp/src/stdio.ts",
                    "import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'\n",
                ),
                // Built here, but ignored: no revision a sweep reads has it.
                ("packages/mcp/dist/stdio.js", "export {}\n"),
            ])
        };
        let candidate = server("#!/usr/bin/env node\nimport '../dist/stdio.js'\n");
        assert_eq!(
            candidate["definition"]["inputs"],
            json!({"command": ["node", "bin/mcp.js"], "directory": "packages/mcp"})
        );
        let needs = candidate["needs"].as_array().expect("needs");
        assert_eq!(needs.len(), 1, "{needs:#?}");
        assert_eq!(needs[0]["kind"], "build");
        let message = needs[0]["message"].as_str().unwrap();
        assert!(
            message.starts_with("its entry point packages/mcp/bin/mcp.js imports packages/mcp/dist/stdio.js, which isn't committed (build output, built only in this working tree)"),
            "{message}"
        );
        assert!(
            message.contains("declare a prepare step that builds it in .github/projections/environment.json"),
            "{message}"
        );
        // A server that runs only what is committed needs nothing.
        assert!(server("console.log('ready')\n")["needs"].is_null());
    }

    #[test]
    fn servers_that_slug_alike_get_distinct_ids() {
        let entry = |name: &str, file: &str| detect::EntryPoint {
            name: name.to_owned(),
            inputs: serde_json::Value::Null,
            file: file.to_owned(),
            scripts: vec![],
            remaps: false,
            conditions: vec![],
        };
        let mut taken = std::collections::BTreeSet::new();
        let ids: Vec<String> = [
            entry("notes", "a/package.json"),
            entry("Notes", "b/package.json"),
            entry("notes", "b/package.json"),
            entry("tasks", ".mcp.json"),
        ]
        .iter()
        .map(|entry| proposal_id(entry, true, &mut taken))
        .collect();
        assert_eq!(
            ids,
            [
                "mcp-server-notes",
                "mcp-server-notes-b-package",
                "mcp-server-notes-b-package-2",
                "mcp-server-tasks"
            ]
        );
        assert_eq!(
            proposal_id(&entry("notes", ".vscode/mcp.json"), false, &mut Default::default()),
            "mcp-server"
        );
    }

    #[test]
    fn a_bin_is_proposed_with_its_own_packages_signal() {
        let root = tempfile::tempdir().unwrap();
        let root = std::fs::canonicalize(root.path()).unwrap();
        let init = std::process::Command::new("git")
            .args(["init", "-q", "--template="])
            .current_dir(&root)
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .status()
            .unwrap();
        assert!(init.success());
        let sdk = r#"{"dependencies": {"@modelcontextprotocol/sdk": "^1"}, "bin": "./bin/app"}"#;
        for (file, text) in [
            // A client, an application serving MCP over HTTP, and a stdio server, as in n8n.
            ("packages/agents/package.json", sdk),
            ("packages/agents/bin/app", ""),
            (
                "packages/agents/src/client.ts",
                "import { Client } from '@modelcontextprotocol/sdk/client/index.js';\n",
            ),
            ("packages/cli/package.json", sdk),
            ("packages/cli/bin/app", ""),
            (
                "packages/cli/src/mcp.ts",
                "import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';\n",
            ),
            ("packages/notes/package.json", sdk),
            ("packages/notes/bin/app", ""),
            (
                "packages/notes/src/server.ts",
                "import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';\n",
            ),
        ] {
            let path = root.join(file);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, text).unwrap();
        }
        let candidates = crate::explore::candidates(&crate::runtime::Runner::new(root.clone(), false), &root).unwrap();
        let servers: Vec<_> = candidates.iter().filter(|candidate| candidate["extractor"] == EXTRACTOR).collect();
        assert_eq!(servers.len(), 1, "{servers:?}");
        assert_eq!(servers[0]["definition"]["inputs"]["directory"], "packages/notes");
        assert_eq!(servers[0]["basis"]["signal"]["file"], "packages/notes/package.json");
    }
}
