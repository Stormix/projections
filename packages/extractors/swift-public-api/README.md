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
custom extractor: a small Rust program that runs the library's `main` with the
default composition and your stage. It draws every other declaration the
built-in draws, under the same IDs:

```rust
use projections_extractor_swift_api::{STAGE_DECLARATIONS, Stage, declared_name, defaults, retain_symbols};

fn main() -> std::process::ExitCode {
    let underscored = Stage::new("underscored", |database| {
        retain_symbols(&mut database.graphs, |symbol| !declared_name(symbol).starts_with('_'));
        Ok(())
    });
    projections_extractor_swift_api::main(|options| defaults(options).before(STAGE_DECLARATIONS, [underscored]))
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
`Array`. `package.symbols` holds its graphs, made the same way. `tests/swift.rs`
imports both fixtures' graphs, check that the Engine accepts every extraction,
and compare `after` with `after.expected.json` and the package with
`package.expected.json`. They also use a stand-in toolchain to check the
commands the extractor runs. Regenerate the golden files with
`PROJECTIONS_UPDATE_GOLDEN=1 cargo test -p projections-extractor-swift-public-api`.

The native test builds both sides and the package with the real toolchain and
compares each extraction with the imported graphs:

```sh
PROJECTIONS_NATIVE_SWIFT=1 cargo test -p projections-cli --test native_tools native_swift
```
