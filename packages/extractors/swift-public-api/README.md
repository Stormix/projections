---
description: "A Swift package's public API, from compiler symbol graphs (swift-public-api)"
---

# Swift public API — `swift-public-api`

The public declarations of a Swift package's library modules, read from the
compiler's symbol graphs, with the
[language-neutral contract facts](../../../docs/reference/schemas/api.md#contract).
The user guide is
[its page](../../../docs/builtins/extractors/swift-public-api.md).

<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `packagePath` | The package's directory; default `.` |
| `modules` | Modules to read; default the targets of the package's library products (`swift package dump-package`), or every graph imported |
| `scratchPath` | SwiftPM's build directory, relative to the package; default a private one per run, removed afterwards |
| `swiftPath` | Swift executable; default `swift` |
| `symbolGraphPath` | A folder of `*.symbols.json`; nothing is run, and no trust is needed |

The built-in is composable: it is the default composition of the public
[`swift-api`](../swift-api/README.md) library's stages, and this crate only
describes it. A team's own API conventions, such as leaving its underscored
declarations out, are stages it adds in a small custom extractor; see
[Extending](#extending).

## Requirements

- The package's Swift toolchain, 5.9 or newer (`dump-symbol-graph` with
  extension block symbols); verified with Swift 6.4.2 (Xcode 27.2). It never
  installs a toolchain.
- `--trust`: building runs the package's build tool plugins and macros. When
  `dump-symbol-graph` fails but has written the graph of every module the
  extraction reads (on Linux SwiftPM can't emit one for the test modules it
  synthesizes), the extraction uses them and records the failure as a warning.
  Importing `symbolGraphPath` needs no trust.
- A build that fails is reported by its compiler errors (`swift-api`'s
  `build.rs`): how many distinct located errors the compiler wrote and where the
  first is, at its file when that is in the project, read from all SwiftPM said,
  colors and its progress on the same line removed. The first error is in the
  extractor's words (decision 0034): `no such module <name>` with a hint for a
  missing module whose name is a Swift identifier, else `a compiler error`; the
  compiler's text stays in the log. SwiftPM writes each failed compiler command
  line after the errors, longer than the end of a tool's output a failure keeps,
  so that end is only `error: Build failed`. All it said goes to the run's log
  whole.
- Symbol graph format 0.x; another major version fails rather than being
  misread.

## Mapping

`model.rs` reads every graph of the selected modules and indexes symbols by
module and precise identifier (USR): a module that re-exports another holds the
same symbols with its own relationships. Relationships give each symbol its
parent (`memberOf`, `requirementOf`, `optionalRequirementOf`), which is its
`contains` parent; top-level symbols are in their module. Default
implementations (`defaultImplementationOf`) aren't separate declarations: they
make their requirement non-`abstract`. `conformsTo` and `inheritsFrom` become
`supertypes` (`extends` for a superclass or a protocol's inherited protocol,
`implements` otherwise), named by the target's module and path, or the graph's
fallback name for types outside the selected modules. Extension block symbols
(`swift.extension`) of types outside the graph are `extension` entities holding
the conformances and members they add.

Before that, the re-exports stage (`swift-api`'s `reexported.rs`) leaves out
what a module re-exports from outside the package. A symbol is the package's
when the module that declares it, read from its precise identifier as Swift
demangles it (the module of the innermost extension it's in, a constrained
extension's included, else the one the identifier starts in), is one of the
package's. When the identifier doesn't say (an extension block of conformances
alone, a C declaration, an identifier Swift's demangler wouldn't read), it's the
package's when the compiler located it in one of the project's files (`files()`;
under the package's directory when it was dumped here, else at any directory,
for graphs generated elsewhere). A member of one of the package's symbols is the
package's too, as an implicit `init(rawValue:)` is, unless its identifier names
another module. The package's modules are every graph's when they were dumped
(`dump-symbol-graph` writes none for dependencies); imported graphs can include
dependencies' (`swift build -emit-symbol-graph` writes them all), so theirs are
the modules read and those that declare something located in the package's files
(the project's under `packagePath`, never another package's beside it),
whichever graph holds it, or, for graphs imported without the package's sources
(no Swift file but manifests there), every graph's, with every location counting
as the package's. Everything else is left out: on Linux,
`@_exported import FoundationNetworking` puts all of `FoundationNetworking` in
the module's graph, and a source-built dependency's module comes with locations
in its checkout. The package's members of a type left out move to a synthesized
extension block of that type, as the compiler writes them for a module it
doesn't re-export, with the conformances it adds to protocols of the package
(one it adds to a protocol outside the package can't be told from the type's
own, so it goes with the type). Its default implementation of a requirement left
out is a declaration of its own. Each module left out is a `re-export` entity
(`swift:Facade/import FoundationNetworking`, `source` the module), as
`rust-public-api` and `python-public-api` draw another package's re-exports,
including one that holds only extensions.

Declarations that share a path share an ID and form a single entity. This
includes overloads, a static and an instance property with the same name, and
members with the same name in differently constrained extensions
(`static let required` in both `extension Validation where Value == Bool` and
`where Value == Int`). The entity's signature has one line per declaration, in
source order. Each line adds the constraints from its extension not shared by
the others to its `where` clause, before any accessors
(`static let required: Validation<Bool> where Value == Bool`). Its contract
keeps the facts shared by every declaration (taking `declaration`, `term` and
`visibility` from the first) and every declaration's `signatures`. Each
declaration's own contract is in `native.declarations`. Its evidence lists every
declaration.

`model/contract.rs` turns a symbol into a contract: its kind's `declaration` and
`term` (the symbol kind without `swift.`), `open` and `sealed` from
`accessLevel`, `readonly` and `type` from the declaration fragments,
`signatures` from `functionSignature` with defaults, variadics and `inout` read
from the declaration's parameter list (`model/fragments.rs`), own generic
parameters (those the parent declares are left out) and availability.
`native.where` lists its generics' same-type constraints and every constraint of
the extension that declares it, written as Swift writes them (`Value == Bool`,
`Value: Hashable`).

## Extending

Declarations a package marks as its own by convention, though `public` (a
leading underscore, as the standard library does, or a naming of your own), are
API to the built-in. Leave them out with a stage of your own before
`declarations`, which removes their symbols from the graphs. The extension is a
custom extractor: a small Rust program that runs the library's `run` with the
default composition and your stage. It draws every other declaration the
built-in draws, under the same IDs:

```rust
use projections_extractor_swift_api::{STAGE_DECLARATIONS, Stage, declared_name, defaults, retain_symbols};

fn main() -> std::process::ExitCode {
    let underscored = Stage::new("underscored", |database| {
        retain_symbols(&mut database.graphs, |symbol| !declared_name(symbol).starts_with('_'));
        Ok(())
    });
    projections_extractor_swift_api::run(|options| defaults(options).before(STAGE_DECLARATIONS, [underscored]))
}
```

```json
{
  "id": "api",
  "extractor": {
    "command": ["cargo", "run", "--quiet", "--manifest-path", "tools/api/Cargo.toml"],
    "sources": ["tools/api"]
  },
  "inputs": { "symbolGraphPath": "build/symbol-graphs" },
  "renderer": "api"
}
```

The [`swift-api` README](../swift-api/README.md) describes the core (the symbol
graphs, `api` and `retain_symbols`), the stages, and the example its extension
conformance test runs.

## Tests

`tests/output.rs` pins the extraction (or failure) the built-in writes for each
fixture and input in `tests/fixtures/goldens`, byte for byte.

`tests/fixtures/compatibility/{before,after}` is a two-module package before and
after a change that exercises the contract facts (an `open` class made `public`,
a new protocol requirement, a new enum case, a new defaulted parameter, a
deprecation, a conformance added in another module). `{before,after}.symbols`
are the graphs Swift 6.4.2's `swift package dump-symbol-graph` wrote for them,
with the absolute directory replaced by `/fixtures/compatibility/<side>`.
`tests/fixtures/constrained-extensions/package` declares members that share a
path: the same property, subscript, typealias and method in differently
constrained extensions (`Sources/Repro/Repro.swift` is the package from #290),
generic methods and subscripts with their own `where` clauses, static and
instance properties, overloads, and members of constrained extensions of
`Array`. `package.symbols` holds its graphs, made the same way.
`tests/fixtures/reexports/package` re-exports a module of its own (`Core`), two
of a path dependency's (`DepKit`, and `DateExtras`, which only extends `Date`,
in `tests/fixtures/reexports-dependency`, outside the project) and, on Linux,
`FoundationNetworking`, and extends their types. `package.symbols` holds the
graphs Swift 6.4.1's `swift package dump-symbol-graph` wrote for it and, as
`swift build -emit-symbol-graph` would add, for the dependency's `DepKit`, on
Linux (Ubuntu 24.04), with the absolute directories replaced by `/fixtures/...`
and `FoundationNetworking` cut to a few declarations. `tests/swift.rs` imports
the fixtures' graphs, check that the Engine accepts every extraction, and
compare `after` with `after.expected.json` and each package with its
`package.expected.json`. They also use a stand-in toolchain to check the
commands the extractor runs. Regenerate the golden files with
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-swift-public-api`.

The native test builds both sides and the package with the real toolchain and
compares each extraction with the imported graphs:

```sh
PROJECTIONS_NATIVE_SWIFT=1 cargo test -p projections-cli --test native_tools native_swift
```
