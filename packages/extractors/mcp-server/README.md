---
description: "The tools, resources and prompts an MCP server lists, and how a change reshapes them"
---

# MCP server: a server's surface

`mcp-server` answers: **What does this Model Context Protocol server offer a
client, and how does a change reshape it?** It starts the server over stdio the
way the repository configures it, asks it what it lists (its tools, resources,
resource templates and prompts) and stops it. Each becomes an `api/v0`
declaration with its definition as listed, the estimated tokens of that
definition, and the contract facts the
[`api-compatibility`](../../comparators/api-compatibility/README.md)
comparator's `mcp` rules read, so a comparison says which changes break a
client: a removed tool, a newly required input or a narrowed input type.

Name the server as an MCP client in the repository starts it:

```json
{
  "id": "mcp-server",
  "title": "MCP server: notes",
  "extractor": "mcp-server",
  "renderer": "api",
  "comparator": "api-compatibility",
  "tokens": {"estimator": "1"},
  "inputs": {"configuration": {"file": ".vscode/mcp.json", "server": "notes"}}
}
```

or by its own command, run without a shell from `inputs.directory` (the
project's root by default):

```json
"inputs": {"command": ["node", "dist/server.js"], "directory": "servers/notes"}
```

It runs the repository's code, so it needs `--trust`, like every extractor that
does: review both revisions before comparing them. The server runs with only the
extractor's standard environment (`PATH`, a UTF-8 locale, `TZ=UTC`),
`NO_COLOR=1` and `TERM=dumb`, the variables its configuration sets, and those
the definition grants in `execution.environment`, which is also where a
configuration's `${NAME}` and `${env:NAME}` come from. Whatever it needs to
start (its dependencies installed, its build run) must be there in both
revisions: run that in the projection's prepare steps. It must answer
`initialize` within 150 seconds and each list request within 30; once listed,
its input closes, and a server that hasn't exited three seconds later is asked
to (`SIGTERM`), then stopped. Its stderr is a diagnostic, never compared; when
the server stops before it answers, the failure quotes the line of it that says
why (`Error [ERR_MODULE_NOT_FOUND]: …`), credentials removed and paths relative
to the project.

| Item                | ID                                | Kind                | Data                                                                                                |
| ------------------- | --------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------- |
| A tool              | `tool:<name>`                     | `tool`              | `signature`, `title`, `description`, `inputSchema`, `outputSchema`, `annotations`, `tokens`         |
| A prompt            | `prompt:<name>`                   | `prompt`            | `signature`, `title`, `description`, `arguments`, `tokens`                                          |
| A resource          | `resource:<uri>`                  | `resource`          | `signature` (its URI), `uri`, `name`, `title`, `description`, `mimeType`, `size`, `tokens`          |
| A resource template | `resource-template:<uriTemplate>` | `resource-template` | `signature` (its URI template), `uriTemplate`, `name`, `title`, `description`, `mimeType`, `tokens` |

Every item also has `contract`: a tool is a function whose parameters are its
inputs, typed as their JSON Schema types (an enum's values, `string | null`,
`{id: string, tags?: string[]}`), returning its output schema's type or
`content`; a prompt a function of its arguments; a resource a constant of its
MIME type; a template a function of its URI template's variables. `tokens` is
`{estimate, low, high, estimator, family}`: the estimate of the definition as
the server lists it, as compact JSON without `_meta`, by the definition's
`tokens` estimator (`1`, `typical`, when it names none). The metadata names the
server (`serverInfo`), the protocol version it answered with, its
`instructions`, how it was started (`launch`) and `ecosystem: "mcp"`.

The [`api`](../../renderers/api/README.md) renderer draws a table per kind: each
row's change at the end of its name, its inputs, arguments or URI, its
description and its estimated tokens, with every change inline.

## Extending

The built-in is composable: it is the default composition of the public
[`mcp`](../mcp/README.md) library's stages, `extract(cx, defaults)`. A team adds
its conventions as stages of its own in a small custom extractor, without
forking it: leaving out what its client doesn't offer a model, or adding what
each declaration shows. See the library's
[Extending](../mcp/README.md#extending) section for a complete example, and
[`tests/extend.rs`](../mcp/tests/extend.rs) for its conformance test.

## Tests

```sh
cargo test -p projections-extractor-mcp-server
```

[`tests/output.rs`](tests/output.rs) starts the fixture server
([`tests/fixtures/notes`](tests/fixtures/notes)), a small dependency-free Node
script in two revisions, as each revision's `.vscode/mcp.json` says, and pins
the extractions and the failures of definitions that can't start it. Between the
revisions a tool is added and one removed, one tool gains a required input and
another an optional one, and a prompt and a resource change. They need Node.
