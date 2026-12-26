# MCP server

This extractor starts a Model Context Protocol server the way your repository
configures it and records what it offers a client: its tools, resources,
resource templates and prompts, each with the estimated tokens of its
definition. It answers what a source diff can't show directly: how a change
reshapes what a model can call and how much of its context the server's
definitions take, and whether the change breaks a client that calls it.

<!-- generated: facts -->

- ID: `mcp-server`
- Extraction schema: [`api/v0`](../../reference/schemas/api.md)
- Drawn by default with: [`api`](../renderers/api.md)
- Needs `--trust`: When it runs ecosystem tools or repository code
  (`when-executing-tools`)
- Default timeout: 3 minutes (`execution.timeoutMs` 180000)
- Suggested when the repository has: `.vscode/mcp.json`, `.mcp.json`,
  `.cursor/mcp.json`, `**/package.json`, `**/pyproject.toml`,
  `**/requirements*.txt`, `**/go.mod`, `**/Cargo.toml`, `**/*.csproj`,
  `**/pom.xml`, `**/build.gradle`, `**/build.gradle.kts`, `**/server.json`

<!-- end generated: facts -->

## When to use it

Use this extractor for a repository that builds an MCP server: a change that
renames a tool's input, makes one required, removes a tool or rewords its
description changes what every client's model sees, often without a line of the
server's protocol code changing. The comparison lists each tool, prompt,
resource and template with its inputs, description and estimated tokens, and
classifies every change as breaking, additive or compatible for a client that
calls it.

Because it starts the server, it always requires `--trust`; review both
revisions before comparing them. `projections explore` proposes it only for a
project that depends on an MCP SDK (TypeScript, Python, Go, Rust, C# or Java) or
publishes a server manifest (`server.json`), and only where it can identify a
stdio entry point that runs the repository's own code: a server the project's
`.vscode/mcp.json`, `.mcp.json` or `.cursor/mcp.json` starts from the repository
(its command, a script it runs, or a directory `go run` or `dotnet run` builds;
not a configuration file or directory it's given to read), else a Node package's
committed `bin`, when the package's own sources (not its tests) start a stdio
server, or a uv-managed Python package's script. A package that uses the SDK
only as a client, or serves MCP over HTTP, isn't proposed. When a script `node`
runs (its entry script, or a module it preloads) imports what isn't committed
(its package's `dist/`, which `.gitignore` leaves out, or a workspace package
whose entry point is build output), explore lists the candidate with a `build`
need naming that file: every revision needs it built first, so declare a prepare
step that builds it in `.github/projections/environment.json`.

## What it reads

Name the server as an MCP client in the repository starts it:

```json
"inputs": {"configuration": {"file": ".vscode/mcp.json", "server": "notes"}}
```

The configuration's server must be a stdio one (a `command`, with `type` `stdio`
or none); its `args`, `env` and `cwd` apply. `${workspaceFolder}` is the
project's directory, and `${env:NAME}`, `${NAME}` and `${NAME:-default}` read a
variable you grant in `execution.environment`. A server that asks for input
(`${input:…}`) or reads an `envFile` can't be started unattended. Or name the
server's own command, an argv run without a shell:

```json
"inputs": {"command": ["uv", "run", "notes-server"], "directory": "servers/notes"}
```

The server runs in a minimal environment: `PATH`, a UTF-8 locale, `TZ=UTC`,
`NO_COLOR=1` and `TERM=dumb`, the variables its configuration sets, and those
granted in `execution.environment`. Whatever it needs to start (installed
dependencies, a build) must be there in both revisions; add it to the
projection's prepare steps. The extractor speaks MCP to it over stdin and
stdout: `initialize`, then each list method the server declares a capability
for, following every page. It must answer `initialize` within 150 seconds and
each list within 30. Its input then closes; a server that hasn't exited three
seconds later is asked to (`SIGTERM`), then stopped. Standard error is kept for
diagnostics and never compared; when the server stops before it answers, the
failure quotes the line of it that says why (`Error [ERR_MODULE_NOT_FOUND]: …`),
credentials removed and paths relative to the project. At a revision without the
configuration file or `inputs.directory` the definition names (before the server
was added, say), nothing starts and the extraction is absent.

Each tool, prompt, resource and template becomes an `api/v0` declaration:
`tool:<name>`, `prompt:<name>`, `resource:<uri>` and
`resource-template:<uriTemplate>`. Each records its definition as listed and its
estimated tokens: the estimate of that definition as compact JSON (without
`_meta`, which is for clients, not models), by the token estimator the
definition's `tokens` names, version `1` (`typical`) when it names none. Its
contract facts describe it as a client calls it: a tool's inputs, typed as their
JSON Schema types say, and what it returns; a prompt's arguments; a template's
variables.

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `command` | Instead of a configuration, the server's argv, run without a shell (requires --trust). |
| `configuration` | The stdio server an MCP client configuration in the project starts, as {file, server}: .vscode/mcp.json, .mcp.json or .cursor/mcp.json and the server's name there (requires --trust). |
| `directory` | Where inputs.command runs, relative to the project; default the project's root. |

<!-- end generated: inputs -->

Pin the token estimator in the definition (`"tokens": {"estimator": "1"}`), as
proposals do, so the estimates are the same with every release; moving to a
newer version reads as a definition change beside the estimates it moves.

## Extending it with your conventions

The built-in is composable: it is composed from the public
[`mcp`](../../../packages/extractors/mcp/README.md) library. When your
organisation has conventions of its own, such as leaving out the tools your
client never offers a model or holding each definition to a budget of tokens,
add them as a pass over what the server lists or the declarations the built-in
draws. You write this in a small typed program, run as a custom extractor,
without forking the built-in; it keeps every declaration the built-in draws,
under the same IDs. See
[Extending](../../../packages/extractors/mcp-server/README.md#extending).

## What a comparison shows

- **A table per kind**: Tools, Prompts, Resources and Resource templates. Each
  row is a declaration's name, with its change at the end of the name, then its
  inputs, arguments or URI, its description and its estimated tokens. Each
  table's header totals its estimated tokens, and the summary bar the server's.
- **Changes inline**: a declaration changed in place lists each input added (+),
  removed (−) or retyped (old → new), a word diff of its description, each other
  field of its definition that changed (its title, annotations or output) old
  and new, and its estimated tokens old and new.
- **Compatibility**, with the
  [`api-compatibility`](../../../packages/comparators/api-compatibility/README.md)
  comparator: each change is breaking, additive, compatible or unknown for a
  client that calls the server, with the reason. A removed tool, prompt or
  resource, an input or argument that is now required or was removed, and an
  input that no longer accepts what it did are breaking; a new one or a new
  optional input is additive; a reworded description, title or annotation is
  compatible. The summary bar counts each level, and **Breaking only** lists
  just the breaking changes. Every rule is in
  [API compatibility: MCP servers](../../models/api-compatibility-mcp.md).

## Start from this definition

<!-- generated: definition -->

```json
{
  "comparator": "api-compatibility",
  "extractor": "mcp-server",
  "id": "mcp-server",
  "inputs": {
    "configuration": {
      "file": ".vscode/mcp.json",
      "server": "my-server"
    }
  },
  "renderer": "api",
  "title": "MCP server",
  "tokens": {
    "estimator": "1"
  }
}
```

<!-- end generated: definition -->

## Limitations

- The surface is what the server lists when started as the definition says, in
  the extractor's environment. A server that lists other tools for other
  settings, users or clients (behind a flag or an environment variable, say)
  shows only these; set them in the configuration or grant them.
- Only stdio servers are started. A server reached over HTTP isn't.
- Token estimates are of each definition as the server lists it; a client's own
  framing of the definitions, and its system prompt, aren't counted.
- A change inside an input that is an object or an array, or to a schema keyword
  the rules don't model, is classified as unknown.
- `--trust` is not a sandbox, and the server runs with network access if the
  machine has it.

## Related

- [`api`](../renderers/api.md) is the renderer that displays the surface.
- [`openapi-spec`](openapi-spec.md) compares an HTTP API's operations from its
  OpenAPI document, the same way.
- [`command-output`](command-output.md) compares what a command prints, for a
  server's other output.
- [Token estimates](../../guides/token-estimates.md) explains the estimator and
  its versions.

## How it works

See the [package README](../../../packages/extractors/mcp-server/README.md) for
how the server is started and stopped, and what each declaration records.

## Build your own

The library's passes cover most conventions. To read a server another way (over
HTTP, or from a tool registry your code builds without starting it), replace its
`list` pass with one of your own that fills in what the server lists; the
built-in's declarations, tokens and compatibility facts follow from there.
