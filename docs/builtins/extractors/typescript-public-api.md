# TypeScript public API

This extractor captures everything consumers can import from your TypeScript
packages—every export of every package entry point, along with its members and
signature as printed by your repository's own TypeScript checker. Compared
across a pull request, it shows what changed in your public API and whether
consumers might break.

<!-- generated: facts -->

- ID: `typescript-public-api`
- Extraction schema: [`api/v0`](../../reference/schemas/api.md)
- Drawn by default with: [`api`](../renderers/api.md)
- Needs `--trust`: No (`none`)
- Default timeout: 3 minutes (`execution.timeoutMs` 180000)
- Suggested when the repository has: `tsconfig*.json`, `**/tsconfig*.json`

<!-- end generated: facts -->

## When to use it

Use this extractor for libraries and shared packages—anything published to npm
or imported across a monorepo—where signature changes matter far more than the
internal code diff that produced them. Moving definitions between files,
renaming private helpers, or refactoring a function body creates zero noise
here, while adding a required parameter, narrowing an input type, or dropping an
export stands out immediately. Pair it with the
[`api-compatibility`](#classify-changes-as-breaking) comparator file to classify
changes as breaking, additive, or compatible.

It needs no `--trust`: it loads the TypeScript compiler from your checkout and
type-checks your source files without executing your code, running builds, or
evaluating config scripts.

Because it only inspects exported symbols, applications with no public API won't
have much to show. For other languages, see
[`rust-public-api`](rust-public-api.md), [`go-public-api`](go-public-api.md), or
[`dotnet-public-api`](dotnet-public-api.md).

## How `explore` proposes it

`projections explore` proposes one definition per package that declares its API
(`exports`, `types`, or `typings`) beside a tsconfig, except a `private` package
nothing in the repository depends on, such as an app or a test suite. It checks
the package's tsconfig files and any referenced by a solution tsconfig,
preferring the one whose `include` covers the entry points and breaking ties by
fewest tests. When an entry point isn't committed or isn't in that tsconfig's
program, or the tsconfig also includes tests or scripts that may not compile on
their own, the proposal sets `inputs.entrypoints` to each subpath's source: the
file the tsconfig builds the entry point from, the one `typesVersions` maps it
to, or the same path under `src/`. If a subpath has several sources, a pattern
export matches nothing, or the package exports only data or styles (such as
`./package.json`), it reports that entry points are needed instead; it never
proposes an empty `entrypoints` map. The extractor defaults to three minutes; a
proposal whose tsconfig includes more than 600 sources sets
`execution.timeoutMs` to two minutes plus a tenth of a second per source, up to
five minutes. Proposals also note when TypeScript isn't installed or when the
repository uses TypeScript 7's native compiler without
`@typescript/typescript6`.

The compiler API is judged both in the working tree's `node_modules` and by what
the last commit installs where the extractor resolves it: the version its pnpm
or npm lockfile locks (or that it locks none), as the runner's own install
chooses that lockfile; without one of those, the range its `package.json` files
declare (with pnpm `catalog:` ranges read from `pnpm-workspace.yaml`). Each
revision a sweep or comparison reads installs its own Node packages from its
lockfile, so installing `@typescript/typescript6` in your working tree alone
doesn't meet the need: it stays listed, saying this working tree has the install
but the last commit doesn't, until `package.json` and the lockfile that add it
are committed. Revisions from before that commit still lack it; for them,
declare a prepare step that installs it in
`.github/projections/environment.json` (see
[Environments](../../runner/environments.md)), which runs in each revision's
workspace with `--trust`.

When a package's sources import another package of the repository whose types
are build output Git doesn't track (such as `dist/index.d.ts`), the proposal
needs a build. Packages under `sample`, `example` or `fixture` directories (and
their plurals) never stand for the package they demonstrate, even when they
share its name. Building it once in your working tree doesn't change that: every
other revision a sweep or comparison reads lacks the output too. Declare a
prepare step that builds it in `.github/projections/environment.json` (see
[Environments](../../runner/environments.md)), which runs in each revision's
workspace with `--trust`, or map the package to its sources with
`compilerOptions.paths`. The same goes for an entry of the tsconfig's
`compilerOptions.types` (or one under its `typeRoots`) that names such a
package, imported or not: the compiler fails the whole program when it can't
find it (TS2688), and `compilerOptions.paths` doesn't map it, so only a build
meets that need. When an extraction fails because it couldn't find a package's
build output, its error says it needs a build rather than an install. Once a
declared prepare step builds the package, the need is met for every revision and
explore no longer lists it. A step builds it when its argument list runs `tsc`
without `--noEmit`, or runs a `build` or `compile` task through npm, pnpm, Yarn,
Bun, Turborepo, Nx or Lerna, either from the package's directory or above it, or
for a selection (`--filter`, `--workspace`, `--scope`, `--projects`) that names
the package or a pattern matching it. A selection by dependency (`pkg...`) or by
change isn't resolved, and explore doesn't read a shell script (`sh -c`,
`cmd /c`), so for those the need stays listed.

Likewise, when a package's public API imports a file Git doesn't list, such as
generated code that `.gitignore` leaves out (a Prisma client from
`prisma generate`), the proposal needs it generated: no revision a sweep or
comparison reads has it, however long your working tree has. Declare a prepare
step that generates it. The need suggests one as an argument list: the package's
script named `generate`, `prisma:generate`, `codegen` or `graphql:codegen`, run
by name with the package manager the repository uses (`pnpm run generate`), else
the command of a generator the package depends on and has the files of
(`npx prisma generate` for `prisma` with a schema, `graphql-codegen` with a
`codegen` config, or `openapi-generator-cli generate` with generators in
`openapitools.json`), and for a workspace member with neither, its workspace
root's. It never reads what a script runs: Projections doesn't parse shell
command lines (decision record 0033). Without that step, the extraction's
failure says so instead of saying to install dependencies: it names the
generating step for a known generated client whose generated output isn't there
(`prisma generate` for `@prisma/client`), and a prepare step for a module the
sources import by path that's missing. A JavaScript module without type
declarations needs those instead.

Several packages that all extract are proposed together, as one definition
listing each package's entry points. A package that needs a build or
configuration first keeps its own proposal, so it can't fail the extraction of
the others. So does a package whose tsconfig reads more than 250 sources
(JavaScript too, under `allowJs` or `checkJs`), and so does each package when
their tsconfigs include more than 1,000 sources between them: read together, the
packages' programs hold all their dependencies' declarations at once, which
outgrows Node's memory and the extraction's time sooner than any one package
alone. A pattern export that reaches more than 64 modules (such as
`"./*": "./src/*"`) isn't expanded either. The proposal lists the package's
other exports and needs you to name the modules that are its API in
`inputs.entrypoints`. Modules a pattern reaches that are already another
export's source are listed once.

Node's heap may grow to three tenths of the machine's memory (on Linux, its
control group's limit), at most 8 GiB, where that is more than Node's own
default, so a large program, such as a monorepo's packages read together, has
room while a sweep's two extractions run at once. If Node still runs out of
memory checking the program, the error says so. Narrow the tsconfig to the
package, set `inputs.entrypoints`, or give Node more memory: set `NODE_OPTIONS`
to `--max-old-space-size=<MiB>` and list `NODE_OPTIONS` in
`execution.environment`, which then decides the heap.

A grouped definition (several packages in `inputs.tsconfigs`) is sized from your
working tree, but an older revision may need far more memory for the same
packages, for example when its tsconfigs' `paths` reach a large app. When the
group runs out of memory at a revision, that revision alone is read one package
at a time, with a fresh timeout of the same size, and the results merged into
one extraction, with the same IDs, since each declaration's ID carries its
package. Its `metadata.limitations` says so. Revisions where the group fits stay
one extraction. If one package runs out of memory on its own, the error names
its tsconfig, and so does one that runs out of time.

## What it reads

- **Entry points.** If `inputs.entrypoints` is set, it reads either an array of
  source files (exposed together under `.`) or a map of public subpaths to
  source files (`{".": "src/index.ts", "./testing": "src/testing.ts"}`). A
  subpath pattern maps to a source pattern (`{"./*": "src/*.ts"}`), one entry
  for every module it matches, beside any fixed subpaths such as `.`. A revision
  where a pattern matches no files lacks that input, and comparisons say it
  matches no files there. Otherwise it reads each package's `package.json`
  `exports` field (including subpaths, conditions prioritizing `types`, and
  wildcards), falling back to `types` and `typings` if `exports` is absent.
  Subpaths exporting only data or styles (like `./package.json`) are skipped. A
  wildcard leaves out tests and tooling directories under its pattern, and
  reports each declaration once, however many of the modules it matches
  re-export it. See [Excluded subpaths](#excluded-subpaths) for how `null`
  leaves subpaths out. See [Export conditions](#export-conditions) for how
  conditions become entries. A types entry that is a bundle of ambient module
  declarations, one `.d.ts` of `declare module "pkg" { … }` and
  `declare module "pkg/sub" { … }` blocks as dts-buddy writes, gives each
  subpath the block declaring its own specifier: the package's name, followed by
  the subpath. Blocks for modules the package doesn't export are ignored. A
  tsconfig's ambient `.d.ts` file that the bundle was built from, every
  declaration of which the bundle holds as it is, is left out of its program so
  they aren't declared twice. Unbuilt output targets such as `dist/index.d.mts`
  map back to source files via `outDir` (or `declarationDir`) and `rootDir`, or
  `typesVersions`. When nothing maps a target, set `entrypoints` to the source
  files.
- **The TypeScript program.** Uses `inputs.tsconfig` (or `inputs.tsconfigs` for
  a list, where each entry point is checked under the listed tsconfig nearest
  above it, its package's, even when that tsconfig's `include` leaves it out, so
  each package keeps its own options such as `skipLibCheck`). An entry point a
  tsconfig doesn't include, such as a declaration bundle, is checked with that
  tsconfig's options in a program of its own, apart from the sources it was
  built from. Without one, each entry point is checked under the nearest
  `tsconfig.json` above it, so `paths` and `baseUrl` apply, or under strict
  defaults if there is none. Without entry points either, it uses a root
  `tsconfig.json` or a strict default program over all source files. A tsconfig
  in a package selects only that package. Entry points add to the tsconfig's
  ambient `.d.ts` files instead of replacing them, and the program keeps the
  global type packages the whole tsconfig loads, such as an `@types/node` that
  only a test file references, as `tsc -p` compiles it. They add globals only,
  so they belong to no package: a root `package.json` that has a workspace
  package's name doesn't collide with it. Imports of referenced projects read
  their sources without a build; a solution tsconfig (`"files": []` with
  `references`) covers those projects. Options that make the compiler report on
  its own work, such as `traceResolution` and `extendedDiagnostics`, are
  ignored.
- **The compiler.** Uses your repository's installed `typescript` package (5.x
  or 6.x, or an npm alias to one such as
  `"typescript": "npm:@typescript/typescript6@^6"`; TypeScript 7 projects also
  install `@typescript/typescript6`), resolved upward from the tsconfig
  directory in `node_modules`, along with Node.js 20+ on `PATH`. Projections
  doesn't bundle a compiler, so run your package manager install (`npm ci`)
  first. Third-party declarations come from your checkout's installed packages,
  while workspace source files always come from the revision being extracted.
  With `--trust` and `--remote`, a past commit whose JavaScript lockfile differs
  from your checkout's installs its own packages in a workspace, with scripts
  disabled, so a package it imports that you no longer install still resolves;
  without `--remote`, or if that install fails, it borrows your checkout's and
  is labeled approximate (see
  [Node packages a commit installs itself](../../runner/environments.md#node-packages-a-commit-installs-itself)).

Each export becomes an `export` entity (or `type` for interfaces and type
aliases) with `member` children for public or protected instance and static
members, constructors, and index, call, or construct signatures. Overloads
preserve the checker's order. Private members, `#private` fields, and function
bodies are omitted; classes with private members are marked for nominal
comparison without exposing those fields.

When your tsconfig sets `stripInternal`, exports and members marked `@internal`
are left out as the compiler leaves them out of the declaration files it emits
(each by the `stripInternal` of the project emitting it), so removing one isn't
a change: an export, or the `export { … }`, `export * as`, `export *` or
`export import` statement that alone exports it, a class's or interface's
member, signature or parameter property, and everything in a class, interface or
namespace so marked. A subpath that still exports one publicly still reports it.
Classes, namespaces of types and enums are described by what their declaration
files keep. Merged declarations and overloads beside unmarked ones stay, as do
members of type literals, object literals and declaration files. Without
`stripInternal`, `@internal` declarations are part of the API.

Exported types, declaration-file types, and types declared in another package
(such as a sibling workspace package) appear by name in signatures, at any
depth: an alias for a union stays named inside another union
(`JSXElementConstructor<any> | string`). Type arguments the source leaves to
their defaults are left out too, so `children: React.ReactElement` reads
`children: ReactElement`, not React's defaults written out. Unexported types
declared in your package expand in full up to 320 characters so their changes
still show; longer ones use their name instead. Recursive types refer back to
themselves by name. A module's, class's or enum's own type is written `typeof`
it, such as `typeof globalThis`, never expanded. A type TypeScript can only name
through one of your files, such as a namespace import's `typeof import(...)`, is
written with that file's name alone (`typeof import("schemas")`), never its path
on disk or the import attributes TypeScript adds for the module format, so the
text is the same in every checkout. Members keyed by a symbol appear as that
symbol, such as `[ Symbol . iterator ]`. Members read as their declarations do:
`flag?: boolean`, `run?: () => void` and `handler?(event: string): void`, with
the `undefined` an optional member or parameter adds left out unless the
declaration writes it, and only names that aren't identifiers quoted
(`"kebab-key": number`). An exported enum reads as its declaration does,
`enum Level { Low = 0, High = 1 }` (with `const` or `declare` when the source
has them), its members in source order with the values TypeScript gives them, so
an added member shows where it was added. A type a declaration writes as an
indexed access through a named type, such as
`Options extends ClientOptions['options']`, is written that way rather than as
the type at that key, so a change elsewhere in `ClientOptions` doesn't change
every declaration that names it. A member a mapped type makes is written as the
property it maps writes it only when the mapped type keeps that property's type
(`Pick`, `Omit`, `Partial`); one the mapped type gives a type of its own, such
as `{ [K in keyof Base]: string }`, is written as that type, even when the
property's type is the same. Union members and object properties are written in
text order, including inside conditional and mapped types, so an unrelated edit
that changes the order TypeScript first meets types in doesn't reorder them.
Intersection members keep their written order, because it decides which overload
a call resolves to.

Because IDs combine the package name, public subpath, and exported name, moving
a declaration to another file produces no diff, while renaming an export shows
up as a removal and an addition. Every declaration also records contract details
(parameter and return union constituents, modifiers, and heritage clauses) for
`api-compatibility` rules. Type-checking errors in files declaring the API, or
unresolved types reaching a signature, fail extraction rather than emitting
`any`. A type is unresolved when the checker can't resolve its name or module.
Without `noImplicitAny`, a name imported from a module that resolves to
JavaScript without declarations is `any`, as TypeScript types it, not
unresolved, and so is indexing a type that has no index signature for the key
(`this.args[index]` of an unconstrained `T`). A type the compiler accepts
unresolved because its declarations tell it to ignore the error (`@ts-ignore` or
`@ts-expect-error`), as a dependency's do for an optional peer it may not have
installed, doesn't fail extraction either: signatures write it by the name the
declaration gives it, and the extraction warns and lists it in its limitations.
A type that is unresolved only because `skipLibCheck` skips its declaration file
still fails. Errors elsewhere, like a test whose dependency isn't installed,
don't affect the API's types. Extraction still succeeds, printing a warning and
listing them in its limitations.

### Export conditions

Format conditions (`import`, `require`, `module`, `module-sync`, and `default`)
and type conditions (`types` and `types@<range>`) never create entries of their
own: their sources are combined under the subpath, with `types` taking
precedence where present. Any other condition, such as `react-server`, `node`,
or `browser`, gets its own entry when it resolves to a different source file
than the default, labelled with the condition, for example
`./query (react-server)`. Nested conditions are listed in order, as in
`. (react-server, node)`. A condition that resolves to the same source as the
default (or as the condition enclosing it) adds nothing, and when every
condition of a subpath resolves to the same sources they form its one entry.
Because TypeScript takes the first matching condition whose target resolves, a
condition listed after a `types` or `default` that always resolves (a path, or
conditions with a `types` or `default` of their own) is never reached and adds
nothing, and neither do the conditions nested in it. A `types` or `default`
whose nested conditions can all fail to match falls through to the conditions
after it, which then count.

```json
{
  "exports": {
    "./query": {
      "react-server": "./dist/query/server.js",
      "default": "./dist/query/index.js"
    }
  }
}
```

This package has two entries, `./query` from `src/query/index.ts` and
`./query (react-server)` from `src/query/server.ts`, so the API that server
components import is compared too. When explore names entry points, it names
these labelled subpaths as well, and `inputs.entrypoints` accepts them as keys.

### Excluded subpaths

A package can exclude subpaths that a broader pattern would otherwise expose by
mapping them to `null`, as Node does:

```json
{
  "exports": {
    ".": "./dist/index.js",
    "./types/*": {"types": "./types/*"},
    "./types/internal/*": null
  }
}
```

Each subpath a wildcard matches belongs to the key Node would resolve it
through: a key naming that subpath exactly, or else the pattern whose text
before the `*` is longest (and then the longest pattern), whatever order the
keys are written in. So `./types/internal/state.js` is `./types/internal/*`'s,
which excludes it, while `./types/payload.js` is `./types/*`'s. A subpath a more
specific pattern or an exact key owns is read through that key, not the broader
pattern.

`inputs.entrypoints` takes `null` for a subpath with the same meaning, so a
definition that mirrors a package's patterns can mirror its exclusions too:

```json
{
  "entrypoints": {
    ".": "src/index.ts",
    "./types/*": "types/*",
    "./types/internal/*": null
  }
}
```

A `null` names no source, so it adds no entry point, and `inputs.entrypoints`
must still name at least one source path. A revision that lacks an entry point's
source reads that subpath as excluded, so a pattern beside it doesn't reach the
subpath from another file. Keys match as written, so to exclude a labelled
subpath such as `./internal/* (node)`, map that label to `null`. When explore
proposes a pattern entry point, it also maps to `null` each key of the manifest
that takes subpaths from that pattern but that the proposal doesn't name itself:
an exclusion (`./types/internal/*` beside `./types/*.js` too), or an export of
data or styles (`./types/private.js` to a JSON file).

## Options

<!-- generated: inputs -->
<!-- prettier-ignore -->
| Input | Meaning |
|---|---|
| `entrypoints` | Source paths, an export subpath-to-source map (null excludes a subpath, as in exports), or several packages' maps in an array. |
| `tsconfig` | tsconfig.json path. |
| `tsconfigs` | Several tsconfig.json paths, instead of tsconfig. |

<!-- end generated: inputs -->

## What a comparison shows

The [`api`](../renderers/api.md) renderer displays every declaration and its
signature side by side or in a unified diff:

- **Added, removed, or modified declarations**, with inline signature diffs
  showing removed text struck through and added text underlined.
- **Renames**, when declared in the definition's `correspondence` (otherwise a
  renamed export appears as a removal and an addition).

The summary bar tallies declarations and deltas (`25 declarations +7 −1 ~8`).

### Classify changes as breaking

The default comparator tells you _that_ a declaration changed. To see what that
change means for consumers, name the built-in
[`api-compatibility`](../../../packages/comparators/api-compatibility/README.md)
comparator, which ships with the CLI. `projections explore` proposes this
extractor with it, so an adopted definition already names it:

```json
{
  "id": "api",
  "title": "Public API",
  "extractor": "typescript-public-api",
  "renderer": "api",
  "comparator": "api-compatibility"
}
```

Every change is then classified as `breaking`, `additive`, `compatible`, or
`unknown`, with an explanation and the rule that fired. Since TypeScript has no
formal breaking-change specification, the rules evaluate assignability over the
resolved types:

- **Breaking** — adding a required parameter (`required-parameter-added`),
  removing a parameter (`parameter-removed`), narrowing a parameter type
  (`parameter-narrowed`), widening a return type (`return-widened`), adding a
  required member to an interface (`member-added`), making a property required,
  optional, or `readonly`, or narrowing a type alias.
- **Additive** — adding an optional parameter (`parameter-added`), making a
  required parameter optional (`parameter-optional`), widening a parameter type
  or type alias, or adding an optional member.
- **Compatible** — renaming a parameter (`parameter-renamed`, since JavaScript
  arguments are positional) or narrowing a return type (`return-narrowed`).
- **Unknown** — changes requiring structural comparison of two object types,
  generics, or conditional and mapped types.

The summary bar groups counts by severity, breaking changes first
(`6 breaking changes · 9 additive changes · 1 compatible change`), with each
count filtering the list. The diff puts breaking changes at the top with their
reasons, and **Breaking only** (`breakingOnly` in
`presentation.rendererOptions`) hides everything else. Counts are exposed in
`metadata.compatibility` for tools that report on them.

See [API compatibility](../../models/api-compatibility/typescript.md) for the
complete rule list.

## Start from this definition

<!-- generated: definition -->

```json
{
  "comparator": "api-compatibility",
  "extractor": "typescript-public-api",
  "id": "typescript-public-api",
  "presentation": {
    "versionAttributes": [
      "value"
    ]
  },
  "renderer": "api",
  "title": "TypeScript public API"
}
```

<!-- end generated: definition -->

![The api renderer comparing a TypeScript package with the api-compatibility comparator: each changed declaration marked Added, Modified or Removed and Breaking, with its reason under the signature, and the summary bar counting 6 breaking, 9 additive and 1 compatible change](../../images/comparators/api-compatibility.png)

## Limitations

- It reflects the type checker's static view through your `tsconfig`, not
  runtime-generated exports, and it does not emit declaration files.
- Compatibility rules can't structurally compare two different object types,
  generic instantiations, or conditional, mapped, and template literal types;
  those come back as `unknown`. Function overloads are matched pairwise by
  position.
- Both revisions in a comparison use the same installed TypeScript compiler
  while their lockfiles match your checkout's, so bumping TypeScript in a PR
  won't create false diffs. A commit that installs its own packages uses its own
  compiler, which can print an unchanged type differently. Comparing saved
  extractions produced by different TypeScript versions can add formatting
  noise, since compiler versions print some types differently.
- A type the compiler accepts unresolved under `@ts-ignore` or
  `@ts-expect-error` (an optional peer dependency that isn't installed) is
  written by name, so a change to what it stands for isn't seen until that
  dependency is installed. Where it is nested in another type, such as a type
  argument, it is written as `any`.
- Project references aren't built; the extractor reads their sources instead.
- Conflicting definitions for the same export across format conditions (an
  `import` and a `require` source) fail rather than arbitrarily picking one—give
  them distinct subpaths instead.
- Yarn Plug'n'Play has no `node_modules` directory; set
  `nodeLinker: node-modules` to use this extractor.

## Related

- [`api`](../renderers/api.md) — the renderer that displays the API diff.
- [`api-compatibility`](../../../packages/comparators/api-compatibility/README.md)
  — the compatibility comparator file, built on
  [the default comparator](../comparators/default.md).
- [`rust-public-api`](rust-public-api.md), [`go-public-api`](go-public-api.md),
  and [`dotnet-public-api`](dotnet-public-api.md) — the same API model for Rust,
  Go, and .NET.
- [`nestjs-di`](nestjs-di.md) — uses the same installed TypeScript compiler to
  inspect NestJS apps.

## How it works

See the
[package README](../../../packages/extractors/typescript-public-api/README.md)
for details on entry-point discovery and recorded fields, and
[TypeScript support](../../../packages/extractors/typescript-support/README.md)
for how the compiler is located.

## Extending it with your conventions

The built-in is composable: it is composed from the public library
`@githubnext/projections-sdk/extractors/typescript-public-api`. When your
packages follow a convention about what is public that TypeScript doesn't
record, such as a release tag policy (`@beta`, or `@internal` without
`stripInternal`), a barrel that is the only public way in, or generated clients
that aren't your API, write it as a pass of your own and assemble it with the
built-in's passes in a small typed program, run as a custom extractor, without
forking the built-in. The items it keeps have the built-in's IDs, so
`api-compatibility` compares them as it does the built-in's. See
[Extending](../../../packages/extractors/typescript-public-api/README.md#extending).

## Build your own

Consider writing a custom extractor when the TypeScript checker's exports aren't
the surface you need:

- **Another API contract**, such as an OpenAPI spec, a GraphQL schema, CLI
  commands and flags, or emitted events.
- **Metadata the checker doesn't track**, like TSDoc release tags (`@beta`,
  `@internal`), deprecation notices, entry-point ownership, or per-export bundle
  size.
- **Coarser granularity**, emitting one entity per package or entry point rather
  than per declaration.

Check the built-in options first: `entrypoints` limits extraction to published
subpaths (skipping test helpers) and `tsconfig` selects the program. To
customize breaking-change rules, copy `api-compatibility.comparator.yaml` into
the repository, edit it and name its path as the comparator, or write your own
comparator file; to change the presentation, keep this extractor and write a
custom renderer.

**In VS Code**, open the Projections view, select **+ New Projection…**, choose
**Write a custom extractor, renderer or comparator** › **Custom extractor** (or
**Custom extractor and renderer**), and pick a language. That creates the
definition and a starter extractor (`extract.mjs`, `extract.py`, or
`extract.go`) under `.github/projections/<id>/`, paired with the built-in graph
renderer. You can also choose **Ask an agent to write it** and describe what you
want to see.

**With the CLI**, keep the `api` renderer:

```sh
projections init <id> --language node --renderer api
```

Any extractor that emits `api/v0` declarations with `data.signature` works with
the `api` renderer; emitting the same contract facts also unlocks
`api-compatibility` (use `options.ecosystem` to pick the rule set if the
extraction doesn't set `metadata.ecosystem`). Test changes as you go with
`projections show -p <id> --trust`. An open projection tab picks up your
uncommitted edits ("Your edits") and flags stale results, and the Testing view
runs your projection's checks.
[Write your first extractor](../../guides/first-extractor.md) walks through a
complete example, and
[Extraction schema](../../guides/schemas.md#extraction-schema) documents the
output format.
