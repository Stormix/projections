---
description: The Swift extractor SDK (Swift 6.4, Foundation alone), its conformance driver and tests, built with SwiftPM
---

# The Swift extractor SDK

`ProjectionsExtractor`, the extractor SDK for Swift, is being built in slices
([#1787](https://github.com/githubnext/projections/issues/1787), the plan in
[extractor SDKs](../../../docs/design/proposals/extractor-sdks.md)). It needs
Swift 6.4 or newer, on Linux, macOS or Windows, and depends on Foundation alone.
It passes every tier of the
[conformance suite](../../../docs/contracts/extractors.md#conformance)
(`.sdks/swift.yaml`; the cases Swift rules out are declared in
[`gaps.json`](../../schemas/fixtures/sdk/gaps.json)). Every release attaches it
as a SwiftPM package ([installing](#installing)). The
[API reference](../../../docs/reference/swift-extractor-sdk.md) lists every
public declaration. Why it is built this way is
[below](#why-it-is-built-this-way).

```swift
import ProjectionsExtractor

@main
struct Packages {
    static func main() {
        Extractor.run { request in
            var extraction = Extraction()
            for path in try request.files() where path.hasSuffix("Package.swift") {
                extraction.entities.append(Entity(id: "package:\(path)", kind: "package", label: path))
            }
            return extraction
        }
    }
}
```

An error the extractor doesn't catch is reported in the SDK's words alone: a
pull request or CI artifact shows which stage failed, how a tool `Request.run`
ran ended, or the error's type
(`The extractor failed with Packages.ManifestError`), and the whole error is in
the run's log, never its message, which can hold a tool's output or a secret.
**To share why, throw `Extractor.fail` with a reason in your own words**,
keeping tool output and secrets out of it:
`throw Extractor.fail("No Package.swift in the project: set inputs.package")`.
`Extractor.run(summaries: .messages)` designates your errors' messages for
output instead: you are then responsible for none of them holding a tool's
output or a secret, and a tool's error still says only the SDK's words. Either
way, a tool run with a `ToolCommand.purpose`, what the extractor was doing in
your words, leads the summary with it
(`Reading the package failed: swift exited with exit code 1`).

## Swift versions and platforms

The SDK needs Swift 6.4, the oldest toolchain swift.org still supports on Linux,
macOS and Windows: it publishes patch releases for the newest release series
alone (6.3's last, 6.3.3, came before 6.4.0). Its package's tools version is
6.4, it builds in the Swift 6 language mode with strict concurrency checking,
and CI builds and tests it on 6.4. On macOS that is Xcode 27, or swift.org's
toolchain, and the package needs macOS 15 or newer, whose standard library and
Foundation it uses.

## Installing

A custom extractor needs nothing installed: `projections init --language swift`
writes a package, `Package.swift` and `Sources/Extract.swift`, which need Swift
6.4 or newer, that the CLI builds and runs with `swift run`. The CLI carries a
copy of the SDK and names its directory in `PROJECTIONS_SWIFT_SDK` for the
package's manifest, which depends on it by path when that's set
(`.package(name: "projections-swift", path:)`, named so that a directory of any
name serves, read from `Context.environment`), else on the mirror by URL at the
CLI's version (`.package(url:exact:)`). Your repository holds only your own
source.

SwiftPM would otherwise build into the package's `.build`, inside the examined
repository, so the runner names a build directory in the projection's extractor
cache (`--scratch-path`) for an extractor whose command is the bare name `swift`
with the subcommand `run`, unless the command names one or skips the build. An
SDK the extractor's environment names in `PROJECTIONS_SWIFT_SDK` (a granted
variable, or one its container image sets) comes first, and gets the same build
directory. In a container, the bundled package is mounted read-only and the
build goes to a tmpfs that may run what it holds.

A starter built outside the runner (from Xcode, say) resolves the SDK from the
mirror, so it builds that way only once the mirror publishes. Until then, the
runner's build works, as does setting `PROJECTIONS_SWIFT_SDK` to a copy of the
SDK.

To depend on it yourself: the SDK is a SwiftPM package, `projections-swift`, at
the CLI's version, with two libraries: `ProjectionsExtractor`, and
`ProjectionsExtractorTesting`, the extension harness. Every release attaches it
as a source archive, `githubnext-projections-swift-<version>.tar.gz`, with its
`.sha256`: download both from the release, check the archive with
`shasum -a 256 --check`, and unpack it into your repository, which gives a
`projections-swift/` directory to depend on by path:

```swift
// swift-tools-version: 6.4
import PackageDescription

let package = Package(
    name: "my-extractor",
    platforms: [.macOS(.v15)],
    dependencies: [.package(path: "Vendor/projections-swift")],
    targets: [
        .executableTarget(
            name: "MyExtractor",
            dependencies: [.product(name: "ProjectionsExtractor", package: "projections-swift")]
        )
    ]
)
```

Once its mirror repository, `githubnext/projections-swift`, syncs (each release
tags it with its version without the `v`), depend on it by URL instead, under
the same package name:
`.package(url: "https://github.com/githubnext/projections-swift", exact: "<version>")`.
From a checkout of this repository, depend on `packages/extractors/sdk-swift` by
path, whose package is `sdk-swift`.

## The API

- The entry point: `Extractor.run` reads the request on stdin, runs your
  extractor and [publishes](../../../docs/contracts/extractor-result.md) its
  extraction (finished: items checked and in order, the subject's presence
  filled in, the warnings beside it) or failure report to the file the request
  names, or else to stdout, and exits; your program's own `main` calls it
  ([0075](../../../.decisions/0075-run-and-extract-entry-names.md)).
  `Extractor.run(request:)` runs one on a request you give and returns what it
  wrote, as a test does. `Extractor.fail` makes the `ExtractorFailure` to throw,
  and `Extractor.log` writes diagnostics to stderr, the run's log.
- `Request`: the request's accessors (`root`, `project`, `definition`, `inputs`,
  `checkout`, `cacheDirectory`, `trusted`; `message`, the request as the
  protocol's types read it), the revision's files (`files()`), the subject's
  anchors (`subjectExists`, `subjectMatches`), warnings (`warn`, `Diagnostic`),
  the extraction finished and written (`finish`, `encode`), and tools run
  without a shell with bounded output (`run`, `ToolCommand`, `ToolOutput`,
  `ToolError`), after checking trust, with the definition's environment grants
  (`grantedVariables`, `toolEnvironment`).
- Paths and reads: `repositoryPath`, `resolvePath`, `readBytes` and `readText`
  keep a path inside the repository and read only the revision's own files
  within the declared scope, never through a symlink: each directory is opened
  relative to the one before it with `O_NOFOLLOW`. A refusal is an
  `ExtractorInputError`. A commit the runner gives as Git objects, with nothing
  on disk (`repository.mode` `git-objects`), is listed from its tree and read
  with one `git cat-file --batch`: a symbolic link is listed but never read, and
  `Request.root` says the request has no `repository.root`. Foundation has no
  no-follow open on Windows, so there a read from a revision on disk is refused
  rather than risked; Git objects read everywhere.
- Generated values: `Basis` (each part SHA-256, `model` kept verbatim), its
  `digest`, `Generations.read(from:)` and `generate(path:basis:_:)`, and
  `JSONValue.canonicalJSON` (RFC 8785).
- Token estimates: `Tokens.estimate(_:estimator:family:)`,
  `Request.estimateTokens`, and `Tokens.estimators`, a port of the reference
  estimator with every version's weight table.
- The protocol's types: `Extraction`, `Entity`, `Relationship`, `Evidence`,
  `ExtractorRequest` and the rest, generated as `Codable` structs. Decoding is
  lenient: a field this SDK doesn't know is kept in `unknownFields` and written
  back, so a newer runner's request is read and a document is written as it was
  read. An enum is an extensible string type (`Confidence.derived`, or any other
  value a newer schema gives), and a field that may be absent or null is a
  double optional, nil when absent and `.some(nil)` when null.
- `Written`: a declaration's written form (`api/v0`'s `data.written`), pushed a
  fragment at a time, so its `signature` and `fragments` always agree;
  `Written.text(_:of:)` joins the fragments of one `contract` structure.
- Each domain schema's kinds, what their `data` holds, and a factory per kind:
  `try Database.column(id:label:data:)` with a `Database.ColumnData`, or
  `API.method(id:label:data:)`.
- JSON: `JSONValue`, `JSONObject` (which keeps its members in order) and
  `JSONNumber` (which keeps the number as written), read strictly (a member
  named twice is refused, as the Engine refuses it) and written as JavaScript
  writes them. Swift compares strings by canonical equivalence, so the SDK
  compares paths and IDs by their code units instead, as the Engine and the file
  system do.
- `Pipeline` and `Stage`: named stages over a context of your own type, so a
  reader written in plain Swift slots in as a stage. `before`, `after`,
  `replacing` and `without` each return a new pipeline, and one that names a
  stage the pipeline doesn't have, or would leave it two stages with one name,
  fails before any stage runs. A stage's error is a `StageError` naming it.
  `Graph` keeps the items stages draw once by ID, in order, and
  `ExtensionNamespace` the namespaces a team's items go in.
- `ProjectionsExtractorTesting`, a product of its own: the extension conformance
  harness. `Preservation.compose(builtIn:extend:)` runs a built-in once and an
  extension twice, and throws a `PreservationError` unless the extension keeps
  the built-in's schema and every one of its items, draws a well-formed
  extraction, and draws the same one again; it returns the IDs the extension
  adds.
- `Contract`: the contract's constants (`Contract.protocolVersion`,
  `Contract.maxWarnings`).

An error that wraps another conforms to `ChainedError` (its `underlyingError`),
as the SDK's own do, and so does Foundation's `NSError` with an
`NSUnderlyingErrorKey`: a failure's summary follows the chain, and the run's log
shows every error in it.

## Generated and hand-written

`tools/sdkgen` generates `Sources/ProjectionsExtractor/Generated/` from the SDK
contract ([`contract.json`](../../schemas/fixtures/sdk/contract.json)) and the
published schemas: the constants, the shared messages, the token estimator's
weight tables, the protocol's types and each domain schema's. Don't edit them;
`tools fix --only sdkgen` regenerates them. Everything else is written by hand.
`Conformance/` is the suite's driver, a package of its own that uses the SDK
through its public API alone, and `Tests/` the SDK's own tests.

## Building and testing

`swift build` and `swift test` (Swift Testing, which the toolchain includes)
build and test it, with no package to fetch. `tools check --only swift` builds
it with its tests and every warning an error, builds the conformance driver, and
holds the sources to `swift format lint`, as `.swift-format` configures it;
`tools test packages/extractors/sdk-swift` runs its tests, and
`tools test sdk-conformance` the suite. CI does all three on Linux and macOS,
and runs the tests on Windows. `tools/scripts/swift-toolchain.mjs install`
installs the toolchain CI uses, swift.org's 6.4.4, checked against its pinned
digests. `npm run docs:generate` draws the API reference with the
`swift-public-api` built-in.

`scripts/release-asset.mjs` packs the source archive a release attaches, and
`scripts/check-package.mjs` proves it by building an extractor on it, as the
`swift` gate and the release do
([the Swift mirror](../../../docs/maintainers/swift-mirror.md)).

## Why it is built this way

Every extractor SDK follows
[decision 0111](../../../.decisions/0111-extractor-sdks-language-alone-and-idiomatic.md):
it depends on its language alone, generates its types with `tools/sdkgen`, and
follows its language's idioms. What that means here:

The Swift extractor SDK depends on Foundation alone and needs Swift 6.4. It is a
SwiftPM package with one library product and module, `ProjectionsExtractor`, and
its testing harness, `ProjectionsExtractorTesting`. Its core carries its own
strict JSON reader and writer, and `Encoder` and `Decoder` over its JSON values.
Its protocol and domain types are `Codable` structs generated by `tools/sdkgen`.
It builds in the Swift 6 language mode, tests with Swift Testing, and is linted
with the toolchain's `swift format`. Its names follow Swift's API Design
Guidelines where they differ from the other SDKs':

- Members in lowerCamelCase, constants included (`Contract.protocolVersion`),
  types in UpperCamelCase, and acronyms in one case (`previousIDs`, `API`).
- Accessors are properties (`request.root`), throwing where reading one can
  fail; the process entry is `Extractor.run`, as
  [0075](../../../.decisions/0075-run-and-extract-entry-names.md) names it,
  called from the program's own `main`.
- Errors are named as Swift names them: `ExtractorFailure`, `ToolError` with its
  `Reason`, `StageError`, `ProtocolError`; one that wraps another is a
  `ChainedError`.
- The request message is `ExtractorRequest`, beside the SDK's `Request`; an enum
  is an extensible `RawRepresentable` string type (`Confidence.derived`); each
  domain schema is a caseless enum of its records and factories
  (`Database.column(id:label:data:)`).

### Why

- **Foundation alone.** Each SDK's core depends on its standard library alone
  ([the proposal](../../../docs/design/proposals/extractor-sdks.md#consumption-in-our-own-builds)),
  so a team adds the SDK and resolves nothing else.
- **Its own JSON.** Foundation's `JSONSerialization` and `JSONDecoder` keep no
  member order, read a member named twice silently, lose a number's digits, and
  differ between Darwin and Linux. A strict reader refuses duplicates as the
  Engine does, keeps every number as written and every object in order, and
  reads alike on every platform; the `Encoder` and `Decoder` over it keep both
  through `Codable`.
- **Swift 6.4.** It is the oldest toolchain swift.org still supports on Linux,
  macOS and Windows: it publishes patch releases for the newest series alone
  (6.3's last came before 6.4.0). CI builds on it, so nothing newer creeps in.
- **`Codable` structs, kept lenient.** Swift's own types are what a Swift author
  reads and writes; each keeps the fields it doesn't know in `unknownFields`, so
  a newer runner's request is read and written back whole. Normalization also
  takes an extraction as JSON (`Request.finish` of a `JSONObject`), so every
  protocol case the types rule out still runs.
- **Strings by code unit.** Swift's `String` compares by canonical equivalence,
  so two paths or IDs the file system and the Engine tell apart (a precomposed
  `é` and `e` with a combining accent, as macOS writes names) would be one. The
  SDK compares, hashes and orders them by their code units.
- **The names.** A product named after the module is SwiftPM's convention; the
  plan's `Projections` would say nothing of extractors beside a renderer SDK.
  Swift's guidelines ask for lowerCamelCase constants and acronyms in one case,
  and the owner asked for each language's idiom, as for Java's
  ([0058](../../../.decisions/0058-java-sdk-jdk-alone.md)).

### What follows

- A Swift built-in's library is a package of its own beside the SDK, depending
  on the SDK and Foundation alone.
- Packaging ships the package from the mirror repository the plan names, with
  `Package.swift` at its root, and a source archive attached to each release.
- An error holding several has no standard Swift form, so the conformance cases
  that need one are declared gaps.
- Foundation has no no-follow open on Windows (`openat` with `O_NOFOLLOW`, or
  `NtCreateFile` relative to a directory's handle), so a read from a revision on
  disk is refused there rather than risked; Git objects read everywhere.
- Foundation has no SHA-256 on Linux or Windows, so the SDK carries one for a
  basis's digest.

### Rejected alternatives

- `JSONSerialization` or `JSONDecoder` alone: no order, no duplicates refused,
  numbers rounded, and different results on Darwin and Linux.
- A third-party JSON package: a dependency for every team, at a version that may
  clash with theirs.
- Records over JSON, as Java's: Swift's `Codable` gives typed, lenient structs
  without them.
- Swift 6.0: swift.org no longer patches it, and CI would test a floor no one
  supports.
- XCTest: Swift Testing is the toolchain's current framework on every platform.
