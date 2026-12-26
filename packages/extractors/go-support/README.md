---
description: "Shared support for the Go extractors: running the Go SDK's programs"
---

# Go support

`projections-extractor-go-support` is shared by the Go extractors; it registers
no extractor itself. It runs a program of the
[Go SDK module](../sdk-go/README.md) with the project's own Go toolchain and
returns its JSON output. Each Go built-in is a program of its own in the Go SDK
(`cmd/<id>`), which reads the extractor request on stdin, as an extension of it
does. The legacy helper (`internal/helper`), whose `packages` mode reports the
loaded packages, is a smoke test of loading that no built-in runs.

A built-in that runs none of the repository's code (`go-orm-schema`) runs its
program with `run_machine_program` instead, without `--trust`: the first `go` on
`PATH` outside the repository, at least 1.24, in the Go SDK module's directory,
with the extractor's base environment and none of the user's Go settings
(`GOWORK=off`, `GOTOOLCHAIN=local`, `GOENV=off`, an empty `GOFLAGS`, no proxy,
checksum database or cgo, a private `GOPATH` and temporary directory). The
program gets the revision's files listed, as the runner lists them, and reads
them through the Go SDK, from the directory or the Git objects the runner gives.

```rust
// A built-in: its program, with the request on stdin.
let request = serde_json::to_string(cx.request())?;
let extraction = projections_extractor_go_support::run_program(cx, "./cmd/go-request-flows", vec![], Some(&request))?;
// The legacy helper's smoke test, in `inputs.module` (see `module(definition)`).
let patterns = projections_extractor_go_support::patterns(definition)?;
let output = projections_extractor_go_support::run_helper(cx, "packages", patterns)?;
```

## Inputs

| Key            | Meaning                                                                                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `module`       | The module's directory (holding `go.mod`), relative to the repository root; default the root. It must stay inside the repository, without `..` or symlinks; the helper loads it. |
| `patterns`     | Go package pattern array, default `["./..."]`, interpreted from the module directory. Flags are rejected.                                                                        |
| `goPath`       | Go executable, default `go`. An absolute override also adds its directory to the helper's PATH for the `go list` it runs.                                                        |
| `goHelperPath` | Optional already-built program, bypassing `go run`.                                                                                                                              |

Running the helper requires `--trust`.

## Requirements

- The project's own Go toolchain, Go 1.24 or newer, on PATH or `goPath`
  (verified with Go 1.24.0 and 1.27.1; CI uses 1.25.7). Missing or older
  toolchains fail with an explicit requirement message; nothing is installed.
- Nothing else. The Go SDK module uses only the Go standard library (no
  `go.sum`, no vendored modules), and Projections ships its source with the
  executable (`helpers/go`). It runs `go run -mod=mod ./cmd/<id>` (or
  `./internal/helper <mode> -dir <module directory> <patterns...>`) from the
  module, so building it needs no network access or module cache.

Go downloads into **Projections' own module cache** and builds into its **own
build cache**, which the runner gives every extractor in `GOMODCACHE` and
`GOCACHE`, keeps across extractions and sweeps, and trims to size budgets (see
[toolchain caches](../../../docs/runner/caches.md#toolchain-caches)), so a sweep
never grows your own `~/go/pkg/mod` or `~/.cache/go-build`. The module cache is
given what yours holds first: the files of the module versions `go.sum` (and a
workspace's `go.work.sum` and members' `go.sum`) names that the module cache
`go env GOMODCACHE` reports for your own Go configuration holds, and the
checksum database records Go cached, are hard-linked or copied into it (copied
when Go may rewrite them in place), so dependencies you already downloaded are
not fetched or verified again, and everything else (`GOPROXY`, `GOPRIVATE`,
`GONOPROXY`, `GONOSUMDB`, `GOSUMDB`, `GOFLAGS`) is left as it was. A prebuilt
helper (`goHelperPath`) gets the same, and when Go may switch toolchains
(`GOTOOLCHAIN` other than `local`), so does the toolchain `go.mod` asks for. The
program marks the module versions it loads, so a trim keeps them longest. A
`GOMODCACHE` you set and grant through `execution.environment` replaces
Projections' module cache and is used as it is (the runner lists the caches it
set in `PROJECTIONS_TOOLCHAIN_CACHES`). Run by hand without the runner, it uses
that granted `GOMODCACHE` or your own module cache, and your own build cache as
`go env GOCACHE` reports it, or a private one when Go reports none
(`GOCACHE=off`). Like every extractor, a Go extractor sees only the variables
the definition grants, so grant the ones your configuration lives in, typically
`HOME` (or `USERPROFILE`, `LOCALAPPDATA` and `APPDATA` on Windows), and any of
`XDG_CONFIG_HOME`, `XDG_CACHE_HOME`, `GOPATH` and `GOENV` you set. They are used
only to ask Go where the caches are, never passed to the build. It runs with a
private `GOPATH` and `GOTOOLCHAIN=local` (Go never downloads another toolchain).
The project's own module dependencies are the project's concern: `go list`
resolves them as the repository's Go would. To use the CI's module cache or
vendoring, or to allow toolchain switching, grant any of `GOMODCACHE`, `GOPATH`,
`GOFLAGS`, `GOPROXY`, `GOTOOLCHAIN` (or other Go variables) through
`execution.environment`; granted `GOFLAGS` never change how the helper is built.
Without network access, the project's own dependencies must already be vendored
or present in the module cache. When the module cache can't be determined (for
example, with neither `HOME` nor `GOPATH` granted), the helper fails and asks
for `GOMODCACHE`.

## Programs

The Go SDK's [`goprogram`](../sdk-go/goprogram) package loads the program for
every Go built-in. It resolves packages with `go list -export -compiled -deps`,
which also builds export data for their dependencies, then type-checks the
matched packages (and any dependency that imports one) from source with
`go/types`, importing everything else from that export data, so each package has
one type identity. Build tags, GOOS, GOARCH and toolchain selection affect the
effective program. Load and type errors fail rather than producing a partial
program. A `Visitor` sees each matched package's files and type information as
soon as the package is checked; they are dropped once it returns, so only the
program's types stay in memory.

`go-request-flows` is `cmd/go-request-flows`, the default composition of the
public [`requestflows`](../sdk-go/requestflows/README.md) package, and
`go-public-api` is `cmd/go-public-api`, the default composition of the public
[`publicapi`](../sdk-go/publicapi/README.md) package. The legacy helper,
`internal/helper`, dispatches on its first argument, a mode: its `packages` mode
reports the matched packages and their package-scope names, a smoke test of
loading.

The module must keep using only the standard library; its `go` directive is the
oldest Go release Projections supports. Pass `goHelperPath` when a production
installation should not run `go run`, with the program built by the project's
own Go (the release it builds with, not an older one), from the Go SDK module:
`go build -o <destination> ./cmd/<id>` (`./cmd/go-request-flows` or
`./cmd/go-public-api`). It reads the export data the project's Go writes for
each dependency, and export data from a newer Go than the program's is a format
it can't read: the extraction then fails saying to rebuild it with the project's
Go. Rebuild it when the project upgrades Go. The
[extraction cache](../../../docs/runner/caches.md#extraction-cache) never serves
an extraction from a program since rebuilt at the same path.

## Tests

Unit tests cover toolchain detection, cache resolution and argument handling
with a fake host. `cd ../sdk-go && go test ./...` covers the programs' own
logic, such as the error for export data from a newer Go.
`PROJECTIONS_NATIVE_ECOSYSTEMS=1 cargo test -p projections-cli --test native_tools native_go`
runs the helper with the installed Go over `tests/fixtures/go` and the
multi-package `tests/fixtures/go-packages`.
