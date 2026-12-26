---
description: "The core of mcp-server, public so a team composes its own conventions on top"
---

# MCP

`projections-extractor-mcp` is the core of the
[`mcp-server`](../mcp-server/README.md) built-in, public so a team can encode
its own conventions on top of it rather than fork it. The built-in is this
crate's default composition:

```rust
projections_extractor_mcp::extract(cx, projections_extractor_mcp::defaults)
```

An extension is a custom extractor in Rust: the same composition with stages of
its own, run as an extractor process by `run`:

```rust
fn main() -> std::process::ExitCode {
    projections_extractor_mcp::run(|options| defaults(options).after(STAGE_LIST, [offered()]))
}
```

It uses the [Rust extractor SDK](../sdk/README.md). Add it from this repository
at the release of the Projections that runs it:

```toml
[dependencies]
projections-extractor-mcp = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
projections-extractor-sdk = { git = "https://github.com/githubnext/projections", tag = "v<version>" }
serde_json = "1"
```

## The core

- `read_launch(cx, server)` resolves how a `Server` starts, a `Launch`:
  `inputs.command` (an argv, run in `inputs.directory`, the project's root by
  default) or `inputs.configuration` (`{file, server}`), a stdio server an MCP
  client configuration in the project names (`from_configuration`, which checks
  its file and server as `inputs.configuration`'s are, before it reads
  anything): `.vscode/mcp.json`'s `servers`, or `.mcp.json`'s and
  `.cursor/mcp.json`'s `mcpServers` (`CONFIGURATION_FILES`), read as JSON with
  comments (`parse_jsonc`). A configuration's `${workspaceFolder}` is the
  project's directory, and `${env:NAME}`, `${NAME}` and `${NAME:-default}` a
  variable the definition grants in `execution.environment`; `${input:…}`, which
  asks a person, and `envFile` are errors. A revision without the configuration
  file or `inputs.directory` is the subject's absence: `read_launch` returns
  `None`, nothing starts and the extraction is absent.
- `Stdio::start` starts the server without a shell, in the extractor's own
  process group (which the runner stops whole when the extractor finishes, times
  out or is cancelled, so what the server starts stops too), with exactly the
  environment it's given; `list(exchange, version)` speaks MCP to it over any
  `Exchange`: `initialize` (`PROTOCOL_VERSION`), then
  `notifications/initialized`, then `tools/list`, `resources/list`,
  `resources/templates/list` and `prompts/list` for each capability the server
  declares, following every cursor (at most `MAX_PAGES`). A list method the
  server doesn't have (`METHOD_NOT_FOUND`) lists nothing. The server's own
  requests are answered as by a client without roots, sampling or elicitation
  (`ping` with an empty result). `Stdio::finish` ends the session as the
  protocol's stdio transport says: it closes the server's input, waits, asks it
  to exit (`SIGTERM`) and then stops it, each after `Timeouts::shutdown`.
  `Timeouts` also bound starting the server and answering `initialize`
  (`startup`, 150 seconds, enough for a cold `go run`) and each later request
  (`request`, 30 seconds).
- `declarations(surface, estimate)` draws the `Surface` as `api/v0`
  declarations, in ID order: `tool`, `prompt`, `resource` and
  `resource_template`. Each records its definition as listed, the estimated
  tokens of that definition (`listed_text`: compact JSON without `_meta`), and
  its contract facts: a tool is a `function` whose parameters are its inputs
  (`inputs`, `parameter`: JSON Schema types as union constituents, `type_ref`,
  with an integer a number; constraints such as `maximum` as attributes,
  `constraints`), returning its output schema's type or `content`, its
  annotations as attributes, and the shape of its schemas (`shape`, without
  `DOCUMENTATION_KEYWORDS`) and what they say beyond their types and parameters
  (`input_residue`, `residue`) as `native` facts; a prompt is a `function` of
  its arguments returning `messages`; a resource a `constant` of its MIME type;
  a template a `function` of its URI template's variables
  (`template_variables`).
- `detect::signals(files, read)` finds a project's MCP SDK dependencies (the
  TypeScript, Python, Go, Rust, C# and Java SDKs) and server manifests
  (`server.json`); `detect::entry_points(files, read)` the stdio servers that
  run the repository's own code, which `projections explore` proposes: those its
  client configurations start from the repository, else a Node package's
  committed `bin` and a uv-managed Python package's script. Each names the
  `scripts` it runs with `node` (the modules it preloads, then its entry
  script), whose imports explore follows to report build output that isn't
  committed as a `build` need.

## Stages

A `Stage` is a named step over the `Results` stages share: the extractor's
context (`cx`), the `launch`, the `timeouts`, what the server listed
(`surface`), and the `entities`, `limitations` and more `metadata` drawn.
`defaults(options)` is, in order:

| Stage                 | What it does                                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------- |
| `mcp-server/launch`   | Reads how the definition starts the server.                                                               |
| `mcp-server/list`     | Fails unless trusted, then starts the server, lists its surface and stops it; its stderr is a diagnostic. |
| `mcp-server/entities` | Draws a declaration for each tool, prompt, resource and template, with its tokens and contract.           |

Each stage has a factory that makes it: `launch(server)`, `list_stage()` and
`entities()`. `defaults(options)` builds the pipeline from them, giving the
launch stage its part of `Options`, how the server starts (`server`, a
`Server`), which `options(definition)` reads once from the definition's inputs;
no stage reads the inputs while it runs. The launch stage checks the server as
the inputs are checked, and fails without one.

Compose with `before`, `after`, `replace` and `without`, by stage name. A
composition that names a stage it doesn't have fails, naming the stages it has.
Change how the server starts (`Results::launch`, `Results::timeouts`) after
`launch`; leave out or change what it listed (`Results::surface`) after `list`;
add to what each declaration shows after `entities`. A team that reaches its
server another way replaces `list` with a stage that fills `Results::surface`
over its own `Exchange`. Items an extension adds use an ID prefix of its own,
never the built-in's (`tool:`, `prompt:`, `resource:`, `resource-template:`).

## Extending

A team's conventions are stages of its own. This one, after `list`, leaves out
the tools the team's client asks a person before running (destructive ones), so
they aren't part of what a model is offered; and, after `entities`, says whether
each definition fits the team's budget of estimated tokens:

```rust
use projections_extractor_mcp::{STAGE_ENTITIES, STAGE_LIST, Stage, defaults};
use serde_json::json;

fn offered() -> Stage {
    Stage::new("offered", |results| {
        results.surface.tools.retain(|tool| tool["annotations"]["destructiveHint"] != true);
        Ok(())
    })
}

fn budget() -> Stage {
    Stage::new("budget", |results| {
        for entity in &mut results.entities {
            let estimate = entity["data"]["tokens"]["estimate"].as_u64().unwrap_or_default();
            entity["data"]["budget"] = json!(if estimate > 120 { "over" } else { "within" });
        }
        Ok(())
    })
}

fn main() -> std::process::ExitCode {
    projections_extractor_mcp::run(|options| defaults(options).after(STAGE_LIST, [offered()]).after(STAGE_ENTITIES, [budget()]))
}
```

[`tests/extend.rs`](tests/extend.rs) is the built-in's extension conformance
test: it composes these stages on top of the default and runs them against the
built-in's fixture server, checking that the destructive tool is left out, that
each declaration says its budget, and that every other declaration the built-in
draws is there, unchanged but for that, with the same metadata.

## Tests

```sh
cargo test -p projections-extractor-mcp
```

The tests that start a server need Node. The built-in's output, pinned on its
fixture server and its failures, is
[`mcp-server`](../mcp-server/README.md#tests)' tests.
