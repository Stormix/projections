//! mcp-server's output, pinned: the extraction of the fixture server's two revisions, started as each one's VS Code
//! configuration says, and the failures of definitions that can't start it. The server is a small Node script with no
//! dependencies, so these tests need Node.

use projections_extractor_mcp_server::collect;
use projections_extractor_sdk::testing;
use serde_json::{Value, json};
use std::fs;
use std::path::{Path, PathBuf};

fn fixture(revision: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/notes")
        .join(revision)
        .canonicalize()
        .unwrap()
}

fn goldens() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/goldens")
}

/// What collecting `root` with `inputs` makes, with the runner's launch variables.
fn run(root: &Path, inputs: Value, trusted: bool) -> anyhow::Result<Value> {
    let definition = json!({"id": "notes", "extractor": "mcp-server", "inputs": inputs, "tokens": {"estimator": "1"}});
    let cx = if trusted {
        testing::trusted(root, definition)
    } else {
        testing::context(root, definition)
    };
    let cx = cx.with_environment(testing::tool_environment());
    testing::extract(&cx, collect)
}

/// The configuration both revisions start the server with.
fn configured() -> Value {
    json!({"configuration": {"file": ".vscode/mcp.json", "server": "notes"}})
}

/// Compares a failure's message with the golden `<name>.txt`, or writes it with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn failure(name: &str, error: anyhow::Error) {
    golden_text(name, format!("{error:#}\n"));
}

/// Compares `actual` with the golden `<name>.txt`, or writes it with `PROJECTIONS_UPDATE_GOLDEN=1`.
fn golden_text(name: &str, actual: String) {
    let path = goldens().join(format!("{name}.txt"));
    if std::env::var("PROJECTIONS_UPDATE_GOLDEN").as_deref() == Ok("1") {
        fs::write(&path, &actual).unwrap();
        return;
    }
    let expected = fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    assert_eq!(expected, actual, "{}", path.display());
}

#[test]
fn each_revision_of_the_fixture_server() {
    for revision in ["before", "after"] {
        let extraction = run(&fixture(revision), configured(), true).unwrap();
        testing::golden(&goldens().join(format!("notes-{revision}.json")), &extraction);
    }
}

#[test]
fn a_revision_without_the_server_is_absent() {
    // Before the server was added: no configuration, and no directory a command runs in.
    let root = fixture("after").parent().unwrap().to_path_buf();
    let configured = run(&root, json!({"configuration": {"file": ".mcp.json", "server": "notes"}}), true).unwrap();
    testing::golden(&goldens().join("absent.json"), &configured);
    let command = run(&root, json!({"command": ["node", "server.mjs"], "directory": "later"}), true).unwrap();
    assert_eq!(
        (command["presence"].as_str(), command["entities"].as_array().map(Vec::len)),
        (Some("absent"), Some(0))
    );
}

#[test]
fn a_command_starts_the_same_server() {
    let root = fixture("after");
    let configured = run(&root, configured(), true).unwrap();
    let command = run(&root, json!({"command": ["node", "server.mjs"]}), true).unwrap();
    assert_eq!(command["entities"], configured["entities"]);
    assert_eq!(command["metadata"]["launch"], json!({"command": ["node", "server.mjs"]}));
    // From a directory of the project.
    let parent = root.parent().unwrap();
    let nested = run(parent, json!({"command": ["node", "server.mjs"], "directory": "after"}), true).unwrap();
    assert_eq!(nested["entities"], configured["entities"]);
}

#[test]
fn definitions_that_cannot_start_the_server_fail() {
    let root = fixture("after");
    failure("untrusted", run(&root, configured(), false).unwrap_err());
    failure("no-server", run(&root, json!({}), true).unwrap_err());
    failure(
        "both",
        run(
            &root,
            json!({"command": ["node", "server.mjs"], "configuration": {"file": ".vscode/mcp.json", "server": "notes"}}),
            true,
        )
        .unwrap_err(),
    );
    failure(
        "unknown-server",
        run(
            &root,
            json!({"configuration": {"file": ".vscode/mcp.json", "server": "tasks"}}),
            true,
        )
        .unwrap_err(),
    );
    failure(
        "exits-at-once",
        // It reads the first message, so the session has sent it, and exits without answering.
        run(
            &root,
            json!({"command": ["node", "-e", "process.stdin.once('data', () => process.exit(3))"]}),
            true,
        )
        .unwrap_err(),
    );
    // Its entry imports build output that isn't there: why is only in its stderr, which the failure quotes, with the
    // paths Node writes on Windows read with `/`.
    let missing = run(
        &root,
        json!({"command": ["node", "--input-type=module", "-e", "import './dist/stdio.js'"]}),
        true,
    )
    .unwrap_err();
    golden_text("missing-build", format!("{missing:#}\n").replace('\\', "/"));
}
