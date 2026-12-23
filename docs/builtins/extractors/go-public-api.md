# Go public API

This extractor captures the exported API of a Go module's packages—every
exported constant, variable, function, and type, along with each type's method
set and selectable fields—using `go/types` and the repository's own Go
toolchain. Compared across a pull request, it shows what changed for downstream
importers and whether any change breaks compatibility.

<!-- generated: facts -->

- ID: `go-public-api`
- Extraction schema: [`api/v0`](../../reference/schemas/api.md)
- Drawn by default with: [`api`](../renderers/api.md)
- Needs `--trust`: When it runs ecosystem tools or repository code
  (`when-executing-tools`)
- Default timeout: 10 minutes (`execution.timeoutMs` 600000)
- Suggested when the repository has: `go.mod`, `**/go.mod`

<!-- end generated: facts -->

## When to use it

Use this extractor for Go modules imported by other code when you want to review
API changes as clean declarations instead of a source diff. It makes subtle
breaks easy to spot—a method shifting from a value receiver to a pointer
receiver, a struct losing comparability, or an interface gaining a new method.
Pairing it with the [`api-compatibility`](#classify-changes-as-breaking)
comparator file classifies each change using the Go team's `apidiff` rules.

Extraction requires `--trust` (see [What it reads](#what-it-reads)). Packages
under `internal/`, `main` packages and directories that hold only `_test.go`
files cannot be imported, so they are excluded from the public API. For
TypeScript use [`typescript-public-api`](typescript-public-api.md), for Rust use
[`rust-public-api`](rust-public-api.md), and for .NET use
[`dotnet-public-api`](dotnet-public-api.md).

## What it reads

The extractor inspects every package matched by `patterns` (default `./...`) in
one Go module, loading them the same way the Go toolchain does. The module is
the repository root unless `module` names its directory, for a module below the
root such as `samples/golang-api` in a repository without a root `go.mod`;
`patterns` are then relative to that directory. `module` must stay inside the
repository. `projections explore` proposes the root module when there is a root
`go.mod`, and otherwise one projection per module it finds, with `module` set.
It proposes only a module with a package other modules can import: one that
isn't `main` and has no `internal` element in its import path, the module's own
path included. A module of only commands and internal packages, as an
application's often is, would always show an empty API. Like the Go tool,
`explore` skips `testdata/`, `vendor/` and directories starting with `_` or `.`.

A module that is an application (its own package is `main`) mostly holds its own
machinery, shared between its commands rather than published, so `explore`
proposes it for its client packages alone, naming them in `patterns` (`./api`).
A package is a client package when its directory is named `api`, `client` or
`sdk`, when its package doc comment calls it a client
(`Package api implements the client-side API`), or when another module of the
repository imports it. An application with none isn't proposed. To read the
whole module instead, set `patterns` to `["./..."]`. The relevance hints follow
`patterns`: `./api` hints `api/*.go` and `go.mod`, so a sweep samples the
changes to the client package rather than every change.

A root module that is a server or a CLI often keeps the API people import in a
nested module, such as `api/` or `sdk/`. So beside the root module, `explore`
also proposes each nested module that looks published: one the root `go.mod`
requires or replaces, or one with its own version tags (`api/v1.2.0`, or
`sdk/v2.0.0` for a major version's module in `sdk/v2`). It leaves out nested
modules that nothing requires and that have no tags, like a tools module. When
the root module is a program (a `main` package at the root, or no packages but
`main` ones, such as `cmd/` commands, and `internal/` ones), the published
libraries are listed before it, so a sweep that caps how many projections it
tries per extractor tries them first.

- **The project's own Go toolchain** (1.24 or newer, found as `go` on `PATH` or
  configured via `goPath`). It runs `go list -export -compiled -deps` to resolve
  packages and build export data for dependencies, then type-checks the matched
  packages from source. Running the toolchain over your module (including any
  cgo) is why `--trust` is required.
- **A small standard-library program**, the Go SDK's `cmd/go-public-api`,
  shipped as source with Projections and executed with `go run` (or a prebuilt
  binary at `goHelperPath`), so nothing needs to be downloaded to run it. Build
  a `goHelperPath` program with the project's own Go
  (`cd packages/extractors/sdk-go && go build -o <destination> ./cmd/go-public-api`);
  one built from the Go SDK's old `internal/helper` no longer works for this
  extractor.
- **Projections' module and build caches.** Go never downloads another toolchain
  (`GOTOOLCHAIN=local`). It downloads modules into a
  [module cache Projections keeps](../../runner/caches.md#toolchain-caches) to a
  size budget (4 GiB by default), copying those your own module cache already
  holds rather than fetching them again, and builds into a build cache it keeps
  to 2 GiB, not your own `~/go/pkg/mod` and `~/.cache/go-build`, so a sweep
  doesn't grow your caches by gigabytes. A `GOMODCACHE` you set and grant is
  used as it is instead. Because extractors only see environment variables you
  grant, include `HOME` (plus any custom `GOPATH`, `GOMODCACHE`, or `GOFLAGS`)
  in `execution.environment`; `projections explore` and `adopt` grant `HOME`,
  `GOPATH`, `GOMODCACHE` and `GOCACHE` (which Projections' own build cache
  replaces). In offline environments, module dependencies must already be in
  your module cache or vendored. When `go.mod` (or the workspace's `go.work`)
  needs a newer Go than the one on `PATH`, `projections explore` reports it as
  an install need before anything runs, and the extraction's error names the
  version: install it, or set `GOTOOLCHAIN=auto` and grant `GOTOOLCHAIN` so Go
  may switch to it (offline, only to a toolchain a module cache already holds).
  Go's temporary build directories (`go-build*`) go in a private `GOTMPDIR` that
  is removed when the extraction ends, even on timeout.

The ten-minute default is sized for a first run: a large root module
type-checked with an empty Go build cache on a 2-vCPU runner (the slowest seen
took about 7 minutes; warm runs take seconds to a minute). A larger one can take
longer still: set `execution.timeoutMs` (up to 3600000, an hour) to give it
more.

Source locations are always relative to the repository root, including for a
module below it. A revision without the module's `go.mod` (before it was added)
yields an absent, empty API rather than failing.

Each importable package becomes a `package` entity, and each exported symbol
becomes a `constant`, `variable`, `function`, or `type`, with `method` entities
for exported methods in its method set and `field` entities for exported
selectable fields (including promoted ones). IDs use the import path
(`go:example.com/ledger.Ledger.Len`), so moving a declaration between files in
the same package produces no diff. Every declaration records its full contract
(type without parameter names, exact constant value, method receiver,
comparability, and numeric sizes) so the `api-compatibility` rules can evaluate
it. The contract writes the predeclared `any` as the empty interface it stands
for, `interface{}`, since Go treats them as one type, so respelling either as
the other is no compatibility change. A package's own type named `any` stays
distinct, and the signature shown keeps the source's spelling. Load or
type-checking errors fail the extraction rather than emitting a partial API.

## Options

<!-- generated: inputs -->

| Input          | Meaning                                                                               |
| -------------- | ------------------------------------------------------------------------------------- |
| `goHelperPath` | Optional compatible helper executable.                                                |
| `goPath`       | Go executable.                                                                        |
| `module`       | Module directory (holding go.mod), relative to the repository root; default the root. |
| `patterns`     | Go package patterns, relative to the module; default ["./..."].                       |

<!-- end generated: inputs -->

## Extending it with your conventions

The built-in is composable: it is composed from the Go SDK's public
[`publicapi`](../../../packages/extractors/sdk-go/publicapi/README.md)
components. When your API follows a convention the built-in can't know, such as
packages under `exp/` that are experimental, or test-helper packages that aren't
published, write it as a pass of your own and assemble it with the built-in's
components in a small typed program, run as a custom extractor, without forking
the built-in. See
[Extending](../../../packages/extractors/go-public-api/README.md#extending).

## What a comparison shows

The [`api`](../renderers/api.md) renderer displays every declaration with its
signature, either side by side or in a unified diff:

- **Added, removed, or modified declarations** appear with inline signature
  diffs.
- **Renames** are shown only when declared in `correspondence` in your
  definition; otherwise a renamed or moved symbol appears as a removal and an
  addition.

The summary bar tallies declarations and deltas (for example,
`36 declarations +10 −1 ~6`).

### Classify changes as breaking

The default comparator only reports _that_ a declaration changed. To see whether
a change breaks importers, name the built-in
[`api-compatibility`](../../../packages/comparators/api-compatibility/README.md)
comparator, which ships with the CLI. `projections explore` proposes this
extractor with it, so an adopted definition already names it:

```json
{
  "id": "api",
  "title": "Public API",
  "extractor": "go-public-api",
  "renderer": "api",
  "comparator": "api-compatibility",
  "execution": { "timeoutMs": 300000, "environment": ["HOME"] }
}
```

Each change is then classified as `breaking`, `additive`, `compatible`, or
`unknown`, paired with a reason and the rule that triggered it, following
`apidiff` and the Go 1 compatibility guarantee:

- **Breaking** covers removed exported names, methods, or fields (`removed`), a
  symbol changing kind (`kind`), type or constant value changes (`type`,
  `value`), adding a method to an interface that external packages can implement
  (`interface-method-added`), moving a method to the pointer method set
  (`method-set`), making a struct non-comparable (`comparable`), or a type
  stopping implementation of an exported interface from the package
  (`implements`).
- **Additive** covers new exported names, methods, or fields (`added`), adding a
  method to an interface that already has an unexported method, or moving a
  method to the value method set.
- **Compatible** covers widening a numeric type within its family, dropping a
  channel direction, or renaming a parameter (parameter names are not part of a
  Go type, so only the displayed signature changes).

The summary bar groups counts by severity with breaking changes first
(`2 breaking changes · 5 additive changes`), and clicking any count filters to
those changes. Breaking changes appear at the top of the diff with their
reasons, and the **Breaking only** toggle (`breakingOnly` in
`presentation.rendererOptions`) hides the rest. The counts are also in
`metadata.compatibility.counts` for tools that report on them. See
[API compatibility](../../models/api-compatibility/go.md) for the full rule
list.

## Start from this definition

<!-- generated: definition -->

```json
{
  "comparator": "api-compatibility",
  "execution": {
    "environment": [
      "HOME",
      "USERPROFILE",
      "APPDATA",
      "LOCALAPPDATA",
      "GOPATH",
      "GOCACHE",
      "GOMODCACHE"
    ]
  },
  "extractor": "go-public-api",
  "id": "go-public-api",
  "presentation": {
    "versionAttributes": [
      "value"
    ]
  },
  "renderer": "api",
  "title": "Go public API"
}
```

<!-- end generated: definition -->

## Limitations

- Build tags and the host platform determine which files are included;
  declarations gated for other platforms are not inspected.
- Compatibility checks reproduce `apidiff`'s rules rather than running `apidiff`
  directly on your module: changing a variable's type to a renamed unexported
  type is reported as a type change, and packages moved relative to the module
  root are not matched automatically.
- Because every revision is loaded and type-checked, module dependencies must
  resolve the same way `go build` requires.

## Related

- [`api`](../renderers/api.md) is the renderer that displays these declarations.
- The
  [`api-compatibility`](../../../packages/comparators/api-compatibility/README.md)
  comparator file builds on [the default comparator](../comparators/default.md)
  to classify breaking changes.
- [`typescript-public-api`](typescript-public-api.md),
  [`rust-public-api`](rust-public-api.md), and
  [`dotnet-public-api`](dotnet-public-api.md) provide the same model for other
  languages.

## How it works

See the [package README](../../../packages/extractors/go-public-api/README.md)
for what each declaration records, and
[Go support](../../../packages/extractors/go-support/README.md) for how the
toolchain and caches are handled.

## Build your own

Consider writing a custom extractor when exported Go declarations are not the
surface you need to review:

- **Another surface**, such as gRPC services from `.proto` files, HTTP routes
  registered on a router, CLI commands and flags (Cobra or `flag`), or
  environment variables a service reads.
- **Facts the type checker does not track**, like deprecation comments, which
  packages carry a stability guarantee, or owners from `CODEOWNERS`.
- **A different level of detail**, such as one entity per package or a package
  import graph.

Try the lighter options first: `patterns` scopes the API to the packages you
publish, and to keep these declarations while adding facts of your own (which
packages carry a stability guarantee, say), extend the built-in instead (see
[Extending it with your conventions](#extending-it-with-your-conventions)). To
adjust what counts as breaking (for example, in a `v0` module), copy
`api-compatibility.comparator.yaml` into the repository, edit its rules and name
its path as the comparator. To change the visual layout, keep this extractor and
write a custom renderer.

**In VS Code**, open the Projections view, choose **+ New Projection…**, and
select **Write a custom extractor, renderer or comparator** › **Custom
extractor** (or **Custom extractor and renderer**). Pick a language—your
repository's toolchain, Node.js, Python, or Go (`extract.go`)—to scaffold the
definition and a starter extractor under `.github/projections/<id>/`, paired
with the built-in graph renderer. You can also choose **Ask an agent to write
it** and describe what you want to see.

**With the CLI**, scaffold a Go extractor while keeping the `api` renderer:

```sh
projections init <id> --language go --renderer api
```

Any extractor that emits `api/v0` declarations with a `data.signature` works
with the `api` renderer. Run `projections show -p <id> --trust` while you
iterate—an open projection tab picks up your uncommitted edits ("Your edits")
and flags stale results, and the Testing view runs your projection's checks.
Walk through [Write your first extractor](../../guides/first-extractor.md) to
get started, and check
[Extraction schema](../../guides/schemas.md#extraction-schema) for the output
format.
