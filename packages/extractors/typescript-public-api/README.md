---
description: "TypeScript packages' public API (typescript-public-api)"
---

# TypeScript public api — `typescript-public-api`

Discovery precedence:

1. Explicit `inputs.entrypoints`.
2. Each package's `exports`, including subpaths and conditions (`types` takes
   precedence over runtime conditions), or `types`/`typings` when `exports` is
   absent.

A subpath a wildcard matches belongs to the key Node resolves it through (an
exact key, else the pattern with the longest text before its `*`, then the
longest), so `"./types/internal/*": null` beside `"./types/*"` excludes the
internal modules. `inputs.entrypoints` takes `null` for a subpath with the same
meaning.

Format conditions (`import`, `require`, `module`, `module-sync`, `default`) and
type conditions (`types`, `types@<range>`) never label an entry; their sources
are combined under the subpath. Any other condition (`react-server`, `node`,
`browser`) that resolves to a different source than the default is its own
entry, its subpath labelled with the conditions leading to it:
`./query (react-server)`, or `. (react-server, node)` when nested. A condition
resolving to the same sources as the default, or as its enclosing condition,
adds nothing; a subpath whose conditions all resolve to the same sources is one
unlabelled entry, default or not. TypeScript takes the first matching key, so a
condition after `types` or `default` is never reached and adds nothing. Labelled
subpaths are valid `inputs.entrypoints` keys.

Example:

```json
{
  "extractor": "typescript-public-api",
  "renderer": "api",
  "inputs": {
    "tsconfig": "packages/client/tsconfig.json",
    "entrypoints": {
      ".": "packages/client/src/index.ts",
      "./testing": "packages/client/src/testing.ts"
    }
  }
}
```

One definition can show several packages' APIs in one picture: list each
package's tsconfig in `inputs.tsconfigs` and, when they need explicit entry
points, give `inputs.entrypoints` as an array of subpath maps, one per package
(`[{".": "packages/a/src/index.ts"}, {".": "packages/b/src/index.ts"}]`).
`projections explore` proposes one such definition for a repository's packages.

`inputs.tsconfig` may sit anywhere in the repository, beside the definition for
example: its `include` and `files` resolve relative to its own directory, as the
compiler resolves them, so `"include": ["../../../packages/client/src"]` selects
that package's sources. With `inputs.entrypoints`, the program's roots are the
entry points and their covering tsconfig's ambient declarations (`.d.ts` files
and files with `declare global`), with that tsconfig's options, so only what
they import is parsed and checked. A tsconfig's tests and scripts, whose
dependencies may not be installed, are left out. The ambient type packages the
tsconfig's whole program loads stay, whatever loaded them (an `@types/node` only
a test file references, say), as `tsc -p` compiles the sources with them: they
add globals, never declarations of the API, and no package owns them, so a root
`package.json` with a workspace package's name doesn't collide with that
package. Without entry points, every file the tsconfig includes is checked. An
error in an entry point or a file declaring the public API, or an unresolved
type in a signature, fails extraction and suggests `inputs.entrypoints`. When
modules don't resolve, the failure says what they need: an install for a package
that isn't installed, a generating step for a generated client none of whose
generated output was loaded (`prisma generate` for `@prisma/client`), a step
that generates or builds a file the sources import by path, and declarations for
a JavaScript module that has none. The failure names each unresolved type and
the file and line that write it, since TypeScript reports no error for one in a
declaration file it skips under `skipLibCheck`. A type is unresolved when the
checker can't resolve its name or module; without `noImplicitAny`, a name
imported from a module that resolves to JavaScript without declarations is
`any`, as TypeScript types it, and so is an inferred type that indexes a type
with no index signature for the key, which TypeScript reports only under
`noImplicitAny` (TS7053). Other errors don't reach the API's types; they are
printed as a warning and listed in `metadata.limitations`. When
`inputs.tsconfig` is omitted, each entry point is checked under the nearest
`tsconfig.json` above it only, so its `paths` and `baseUrl` apply, or under the
default options if there is none. A tsconfig inside a package selects only that
package's API, even if it includes sources from another package.

Project references resolve like an editor: imports read a referenced project's
source files without built declarations, and a `composite` project does not have
to list every file its roots import. Referenced projects are dependencies, not
part of the API, unless a solution tsconfig (`"files": []` with `references`)
selects them.

Export wildcard targets match modules in the selected program and substitute the
matched text, which may span directories as in Node's subpath patterns, into the
public subpath. Tests (`*.test.*`, `*.spec.*`), files in tests or tooling
directories under the pattern (`__tests__`, `fixtures`, `scripts` and the like)
and declaration files a pattern of sources (`*.ts`) catches aren't the package's
API, so they are left out. A pattern of modules reaches a declaration file
through the module it declares, as TypeScript resolves it: `./types/*` to
`./types/*` exposes `types/payload.d.ts` as `./types/payload.js`, and `./*` to
`./lib/*.js` exposes `lib/one.d.ts` as `./one`, in place of `lib/one.js`. A
wildcard reaches a declaration through every module that re-exports it, but
reports it once: under a subpath of its own when one exports it, else under the
wildcard subpath of the module declaring it, else under the first that
re-exports it. `inputs.entrypoints` takes a pattern too
(`{"./*": "packages/client/src/*.ts"}`), expanded the same way, so a package
exposing every module is one entry rather than one per file, beside any fixed
subpaths. A revision where such a pattern matches no files records it as a
missing input. A types entry that isn't a module but a bundle of ambient module
declarations (`declare module "pkg" { … }`, `declare module "pkg/sub" { … }`, as
dts-buddy writes) gives each subpath the block declaring its specifier, the
package name followed by the subpath. JavaScript targets can resolve same-stem
TS/declaration files. Subpaths exporting only data or styles (`./package.json`,
`./styles.css`) are skipped. Build-output targets like `dist/index.d.mts`
(present only if committed) map back to sources via a tsconfig's `outDir` or
`declarationDir` and `rootDir` (or the common source directory), or via
`package.json` `typesVersions`. Sources are never guessed from directory names;
if nothing maps a target, the error says so and suggests source entrypoints.
Format conditions' surfaces are combined, and conflicting definitions of the
same public export fail instead of arbitrarily choosing one condition.
Unsupported/unresolvable export targets need explicit entrypoints.

Export IDs comprise package name, public subpath and exported name, not
declaration filenames. Reexports and import aliases resolve through the checker.
Callable values expose source-authored compound properties as static members
(`Widget:static:Actions`), including components exported as
`const Widget: typeof Impl & {Actions: typeof Action}` or inferred from
`Object.assign(Impl, {Actions: Action})`. An annotation controls which
properties consumers see; implementation-only properties are not exported. Only
properties written in the project's source as type-literal members,
object-literal properties or static assignments are added, not properties
inherited from callable interfaces or installed libraries' declarations.
Source-authored construct and index signatures on callable values are recorded
even without named properties. Type-only re-exports omit these runtime members.

Callable overloads, generic constraints/defaults, type predicates, type aliases,
mapped types, interfaces, classes, public/protected instance members, static
members, constructors, index signatures and interface call/construct signatures
are recorded. So are the statics of a `const`, `function` or `namespace` merged
into an interface or a type alias (`Shape:static:make` for
`const Shape = { make() {} }`, its call, constructor or, with no members of its
own, its `value`), as a class's are; re-exported with `export type { ... }` or
`export type *`, the merged value isn't exported, and they're left out.
Unrelated object members, union constituents and exports are sorted, never left
in the checker's order, which follows type IDs that unrelated code shifts;
overloads retain checker order for functions, methods, constructors and
structural call/construct signatures. Intersection operands also retain checker
order because they can compose overloads. Signatures write a type by name when
it is exported, comes from a declaration file, or is a type alias, interface,
class or enum declared in another package; an alias names a union or
intersection too, at any depth, so a union an alias names stays named inside
another union (`JSXElementConstructor<any> | string`) rather than spread into
its constituents. A reference's trailing type arguments equal to their
parameters' defaults are left out, as the source leaves them out
(`children: ReactElement`, not
`ReactElement<unknown, string | JSXElementConstructor<any>>`). An argument other
than its default stays; one written equal to its default is left out too, since
TypeScript gives `Pair<string, string>` and `Pair<string>` the same type. A
default naming an earlier parameter (`B = A`) is that parameter's argument, and
one computed from the parameters (`C = Array<A>`) is kept, as its arguments
can't be told from it. An unexported type alias, interface, class or enum
declared in the same package is expanded up to 320 characters so changes to a
function's internal return interface remain observable; longer expansions are
written by name. Anonymous object types are expanded. A value's own type is
written `typeof` it for a module, class or enum (`typeof globalThis`, a class's
constructor) and expanded for a function or member, never written as the value's
name. Members keyed by a unique symbol use the symbol (`[ Symbol . iterator ]`)
rather than the compiler's internal symbol ID, which changes after unrelated
edits. Members are written as their declarations write them: `boolean` rather
than `false | true`, a type that is only one call or construct signature as a
function type (`() => void`), an optional method as a method
(`handler?(event: string): void`), an optional member's or parameter's type
without the `undefined` its optionality adds unless its annotation writes one,
and keys quoted only when they aren't identifiers. An exported enum is written
as it is declared, `enum Level { Low = 0, High = 1 }`, with `const` or `declare`
when the source has them and its members in source order with their constant
values, as a declaration file writes them (a member whose value isn't constant
has none), and without the index signature of a numeric enum's reverse map,
which `enum` implies. An enum merged with a namespace is written as its value's
type, which holds the namespace's members too. A parameter's, property's, return
or type parameter's type written as a non-generic indexed access through a named
type (`ClientOptions['options']`) is written as that access, in its signature
and contract facts, rather than resolved. Private fields, private methods,
`#private` members and all implementation bodies are excluded as entities. Class
export entities retain `data.contract.native.nominalBrand` and
`staticNominalBrand` markers for private instance/static members, including
`#private`, and list those members' names as a declaration file does
(`native.privateMembers` and `staticPrivateMembers`, sorted): each `private`
member's key as the declaration file writes it (a number's name as the number, a
symbol key in brackets, any other name that isn't an identifier quoted), its own
or inherited, and `#private` for any number of `#private` members the class
declares itself, which declaration emit writes as one line (an inherited one is
its base's); two symbol keys that print alike are each listed. A consumer's
subclass that declares a member of one of those names doesn't compile, and code
can read a `private` member with bracket access, so the names are part of the
API; private members' types, values and bodies, and `#private` names, never are.
Protected members remain because they affect subclass consumers. Source evidence
can change without semantic equality changing.

When the tsconfig a program is read with sets `stripInternal`, what the compiler
leaves out of the declaration files it emits is left out of the API too, since
the package never publishes it: an export (a destructured one too, or one
exported only by an `@internal` `export { … }`, `export * as`, `export *` or
`export import` statement), or a class's or interface's member (a constructor's
parameter property, a constructor, and a call, construct or index signature
included), marked `@internal` in a source file where declaration emit looks for
the marker (the comment just before it, `/** @internal */` or `// @internal`),
or declared in a class, interface or namespace that is. A class is nominal only
by the private members its declaration file keeps (a `#private` field always
is), and lists only those, and a namespace of types is the exports it keeps, and
an enum the members it keeps. A declaration merged with others that aren't
marked stays, as does a method with an overload that isn't marked; an
`@internal` overload, or a call, construct or index signature, beside others
that aren't is kept. A type literal's or object literal's members, and
declaration files, aren't stripped by the compiler, so they aren't here either.
Each declaration follows the `stripInternal` of the project that emits it: a
referenced project's own setting for its files, the program's for the rest. An
export an `@internal` re-export leaves out is reported under another entry that
still exports it publicly, such as a wildcard subpath. Without `stripInternal`,
`@internal` declarations are the API, as the compiler emits them. Not yet
stripped: a call, construct or index signature, or a constructor, a subtype
inherits from an `@internal` one; an `@internal` member of a namespace's value
or of an interface a namespace of types holds; a getter's `@internal` setter
(the property reads as `readonly`); an `@internal` value merged into a public
type; and an `@internal` `export * from …` in a barrel an entry point's own
`export *` reaches.

Limitations: this is a static checker surface, not a declaration emitter or
complete ABI compatibility checker. Overload order is conservatively preserved
even for disjoint signatures: utility-type inference can observe the last
overload. Advanced conditional/mapped/template types fall back to the compiler's
type printer, with their union constituents and object properties sorted the
same way. Recursive structures use named backreferences: a type recurring in its
own expansion, including generic instantiations (`Observable<Observable<T>>`),
is written by name; expansion stops 24 types deep. Separate programs with
different compiler options do not reconcile divergent interpretations of the
same source. Project-reference builds are not run.

A grouped definition (`inputs.tsconfigs` with several packages, as
`projections explore` proposes) that runs out of Node's heap at a revision asks
the runner to run it again reading apart, with a fresh timeout of the same size
([reading apart](../../../docs/contracts/extractors.md#reading-apart)), and is
then read one tsconfig at a time (the Node helper's `--only <tsconfig>`), each
announced on stderr so a timeout names the one it was reading, from the group's
own request. Every selected tsconfig is still parsed, so the compiler, the
owners of entry points (the nearest selected tsconfig above their sources, else
the first), adoption and the API packages chosen are the group's; only the
programs that tsconfig is the origin of are built, for the items of
`inputs.entrypoints` it owns. The extractions are merged, every entity and
relationship once, with a limitation saying so. A tsconfig that holds none of
the group's API adds nothing; a package that runs out of heap alone fails with
an error naming its tsconfig; an item naming several tsconfigs' sources can't be
read apart; and packages read alone that report one ID differently fail, as
their exports would conflict read together.

Each declaration also carries `data.contract`, its
[language-neutral contract facts](../../../docs/reference/schemas/api.md#contract):
its kind of declaration (with TypeScript's word for it as `term`, such as
`namespace`), its call signatures' parameters and return types, member modifiers
and visibility, and heritage clauses as `supertypes`, with every type as the
checker's text and its union constituents (each literal with the primitive it
widens to). Only `contract.native.nominalBrand` and `staticNominalBrand`, and
`privateMembers` and `staticPrivateMembers`, are TypeScript's own: a class with
private (static) members, which TypeScript compares nominally, and their names
as its declaration file lists them. The extraction declares
`metadata.ecosystem: "typescript"`. The built-in
[`api-compatibility` comparator](../../comparators/api-compatibility), which
explore proposes it with, classifies changes from them; see
[API compatibility](../../../docs/models/api-compatibility/typescript.md).

The shared TypeScript input contract and runtime requirements (Node.js and the
repository's own `typescript`) are described in
[TypeScript support](../typescript-support/README.md).

## Extending

typescript-public-api is built from its public, typed library,
`@githubnext/projections-sdk/extractors/typescript-public-api`, which composes
named stages with the SDK's
[stage primitives](../../sdk/README.md#composing-extractor-libraries). The
built-in is `defaults(options)` run over `analyze()`: its entry,
[`src/typescript.ts`](src/typescript.ts), which the TypeScript helper runs,
imports only that library. A team composes its own conventions about its API on
top in a custom extractor, without forking or patching the built-in.

- **Options.** `options(definition)` reads the definition's inputs once into
  `Options` (`tsconfig`, `tsconfigs`, `entrypoints`, as written); `run` and
  `extract` give them to `compose`. `analyze(context, options)` reads the
  project through a request with them in place of the definition's
  (`withOptions`), so the project's reader checks them as it checks the inputs.
- **Facts.** `analyze(context)` loads the project's programs with its own
  compiler, as described above (`analysis.project`, with its packages, programs
  and errors). The stages share an `Api` (`context.analysis`): the entry points
  (`api.entries`), each name they export (`api.exports`, with its entry, ID,
  resolved symbol and declaration), and the entities drawn from them
  (`api.declarations()`, `api.members()`).
- **Stages.** `defaults(options)` is `typescript-public-api/entries`
  (`TYPESCRIPT_PUBLIC_API.ENTRIES`, the entry points), then
  `typescript-public-api/exports` (`TYPESCRIPT_PUBLIC_API.EXPORTS`, what they
  export, without reading a declaration yet), then
  `typescript-public-api/declarations` (`TYPESCRIPT_PUBLIC_API.DECLARATIONS`,
  each export's signature and contract facts), then
  `typescript-public-api/members` (`TYPESCRIPT_PUBLIC_API.MEMBERS`, each class's
  and interface's public members, and the statics of a value merged into an
  interface, a type alias or a function, unless it is exported only as a type),
  then `typescript-public-api/strip-internal`
  (`TYPESCRIPT_PUBLIC_API.STRIP_INTERNAL`, under `stripInternal`, leaves out the
  `@internal` exports and members the compiler doesn't emit), each made by its
  factory: `entries()`, `exportsStage()`, `declarations()`, `members()` and
  `stripInternal()`. Put a stage of your own before or after one of them, or
  replace or remove one, with `before`, `after`, `replace` and `without`. A
  stage that sets `context.metadata.limitations` adds to the built-in's.
- **The printed declaration.** `printed(options)`, after `strip-internal`
  (`defaults(options).after(TYPESCRIPT_PUBLIC_API.STRIP_INTERNAL, printed())`),
  records each entity's declaration as TypeScript's declaration emit prints it,
  as `contract.printed`: the re-export hops from its entry point (a hop to one
  of the package's own modules written `"<module>"`), then every declaration
  merged into it, without comments or the members drawn as entities of their
  own: a class's or an interface's, and the statics of a `const`, `function` or
  `namespace` merged into it, each printed from that value's emitted declaration
  (`make(): Shape;`, `const v = 1;`), as a class's statics are from the class.
  Compound statics use the same path for literal members inside emitted
  intersection types, including parenthesized annotations; their container
  leaves those members out too, without adding empty-object constraints when the
  last static is removed. Whole companion values, including branded
  intersections, keep their own printed text. Exported only as a type, it also
  leaves out what that doesn't export: a class's constructors and statics, and
  the `const`s, `function`s and namespace values merged into a class, an
  interface or a type alias, so only a merged namespace's types are left, and
  the values those types reach (`typeof k`, a computed member name `[key]`,
  through an alias such as `import A = Inner` or an import of the module itself
  such as `typeof import("./impl.js")`), whose declarations stay as emit prints
  them (`const k = 1;`) so a change to their type shows. A change no other fact
  shows, such as a re-export made `export type` or a merged namespace's value
  side, changes it, and `api-compatibility` reports it as `unknown`
  ([decision 0043](../../../.decisions/0043-public-api-fidelity.md)). Its
  options `unions` and `members` (both on) order union members and members by
  name, so a reordering doesn't change the text. `defaults(options)` doesn't
  include it yet: a release that reads the fact comes first.
- **Changing the API.** A stage after `exports` can filter `api.exports`: an
  export left out there is never read, so an unresolved type or an error in its
  file no longer fails the extraction (an error outside the API's declarations
  is a warning, as for the built-in). After `declarations` or `members`, a stage
  annotates an entity's `data` or leaves one out with `api.remove(id)` (an
  export with its members).
- **Utilities.** `tagsOf(symbol)` and `hasTag(symbol, 'internal')` read JSDoc
  tags; `strippedInternal(api, checker, symbol)`, `strippedExport(api, item)`
  and `strippedMember(api, member)` tell whether the compiler's `stripInternal`
  leaves every declaration of a symbol, an export by the statements exporting
  it, or a drawn member, out of the declaration files it emits
  (`stripsInternal(api, checker)`, whether its program sets the option, and
  `internalDeclaration(ts, declaration)`, whether it leaves one declaration
  out), and `withoutInternal(api, declaration)` describes a drawn export as its
  declaration file does; `generatedSource(file)` tells whether a file says it is
  generated (`@generated`, `DO NOT EDIT`, `auto-generated`); `reexported(item)`
  tells whether an entry point re-exports an export from another module, and
  `declaredIn(api, node)` gives the file declaring it. `declare`, `drawMembers`
  and `exportsOf` are the built-in's own steps.
- **Identity.** The built-in's entities are in the `ts-api` namespace: an
  export's ID is `exportId(package, subpath, name)`, a member's is below it, and
  each `contains` relationship goes from an export to a member. Draw your own
  items in a namespace of your own with `context.graph.draw`; the library
  rejects the built-in's.

Here a team's conventions hide what isn't its API and mark what is unstable:
generated clients, `@internal` exports and members, and a subpath's repeat of
what the package's barrel exports; a `@beta` export says so in its data.

```ts
import {type ApiStage, defaults, type Export, generatedSource, hasTag, run, TYPESCRIPT_PUBLIC_API} from '@githubnext/projections-sdk/extractors/typescript-public-api'

const published: ApiStage = {
  name: 'shop/published',
  run(context) {
    const key = (item: Export) => `${item.entry.pkg.name}\0${item.declaration?.getSourceFile().fileName}\0${item.declaration?.pos}`
    const barrel = new Set(context.analysis.exports.filter(item => item.entry.subpath === '.').map(key))
    context.analysis.exports = context.analysis.exports.filter(
      item =>
        !hasTag(item.symbol, 'internal') &&
        !(item.declaration && generatedSource(item.declaration.getSourceFile())) &&
        (item.entry.subpath === '.' || !barrel.has(key(item))),
    )
  },
}

const releases: ApiStage = {
  name: 'shop/releases',
  run(context) {
    for (const member of context.analysis.members()) if (hasTag(member.symbol, 'internal')) context.analysis.remove(member.entity.id)
    for (const {exported, entity} of context.analysis.declarations()) {
      if (hasTag(exported.symbol, 'beta')) entity.data = {...entity.data, release: 'beta'}
    }
  },
}

await run(options => defaults(options).after(TYPESCRIPT_PUBLIC_API.EXPORTS, published).after(TYPESCRIPT_PUBLIC_API.MEMBERS, releases))
```

Declare the script and its sources as a custom extractor run with `node`, with
the SDK installed: like the built-in, it reads the project with the repository's
own `typescript` and takes the same inputs. `run` returns an empty, absent
extraction when none of the declared tsconfigs and entry points is in the
examined revision. Unlike the built-in, it neither leaves out the ones a
revision lacks of several nor reads a group that runs out of memory one package
at a time.

Every item the extension keeps is the built-in's, under the same ID, so
`api-compatibility` and the `api` renderer read it as they read the built-in's.
[`conventions.ts`](../../sdk/test/typescript-public-api/conventions.ts) is the
same set of conventions as separate stages, and
[`typescript-public-api.test.ts`](../../sdk/test/typescript-public-api.test.ts)
checks that they hide only what they mean to, on a sample package.

[`typescript-public-api-oracle.test.ts`](../../sdk/test/typescript-public-api-oracle.test.ts)
checks the built-in against the compiler: for each mutation in its
[catalogue](../../sdk/test/typescript-public-api/catalogue.ts), a consumer
generated from the compiler's view of the package is type-checked against both
revisions, one program per entry point, and wherever it breaks,
`api-compatibility` must show the change as `breaking` or `unknown`. A
compatible control must never be `breaking`. Add a mutation there when a
breaking change goes unreported.
