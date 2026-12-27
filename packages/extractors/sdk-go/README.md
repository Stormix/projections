---
description: The Go library for writing extractors
---

# Go extractor SDK

`github.com/githubnext/projections/packages/extractors/sdk-go` is the Go library
for writing a Projections [extractor](../../../docs/contracts/extractors.md): a
process that reads one extractor request on stdin and
[publishes](../../../docs/contracts/extractor-result.md) one extraction to the
file the request names, so stdout is free for any output (`Log` writes
diagnostics to stderr). Its `extractor` package does what
[`@githubnext/projections-sdk/extractor`](../../sdk/README.md) does for
TypeScript and [`projections-extractor-sdk`](../sdk/README.md) for Rust: it
reads the request, and writes the extraction with the protocol's fields filled
in and its items in the Engine's order, so an extractor handles none of the
protocol's JSON. It uses only Go's standard library. No SDK is required: an
extractor can be written in any language.

## Write an extractor in Go

Add the module, at the release of the Projections that runs your extractor (see
[Versions](#versions)):

```sh
go get github.com/githubnext/projections/packages/extractors/sdk-go@latest
```

```go
package main

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/githubnext/projections/packages/extractors/sdk-go/extractor"
)

func main() {
	extractor.Run(func(request *extractor.Request) (extractor.Extraction, error) {
		root, err := request.Root()
		if err != nil {
			return extractor.Extraction{}, err
		}
		text, err := os.ReadFile(filepath.Join(root, "flags.txt"))
		if err != nil {
			return extractor.Extraction{}, err
		}
		var extraction extractor.Extraction
		for _, flag := range strings.Fields(string(text)) {
			extraction.Entities = append(extraction.Entities, extractor.Entity{ID: "flag:" + flag, Kind: "flag", Label: flag})
		}
		return extraction, nil
	})
}
```

Name it in a projection definition with its sources, so a change to it is
recognized. A custom extractor gets only the environment its definition grants,
so grant what the Go command reads (its caches, and where modules are), and
download the module beforehand (`go mod download`), as extractors run without
the network:

```json
{
  "id": "flags",
  "extractor": {"command": ["go", "run", "./tools/flags"], "sources": ["tools/flags"]},
  "renderer": "graph",
  "execution": {"environment": ["HOME", "GOCACHE", "GOMODCACHE", "GOPATH", "GOTOOLCHAIN", "GOFLAGS"]}
}
```

`go run` compiles the extractor on each run, which counts toward its timeout;
for a large extractor, build it once and name the executable instead.

[`examples/flags`](examples/flags) is a complete example with tests: it lists
the revision's files, reads each `flags.txt` and links each file to the flags it
declares, with evidence.

### Say why it failed

If `extract` returns an error, a pull request or CI artifact shows only the
SDK's words (`The extractor failed with *fs.PathError`, or how a program it ran
ended) and where the whole error is, never the error's message, which can hold a
program's output or a secret; the whole error goes to stderr, the run's log.
**To share why, return `extractor.Fail` with a reason in your own words**,
keeping program output and secrets out of it:
`return extractor.Extraction{}, extractor.Fail("No flags.txt in the project: add one", nil)`.
`extractor.RunWith(extractor.SummariesMessages, extract)` designates your
errors' messages for output instead: keeping program output and secrets out of
them is then yours, and a failed program still says only how it ended.

Run a tool with
`request.Run(extractor.ToolCommand{Tool: "go", Args: …, Purpose: "Listing the packages"})`:
an argument list, never a shell, with the base environment and the variables the
definition grants, its stdout bounded by `execution.maxOutputBytes`. When it
fails, the summary says which tool and how, led by your `Purpose`
(`Listing the packages failed: go exited with exit code 1`), in either mode. The
purpose is shared too: you are responsible for it holding no program output and
no secret.

On Windows, a tool resolved to a `.cmd` or `.bat` file (including a bare name
found through `PATHEXT`) refuses arguments containing `" % & | < > ^ !` or a
line break. The error identifies the argument's position, not its contents:
those characters cannot be passed literally to a batch file. Use a program
rather than a batch file, or explicitly run `cmd.exe` with an authored command
line.

## What it provides

- `Run(extract)` runs the extractor process: it reads the request, calls
  `extract` and publishes its extraction, or publishes a failure report, writes
  `error: ` and the message to stderr and exits with status 1.
- `Log(args...)` writes a line to stderr, the run's log, as `fmt.Println` does.
- `ReadRequest(os.Stdin)` reads the request, failing with a clear message when
  there is none, it isn't a JSON object or it speaks another protocol version.
  `Request` holds the protocol's fields, with accessors:
  - `Root()`: the project's directory in the examined revision, where its files
    are read and to which evidence is relative; `RepositoryRoot()` and
    `Project()`, what it is made of;
  - `Files()`: the project's files in the revision, in byte order: the
    revision's own files (as the runner listed them before any prepare step, or
    as Git lists them) and the build output the definition declares, within the
    enforced scope. List files with it rather than walking `Root()`, which in
    place also holds installed dependencies and build output;
  - `ReadBytes(path, max)` and `ReadText(path)`: a file of the revision, by its
    path in the project, never read through a symlink and only when it is one of
    the revision's own files within the scope (`ReadText` at most 32 MiB, and
    UTF-8). A commit the runner gives as Git objects, with nothing on disk, is
    listed from its tree and read from its objects (with `git cat-file`, without
    the user's Git configuration, hooks or fetching), as the Rust and Python
    SDKs read it: a symbolic link is listed but never read, and a submodule
    isn't a file;
  - `SubjectExists(path)` and `SubjectMatches(glob)`: whether an anchor of what
    the projection describes (a workflow, a manifest, a schema file) is in the
    revision. `Run` then reports the extraction's `presence` (`absent` when no
    anchor checked exists, which must leave it without items, and adds those
    anchors to `missingInputs`), so a revision from before the subject existed
    extracts as absent rather than failing. Once one exists, those checked
    beside it, such as a fallback location, aren't missing;
  - `Inputs()` and `DecodeInputs(&v)`: the definition's inputs, as a map or
    decoded into your own type; `Definition()` and `ID()`;
  - `Checkout()`: where the project's dependencies are installed, if anywhere;
  - `CacheDirectory()`: the extractor's own cache directory for its projection,
    kept across runs and revisions for what it builds and downloads, never its
    extractions;
  - `Trusted()`: whether the run is trusted (`--trust`); check it before running
    repository code or ecosystem tools.
- `Extraction`, `Entity`, `Relationship`, `Evidence` and the rest are the
  protocol's types. An `Extraction`'s JSON always carries the protocol's version
  and its schema (`graph/v0` unless `Schema` names another), so an extractor
  can't leave either out. `Result` publishes it once, `Write` writes it to any
  writer, and `Normalize` returns it as they write it: checked (nonempty IDs,
  unique across entities and relationships; each entity's kind; each
  relationship's kind, from and to; a domain schema) and its items sorted by ID
  in the Engine's order. A value JSON can't hold, such as an infinite number, is
  an error naming its item. Without `Run`, call `request.Finish` before `Result`
  to report what the subject checks found.
- For [generated values](../../../docs/design/generated-values.md), such as
  summaries a language model writes: `NewBasis` records what a value was
  generated from (each part hashed, the model kept verbatim), `BasisDigest`
  names it, and `LoadGenerations` reads the runner's generation store, so
  `Generate` reuses the stored value for the same declared path and basis, and
  equal inputs give byte-identical text. `CanonicalJSON` is the RFC 8785 JSON
  the Engine hashes, and `CompareUTF16` the order it sorts IDs in.
- The `extractor/database` package builds `database/v0` extractions, as the Rust
  SDK's `database` module does: an `Emitter` adds tables, columns and
  constraints and joins them (`contains`, `constrains`, `references`,
  `foreign-key` and `many-to-many`), with each item's evidence and confidence,
  and `ItemID` and `ColumnID` write the IDs the schema built-ins share.

The [API reference](../../../docs/reference/go-extractor-sdk.md) lists every
type and function.

## Versions

The module is released with Projections and has its version: each release
`vX.Y.Z` also tags `packages/extractors/sdk-go/vX.Y.Z`, which is the version
`go get` resolves. Use the version of the Projections that runs your extractor;
a request from another protocol version fails with a message saying so.

## Development

`go test ./...` in this directory runs its tests. The cases every SDK shares run
through its conformance driver (`internal/conformance`) with
`npm run tools -- test sdk-conformance`; see
[conformance](../../../docs/contracts/extractors.md#conformance). Its constants,
shared messages and protocol types (`contract.go`, `protocol.go`) are generated
from the SDK contract and the schemas by `tools/sdkgen`; their methods are
written by hand beside them. From the repository's root,
`npm run tools -- test packages/extractors/sdk-go` does the same and
`npm run tools -- check --only go` runs gofmt and go vet.

The SDKs in every language share their concepts and names, differing only where
a language's idioms require it; a change to one is checked against the others in
[SDK consistency](../../../docs/contracts/extractors.md#sdk-consistency).
