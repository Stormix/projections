# Proposal: React Native's native modules and components, linked through codegen

Status: **the reading approach is decided
([0096](../../../.decisions/0096-foreign-source-read-with-pinned-parsers.md));
building the extractor is deferred until someone offers to
([#871](https://github.com/githubnext/projections/issues/871)).** Nothing here
is implemented. The design is settled first, so that a contributor who offers to
build `react-native-modules` gets an answer to every detail. It recommends how
one extractor, in TypeScript, reads the native side of a React Native project;
[decision 0096](../../../.decisions/0096-foreign-source-read-with-pinned-parsers.md)
records the general rule that answer implies. The
[open questions](#open-questions) remain open.

## The recommendation

- **The spec side is read by codegen itself.** The extractor loads the project's
  installed `@react-native/codegen` and calls its own parser and its own
  spec-file filter, as `typescript-public-api` loads the project's own
  `typescript`. Whatever codegen accepts, the extractor reads, and whatever it
  rejects fails with codegen's message.
- **The native side is parsed with tree-sitter grammars compiled to
  WebAssembly**, which the extractor's package depends on and pins exactly, not
  the TypeScript SDK's core and not a service in the CLI. Codegen's fixed names
  (`NativeCalculatorSpec`, `ProgressRingManagerInterface`) choose which files to
  parse and which classes matter, a small pass gives each Objective-C file a New
  Architecture view and a legacy view, and a table of React Native's own macros
  and base classes reads what grammars can't. Names, aliases and inheritance are
  resolved in the extractor's TypeScript.
- **When it can't tell, it says `unknown`, never `missing`.** A conformance that
  runs through a class outside the repository that it doesn't know, a macro it
  doesn't know, or code the parser couldn't recover is reported as unknown with
  the reason.

A parsing service in core (the owner's idea) is the strongest alternative, and
[why not now](#why-not-a-parsing-service-in-core) says what it would cost and
what would make it worth revisiting.

## Settled decisions this touches

- [0018](../../../.decisions/0018-integrations-as-extractors.md): an integration
  with a code ecosystem is an extractor in that ecosystem's language, installed
  by its package manager; core has one seam, the extractor protocol, and no
  facts layer. React Native's ecosystem is npm: specs are TypeScript or Flow,
  `codegenConfig` is in `package.json` and codegen is a JavaScript package. So
  the extractor is TypeScript, on the TypeScript SDK, even though most of what
  it reads is Objective-C, Swift, Kotlin, Java and C++. How it reads that source
  is its own concern ("how an extractor reads its source, and any helper it
  runs, are its own"). The recommendation adds no seam to core.
- [0092](../../../.decisions/0092-built-ins-may-require-ecosystem-runtimes.md)
  (superseding
  [0067](../../../.decisions/0067-built-ins-move-to-their-ecosystem-runtime.md)):
  a built-in for a code ecosystem is written in that ecosystem's language and
  may require its runtime. It requires Node.js, which every React Native project
  has, and never installs it.
- [The extractor SDKs plan](extractor-sdks.md)
  ([#1876](https://github.com/githubnext/projections/pull/1876) revises it): the
  package is `@githubnext/projections-react-native`, bundled with the CLI until
  npm publishes it. Its rule that each SDK's core depends on its language's
  standard library alone is why the parsers are the extractor's dependency, not
  the SDK's. Its exception for "one format in several languages" doesn't apply:
  Swift and Kotlin aren't language-neutral formats, and this is one extractor in
  one language. The exception's mechanism, one conformance corpus that every
  implementation passes, is what would let another SDK reuse the native-syntax
  queries later ([why not now](#why-not-a-parsing-service-in-core)).
- [0016](../../../.decisions/0016-like-a-test-runner.md): running repository
  code requires `--trust`. Loading the project's installed codegen parser is the
  same footing as `typescript-public-api` loading the project's `typescript`,
  which needs no trust: it parses spec files, and runs none of the project's
  code or configuration. Running the project's codegen executor, a script that
  can load the project's configuration (`react-native.config.js`), is repository
  tooling, so the optional mode that does it ([inputs](#inputs)) requires
  `--trust`.
- [0040](../../../.decisions/0040-no-surprise-network-use.md): no surprise
  network use. Nothing here touches the network: the grammars are files inside
  the package, loaded from disk, and codegen reads only what is installed.
- [0009](../../../.decisions/0009-public-sdks-for-first-party.md) and
  [0035](../../../.decisions/0035-sdk-functions-for-built-ins.md): first-party
  extractors use the public SDKs, never the runner. A parsing service the CLI
  provides would be the first runner capability an out-of-process extractor
  depends on; the recommendation needs none.
- [0045](../../../.decisions/0045-extractions-combine-within-one-extractor.md)
  and [0037](../../../.decisions/0037-compose-parts-of-any-extractors.md):
  extractions combine only within one extractor, and stages compose only within
  one language. That rules out composing `swift-public-api` or a Java extractor
  into a TypeScript one
  ([option 3](#option-3-composing-per-language-extractors)).
- [0021](../../../.decisions/0021-built-ins-from-public-parts.md): the built-in
  is a pipeline of public, named stages, and the native-syntax reader is one of
  its public parts, so a team (or an Expo Modules extractor) can reuse it.
- [0043](../../../.decisions/0043-public-api-fidelity.md): a change is never
  silently invisible. That is why presence has an `unknown` state, and why IDs
  that would collide fail the extraction.
- [0052](../../../.decisions/0052-yaml-with-granit-parser.md): a parser is
  pinned exactly, and upgrading it is a pull request of its own that diffs a
  corpus. The grammars follow the same rule.
- [0062](../../../.decisions/0062-prisma-8-contract-in-prisma-schema.md):
  reading what a tool already generated is preferred when it's committed.
  Codegen output usually isn't, which is why
  [option 4](#option-4-codegens-outputs-or-running-codegen-behind---trust) isn't
  the default.
- [0015](../../../.decisions/0015-synthetic-fixtures.md): fixtures are
  synthetic. The react-native-netinfo commit in #871 is the bar the design must
  clear, and a synthetic fixture reproduces its shape; none of its code is
  copied.
- [0001](../../../.decisions/0001-extraction-on-owners-compute.md),
  [0002](../../../.decisions/0002-runs-last-in-ci.md) and
  [0003](../../../.decisions/0003-ci-job-projects-own-commit.md): it runs last,
  in the job that installed the project's packages, and projects that job's
  commit.

## What the extractor has to answer

[#871](https://github.com/githubnext/projections/issues/871) sets out the model.
React Native code is polyglot, and the thing that binds the JavaScript contract
to native code is **codegen**: a spec file (`Native*.ts` for a TurboModule,
`*NativeComponent.ts` for a Fabric component) plus `codegenConfig` in
`package.json` generate a protocol, abstract class or base class per platform,
and native code binds by conforming to it. Legacy bridge modules have no spec;
their binders are the bridge macros and base classes (`RCT_EXPORT_MODULE`,
`ReactContextBaseJavaModule` with `@ReactMethod`, `RCTViewManager`,
`@ReactProp`). The questions a reviewer can't answer today without reading three
languages: the spec gained a method, does each platform implement it; a module
was removed on one platform only; a legacy module was migrated to a TurboModule,
did every platform follow; a component gained a prop, does each platform's view
read it.

Answering them takes two different kinds of reading:

1. **The spec side.** What each spec declares: the module or component name it
   registers, its methods and their signatures, constants, events, props and
   commands. This is TypeScript or Flow, the extractor's own language, read
   exactly as codegen reads it ([the spec side](#the-spec-side)).
2. **The native side.** For each spec, the native classes that conform to what
   codegen generates from it, and which of the spec's members each implements;
   for each legacy module, its native declarations. This is source in five
   languages the extractor isn't written in, and it is the central question of
   this proposal.

On the native side, the facts needed from each language are few, and the same in
every option:

- **Type declarations and what they derive from or conform to**: classes,
  interfaces, Kotlin objects, Swift extensions, Objective-C interfaces,
  implementations, categories and class extensions, with their package or module
  and file.
- **The members each type declares**: method names (an Objective-C selector's
  first part), with the annotations that matter (`@ReactMethod`,
  `@ReactProp(name = …)`, `@objc`, `override`).
- **React Native's macros and their arguments**: `RCT_EXPORT_MODULE`,
  `RCT_EXPORT_METHOD`, `RCT_REMAP_METHOD`,
  `RCT_EXPORT_BLOCKING_SYNCHRONOUS_METHOD`, `RCT_EXTERN_MODULE`,
  `RCT_EXTERN_REMAP_MODULE`, `RCT_EXTERN_METHOD`, `RCT_EXPORT_VIEW_PROPERTY`,
  `RCT_CUSTOM_VIEW_PROPERTY`.
- **String constants a module name is read from**: `const val NAME = "…"`,
  `static final String NAME = "…"`, `@ReactModule(name = …)`, `@objc(Name)`.
- **Aliases**: Swift and Kotlin `typealias`, Kotlin import aliases
  (`import … as Spec`).
- **Which `RCT_NEW_ARCH_ENABLED` view each declaration holds in**, where an
  Objective-C or C++ file decides it with the preprocessor.

Resolving them (following inheritance through intermediate classes, through
aliases, across files) is the extractor's own TypeScript in every option. The
options differ in how the facts are found.

## The fixture that sets the bar

Zach's fixture in #871 is
[react-native-netinfo at `29c14a2`](https://github.com/react-native-netinfo/react-native-netinfo/tree/29c14a22c782a0f3620460fd08aab784caf75b67),
and its expected result is one `RNCNetInfo` row with both architectures'
implementations recorded, so that switching architecture never reads as a new
JavaScript module. What makes it hard, described rather than copied:

- **The names come from two places.** The spec file is
  `src/internal/NativeRNCNetInfo.ts` and registers `'RNCNetInfo'` with
  `TurboModuleRegistry.getEnforcing`. Codegen names the generated types after
  the file, not the registered name: the Objective-C protocol
  `NativeRNCNetInfoSpec`, the JSI class `NativeRNCNetInfoSpecJSI`, the Java
  abstract class `NativeRNCNetInfoSpec` in
  `codegenConfig.android.javaPackageName`, and the header after
  `codegenConfig.name` (`RNCNetInfoSpec.h`). `jsSrcsDir` points at
  `src/internal`.
- **Android ships two classes with one fully qualified name.**
  `src/newarch/…/NetInfoModule.java` extends the generated
  `NativeRNCNetInfoSpec`; `src/oldarch/…/NetInfoModule.java` extends
  `ReactContextBaseJavaModule`. Gradle's `sourceSets` picks one directory or the
  other from the `newArchEnabled` property, which no static reader evaluates,
  and those directory names are the library's convention, not React Native's. So
  the extractor tells the two apart by what each class binds through
  ([how a binding is classified](#how-a-binding-is-classified)), never by its
  directory.
- **The legacy module's name is a constant in another class.** Both classes'
  `getName()` return `NetInfoModuleImpl.NAME`, declared in a third file.
- **iOS splits one class header across a preprocessor branch.** The `.mm` file
  opens the class extension twice, once in `#ifdef RCT_NEW_ARCH_ENABLED`
  (conforming to `NativeRNCNetInfoSpec`) and once in `#else`, before a single
  shared body and `@end`. Without a preprocessing pass, any grammar sees two
  headers and one `@end`.
- **Both architectures share the methods.** The methods are written once, with
  `RCT_EXPORT_METHOD`, whose argument is an Objective-C selector rather than an
  expression, and serve the bridge and the protocol alike. `getTurboModule:`,
  inside `#ifdef RCT_NEW_ARCH_ENABLED`, returns a `NativeRNCNetInfoSpecJSI`
  through C++ templates.
- **Two of the spec's methods are inherited from React Native.** The class
  derives from `RCTEventEmitter`, which implements the spec's `addListener` and
  `removeListeners`; the repository doesn't. A reader that only looks in the
  repository reports them missing on iOS.
- **The module name on iOS is implicit.** `RCT_EXPORT_MODULE()` has no argument,
  so the name is the class's, with React Native's rule for prefixes applied.

Every option below is judged first against this fixture.

## The spec side

The extractor reads specs with the project's own codegen, from its install
(`@react-native/codegen`, which `react-native` depends on):

- **Which files are specs** is codegen's own `filterJSFile`
  (`lib/cli/combine/combine-utils.js`): `Native*` and `*NativeComponent`,
  without `.d.ts`, tests or `NativeUIManager`, and with codegen's rule for
  platform-specific files (`NativeFoo.ios.ts` is a spec for iOS only), under
  `jsSrcsDir` when `codegenConfig` sets one.
- **What a spec declares** is codegen's own parser: `TypeScriptParser` or
  `FlowParser` (`lib/parsers/<language>/parser`, which ships TypeScript
  declarations), whose `parseFile` returns codegen's schema: modules with their
  methods, constants and event emitters, components with their props, events and
  commands. A spec codegen rejects fails the extraction with codegen's message
  as the diagnostic and a summary in the SDK's words
  ([0034](../../../.decisions/0034-failure-summaries-are-the-sdks-words.md)).
- **Where a member is**, for evidence only, comes from the same parser's
  `getAst`.
- **Its signature** is printed from the schema in one canonical, TypeScript-like
  form, so reformatting a spec never reads as a change and Flow and TypeScript
  specs print alike.

This needs the project's packages installed, which
[0002](../../../.decisions/0002-runs-last-in-ci.md) already assumes. A missing
`@react-native/codegen` fails, saying to run the projection after the install
step; there's no fallback reader. Codegen's internal paths aren't a public API,
so the library keeps a small table of where each supported codegen version keeps
its parser and filter, and the [codegen oracle](#tests) holds it to every
supported version. A project with only legacy modules has no specs, and the
extractor never loads codegen.

**Which codegen.** `@react-native/codegen` is a dependency of `react-native`,
not usually of the project, and strict package managers (pnpm, Yarn's
Plug'n'Play) don't let a project resolve a dependency it didn't declare. So the
extractor resolves the way React Native's own build does:

1. `react-native`, from the project's directory (`packagePath`), as Node
   resolves it there; a library that declares it only as a peer dependency finds
   it through its development dependencies or its workspace.
2. `@react-native/codegen`, from that `react-native` package's own directory,
   which every layout lets it resolve (pnpm links it beside `react-native` in
   the store).
3. Failing that, `@react-native/codegen` from the project's directory, for a
   project that declares it itself.

Each definition resolves from its own `packagePath`, so a monorepo with two apps
on two React Native versions reads each app's specs with that app's codegen, and
an extraction records the codegen version it loaded. Yarn's Plug'n'Play has no
`node_modules` to resolve from: as for `typescript-public-api`, the failure says
to set `nodeLinker: node-modules`. Supporting Plug'n'Play by loading its
`.pnp.cjs` would run a file of the repository's, so it would need `--trust`;
it's left for later.

## The names codegen generates

The native side binds to names codegen derives from each spec: per module, the
Objective-C protocol `Native<X>Spec`, its JSI class `Native<X>SpecJSI`, the Java
or Kotlin base class `Native<X>Spec` in `javaPackageName` (by default
`com.facebook.fbreact.specs`), and the C++ base `Native<X>CxxSpec`, where
`Native<X>` is the spec file's name; per component, `<Name>Props`,
`<Name>ComponentDescriptor`, `<Name>Cls`, `<Name>ManagerInterface` and
`<Name>ManagerDelegate`, where `<Name>` is the registered component name, plus
`codegenConfig.ios.modulesProvider` and `componentProvider` (0.77 and later) and
the class names the issue lists under `ios.modules` and `ios.components`.

The library derives these from a **naming table**, one public stage, rather than
running codegen's generators: they are pure functions of the schema, and the
generators' modules are internal and write files. The table is held to codegen
by an oracle in our own CI that generates every fixture with each supported
codegen version and compares the names ([tests](#tests)); the shapes do drift
(codegen 0.72 generated a `Native<X>CxxSpecJSI` class beside the C++ base, and
0.89 generates only the class template), and the oracle is what notices.

## Reading the native side: the options

### What any option has to survive

Beyond netinfo's cases, real code does all of these, and each option is judged
against them:

- **Preprocessor branches** on `RCT_NEW_ARCH_ENABLED`, around imports,
  conformances, whole methods, or (as in netinfo) half a declaration.
- **Macros as declarations**: `RCT_EXPORT_METHOD(add:(double)a b:(double)b)`
  declares a method whose argument isn't a C expression; a project may wrap
  React Native's macros in its own
  (`#define MY_EXPORT(…) RCT_EXPORT_METHOD(…)`).
- **Objective-C++**: new-architecture modules are usually `.mm`, mixing
  Objective-C declarations with C++ namespaces and templates.
- **Conformance away from the class**: an Objective-C category or class
  extension in another file
  (`@interface Calculator (TurboModule) <NativeCalculatorSpec>`), a Swift
  `extension Calculator: SomeProtocol`, or a protocol adopted only in the
  header.
- **Aliases**: `typealias Spec = NativeCalculatorSpec` in Swift or Kotlin, or
  `import com.example.NativeCalculatorSpec as Spec`.
- **Inheritance through intermediate classes**: an abstract Kotlin
  `BaseCalculatorModule` extends the generated spec, and the registered module
  extends it, in another file and maybe another package. Java and Kotlin resolve
  the names by package and imports; Objective-C has one global namespace.
- **Members inherited from React Native**: `RCTEventEmitter`'s `addListener` and
  `removeListeners`; Android's generated spec implementing `getConstants`
  through `getTypedExportedConstants`; iOS legacy `constantsToExport`.
- **Names that aren't literals**: `getName()` returning a constant from another
  class or a companion object, `RCT_EXPORT_MODULE()` with no argument,
  `@objc(JSName)` on a Swift class.
- **Swift through Objective-C**: a legacy Swift module declared by
  `RCT_EXTERN_MODULE(Calculator, NSObject)` and `RCT_EXTERN_METHOD` in a `.m`
  file, implemented by `@objc` methods in Swift (perhaps in an extension in
  another file); a new-architecture Swift module behind an Objective-C++ adapter
  that conforms to the spec and calls into Swift.
- **Text that only looks like code**: a commented-out conformance, a class name
  in a string or a log message, generated code committed by a library with
  `includesGeneratedCode`.
- **Fabric views reading props**: on Android, the `<Name>ManagerInterface`
  setters (`setProgress`) are exact; on iOS, a prop is read in `updateProps:`
  through a cast to `<Name>Props`, which only C++ field access shows.

### Option 1: a parsing service in core

The owner's idea: the CLI, in Rust, carries tree-sitter grammars for the
languages extractors need, and answers structured queries about a revision's
files over the protocol. The extractor asks for "every class declaration in
`android/**/*.kt` with its supertypes and its member functions" and gets
captures back, rather than parsing anything itself.

**How it would work.** The protocol is one-shot today: one request in, one
result file out, stdout only log
([0070](../../../.decisions/0070-extractor-result-file.md)). A service fits one
of two ways:

- **Declared up front.** The definition or descriptor lists globs, a grammar per
  glob and named queries; the runner parses before it starts the extractor and
  names a file of captures in the request, as it names `repository.files.file`
  and `generations`. No new channel, but the queries are static: an extractor
  can't follow a name it discovers (netinfo's `NetInfoModuleImpl.NAME`) into a
  file it didn't know to ask for, so in practice it asks for everything, and the
  captures become a per-language facts document.
- **Interactive.** A second channel (a socket or a pair of pipes) on which the
  extractor sends queries as it goes. Flexible, but a new protocol concept with
  a lifecycle of its own (an explicit state machine,
  [0010](../../../.decisions/0010-explicit-state-machines.md)), its own timeouts
  and cancellation, implemented in every SDK.

**How it fits the decisions.** It strains three of them:

- **A second contract, per language.** A query's captures are named by the
  grammar's node kinds, which change between grammar versions. The protocol
  would then version every grammar the CLI carries, which is the shape of the
  facts layer [0018](../../../.decisions/0018-integrations-as-extractors.md)
  rejected: "a second contract to version for every ecosystem, with one
  integration split across two languages" (here, the queries in TypeScript and
  their meaning in Rust).
- **Pinning.** Once the extractor publishes to npm, its version is pinned by the
  project's lockfile, and each side of a comparison runs the version pinned at
  that commit (while the CLI bundles it, both move with the CLI, the interim the
  SDK plan accepts). The grammars would stay pinned by the CLI, so the same
  extractor version would extract differently under two CLIs. That needs grammar
  versions in each extraction's provenance and cache key, and the CLI carrying
  old grammars as it carries two majors of each bundled extractor
  ([0030](../../../.decisions/0030-bundled-extractors.md)).
- **The public SDKs.** The extractor would depend on a runner capability, so it
  couldn't run, or be tested, without the CLI
  ([0009](../../../.decisions/0009-public-sdks-for-first-party.md)). The one
  precedent, the Rust SDK's `Context::compare`, is in process, for built-ins
  only, and fails for any runner that doesn't provide it.

None of trust, network or the own-commit invariant is a problem: parsing runs no
repository code, needs no network and reads only the examined revision.

**Cost.** A grammar per language compiled into the CLI for every release target
(the C sources are large: `tree-sitter-swift`'s generated parser is about 18 MB
of C), the query or capture format as a versioned schema, the provisioning in
the runner, and a client in every SDK that wants it. Its payoff is reuse: one
native implementation that extractors in every language share.

**On real code.** Exactly as option 2, since it's the same grammars, with one
difference: the extractor can't add a conditional pass or recover from a parse
error itself unless the service grows those features too.

**What a contributor would build.** Not much of it is React Native work: the
runner's parse step or channel, its schema and docs, its provenance, the grammar
builds, a TypeScript client, and an owner's sign-off on a new SDK concept
([0035](../../../.decisions/0035-sdk-functions-for-built-ins.md)), all before
the extractor.

### Option 2: tree-sitter in WebAssembly, in the extractor's package

The extractor depends on `web-tree-sitter` and a WebAssembly build of each
grammar, pinned exactly in its own `package.json`, and parses in process.

**Where it lives.** The obvious home is the TypeScript SDK itself, bundling the
parsers for every TypeScript extractor. The SDK plan rules that out for the
SDK's core, which depends on the standard library alone, and every TypeScript
extractor would otherwise install some 15 MB of grammars it doesn't use. The
parsers belong to the extractor: a public `syntax` export of
`@githubnext/projections-react-native`, split into a package of its own when a
second extractor (Expo Modules, say) wants it.

**How it fits the decisions.** Squarely within
[0018](../../../.decisions/0018-integrations-as-extractors.md): the reader is
the extractor's own, the lockfile pins it with the extractor, and a comparison
pins each side's grammars along with each side's extractor. No trust (parsing
runs nothing) and no network (the grammars load from the package's files; the
loader is given paths, never URLs, and a test runs it under the offline job).
WebAssembly rather than native Node addons: one artifact for every operating
system, so an extraction doesn't vary by platform, and no install scripts, which
recent npm versions ask a project to approve.

**Cost.** What exists on npm today:

<!-- prettier-ignore -->
| Grammar | Package | WebAssembly build |
|---|---|---|
| Java | `tree-sitter-java` | ships one, about 0.4 MB |
| Kotlin | `@tree-sitter-grammars/tree-sitter-kotlin` | ships one, about 3.4 MB (the older `tree-sitter-kotlin` doesn't) |
| Objective-C | `tree-sitter-objc` | ships one, about 5.3 MB |
| C++ | `tree-sitter-cpp` | ships one, about 3.4 MB |
| Swift | `tree-sitter-swift` | none: native prebuilds only, so the package builds one from its C source (`tree-sitter build --wasm`) and commits or publishes the result |
| Objective-C++ | none found | none: `.mm` files are parsed with the Objective-C grammar (see below) |

The runtime itself (`web-tree-sitter`) is about 0.2 MB. While the CLI bundles
the extractor, all of it ships inside the executable's Node helper: the first
helper with third-party code rather than first-party code only, so it needs
third-party notices and a line in the
[embedded helpers](../../../packages/extractors/README.md#embedded-helpers)
table. Grammars are pinned exactly and upgraded deliberately, with a corpus
diff, as [0052](../../../.decisions/0052-yaml-with-granit-parser.md) does for
YAML.

**On real code.** Tree-sitter recovers from errors locally, so one construct it
can't parse costs that region, not the file. What it handles and what it needs
help with:

- **Comments, strings, nesting, multi-line declarations, generics, annotations,
  extensions, categories, nested and inner classes**: handled by the grammar.
  This is most of what text matching gets wrong.
- **Aliases and intermediate classes**: the grammar finds every declaration and
  supertype; the extractor's resolver follows them. Not free, but small, and the
  same in options 1 and 2.
- **Preprocessor branches**: tree-sitter doesn't preprocess. Branches around
  whole declarations parse as preprocessor nodes, but netinfo's split header
  doesn't. A small pass fixes it: for each Objective-C and C++ file, blank (with
  spaces, so offsets and lines stay true) the inactive side of every conditional
  decided by `RCT_NEW_ARCH_ENABLED` alone, once as defined and once as not, and
  parse each view. Netinfo then parses cleanly twice, and each view's findings
  record the view. Conditionals on anything else stay as written.
- **React Native's macros**: a grammar sees `RCT_EXPORT_METHOD(add:(double)a …)`
  as a call with an unparsable argument. The macro table recognizes the
  invocation by name from the tree, then reads its argument, whose bounds the
  tree gives, with a tiny selector reader (`name:(type)arg label:(type)arg`). A
  project's own wrapper macros aren't in the table: their members are `unknown`,
  with a warning naming the macro, and an input ([inputs](#inputs)) lets a team
  map its macros.
- **Objective-C++**: there's no grammar for it, and the Objective-C grammar
  errors on C++ namespaces and templates. The declarations that matter
  (interfaces, implementations, method signatures, macros) are Objective-C and
  usually recover; `getTurboModule:`'s `make_shared<…SpecJSI>` is found by
  matching the generated name as a token inside the method's body, whose bounds
  the tree still gives. A declaration inside an error region is `unknown`, never
  assumed.
- **Swift**: `tree-sitter-swift` is a community grammar and the least mature of
  the five. What the extractor needs from it is narrow (class and extension
  headers, `@objc` attributes, `func` names, `typealias`), and the corpus
  ([tests](#tests)) pins exactly that.
- **Fabric props on iOS**: field access through the cast props struct is found
  in the C++ of `updateProps:` the same way, as a token after `<Name>Props`;
  where it can't be traced, the prop's iOS presence is `unknown`.

**What a contributor would build.** The Swift grammar's WebAssembly build, the
loader, the conditional pass, the macro table with its selector reader, a query
per language for the facts above, the resolver, and the corpus.

### Option 3: composing per-language extractors

Reuse what each language's own extractor already reads: `swift-public-api` for
Swift, a Java or Kotlin extractor for Android.

**How it fits the decisions.** It doesn't. Stages compose only within one
language
([0045](../../../.decisions/0045-extractions-combine-within-one-extractor.md),
whose implications say so), so a TypeScript extractor can't compose the Rust
`swift-api` library or a Java SDK library, and no extractor reads another's
output. Without a facts layer
([0018](../../../.decisions/0018-integrations-as-extractors.md)) there's no
place for a Swift reader's findings to meet a Kotlin reader's. Making it work
means superseding 0045 with a way to combine across languages, which 0045 says
needs a record of its own, or writing the extractor in Rust, against 0018
and 0092.

**On real code.** Worse than it sounds even if allowed:

- `swift-public-api` builds a SwiftPM package and reads its symbol graphs. A
  React Native app's iOS code is built by CocoaPods and Xcode, not SwiftPM; the
  symbol graphs cover Swift alone, not Objective-C or Objective-C++, where most
  bindings are; and they cover the public API, while module classes are often
  internal.
- There's no Objective-C, Kotlin or Java public API extractor to compose.
- A build-backed route (symbol graphs, or a SCIP index from `scip-java`, which
  covers Java and Kotlin) needs Xcode on macOS for iOS and Gradle for Android.
  One CI job seldom builds both, and combining two jobs' artifacts is a
  consumer's work, never an extractor's
  ([0003](../../../.decisions/0003-ci-job-projects-own-commit.md)).

**What a contributor would build.** A superseding decision first, then a build
in each platform's toolchain. A team that already builds both platforms in one
job can still add a stage of its own that reads that build's output
([0037](../../../.decisions/0037-compose-parts-of-any-extractors.md)); it isn't
the built-in's default.

### Option 4: codegen's outputs, or running codegen behind `--trust`

Read what codegen generates: the Objective-C protocol and its selectors, the
Java abstract class and its abstract methods, the C++ base, the component
interfaces.

**What it answers.** The expected side, exactly: per platform, the names and
methods native code has to provide. It doesn't say which native code provides
them. So it replaces [the naming table](#the-names-codegen-generates), not the
native reader; options 1, 2 or 5 are still needed for the central question.

**Where the outputs are.**

- **Committed**: a library with `codegenConfig.includesGeneratedCode` commits
  its generated code. Reading it is exact and needs nothing, as
  [0062](../../../.decisions/0062-prisma-8-contract-in-prisma-schema.md) reads
  Prisma's committed contract. But apps don't commit it, and a committed copy
  can be stale.
- **Built**: an app's `pod install` or Gradle build writes it under `ios/build`
  and `android/app/build`, which a definition can declare as
  [build outputs](../../runner/execution.md#build-outputs) when the CI job ran
  that step first.
- **Run**: the extractor runs the project's codegen executor
  (`react-native/scripts/generate-codegen-artifacts.js`, into a private
  temporary directory). That is a script of the project's install that can load
  the project's and its dependencies' configuration (`react-native.config.js`),
  which is repository code, so it needs `--trust`
  ([0016](../../../.decisions/0016-like-a-test-runner.md)). It needs no network
  and no Xcode or Android SDK: codegen is JavaScript and generates both
  platforms on Linux.

**How it fits the decisions.** All three are fine as an option beside the
default; none can be the default, which must work on a revision with nothing
built and without `--trust`.

**What a contributor would build.** Readers for the generated Objective-C header
and Java class (generated text has a fixed shape, so the same grammars read it),
and the run mode with its trust declaration. The naming table and its oracle
come first; the run mode is a later input.

### Option 5: narrow text matching, anchored on codegen's names

The baseline: search native files for codegen's generated names as whole words,
then find the enclosing class and its methods with regular expressions.

**How it fits the decisions.** Fully: it's the extractor's own code, with no
dependency, and needs no trust or network.

**Cost.** The cheapest by far to start, and the anchoring itself is sound:
codegen's names are fixed and distinctive, so they say which files and which
classes matter.

**On real code.** Finding the anchor is easy; everything around it is where it
fails:

- A conformance in a comment or a string counts, unless the matcher lexes
  comments and strings out, for five languages' rules (Swift's nested comments
  and raw strings, Kotlin's templates).
- The enclosing class is a guess: inner classes, companion objects, several
  classes per file, a conformance in a category or extension in another file.
- Methods spread over lines with annotations, Kotlin expression bodies, local
  functions and lambdas, Objective-C selectors across lines: each needs its own
  pattern, and each pattern has its own false positives.
- An intermediate class or an alias leaves no anchor at all: finding them needs
  every class header in the repository, which is no longer narrow.
- Netinfo's split header matches twice, by luck in the right way; a split around
  a method doesn't.

The owner's word for it is a smell, and the list above is why: every rule is a
little parser written by hand, without the tests a grammar has.

**What a contributor would build.** The patterns, and a long tail of fixes to
them.

### The options side by side

<!-- prettier-ignore -->
| | 1. Core service | 2. WASM grammars in the extractor | 3. Composing extractors | 4. Codegen's outputs | 5. Text matching |
|---|---|---|---|---|---|
| Answers which native code conforms | yes | yes | partly (Swift only, built) | no: the expected side only | yes, loosely |
| Fits 0018 and the one seam | strains it: a second, per-language contract | yes | no: needs 0045 superseded | yes | yes |
| Pinned with the extractor | no: by the CLI | yes | yes | the project's codegen | yes |
| Trust | none | none | build: yes | committed: none; run: yes | none |
| Network | none | none | builds may fetch | none | none |
| Comments, strings, nesting | handled | handled | handled | n/a | by hand |
| Preprocessor branches | needs the service to grow a pass | the extractor's conditional pass | the compiler's | n/a | by luck |
| React Native macros | needs a table in Rust | the extractor's macro table | the compiler's | n/a | patterns |
| Objective-C++ | recovered, with `unknown` | recovered, with `unknown` | not covered | n/a | tokens |
| Aliases, intermediate classes | resolver in the extractor | resolver in the extractor | the compiler's | n/a | not feasible |
| First cost | high, mostly in core | medium | very high | low to medium | low |
| Reuse by other SDKs | built in | through shared queries and corpus | n/a | n/a | none |

## The recommendation, and why

Use codegen's own parser for the spec side, a naming table held to codegen by an
oracle for the generated names, and tree-sitter grammars in WebAssembly, pinned
in the extractor's package, for the native side, with codegen's names as the
anchors that choose files, a conditional pass for the two architectures, a macro
table for React Native's macros and a resolver in TypeScript. Report `unknown`
rather than guess.

Plainly, why:

- **It's the most correct reading that runs without a build or `--trust`.**
  Codegen decides the spec side, and a grammar decides structure; the only
  hand-written rules left are React Native's own (its macros, its base classes,
  its naming), which every option needs anyway, because they are the binder.
- **It is pinned where the extractor is pinned.** A comparison's two sides each
  run their own extractor with its own grammars, as everything else in
  [the SDK plan](extractor-sdks.md#comparisons-pin-each-side) assumes, with
  nothing new in core.
- **Text matching keeps the one job it's good at.** Matching codegen's fixed
  names as tokens decides what to parse and finds a name inside a region the
  parser has already bounded (a macro's argument, a C++ method body). It never
  decides what a declaration is.
- **The open risk is visible, not silent.** The weak spots (Objective-C++, a
  young Swift grammar, a team's wrapper macros) surface as `unknown` with a
  reason, and the corpus pins exactly the constructs the extractor relies on, so
  a grammar upgrade that loses one fails a test, not a projection.

[Decision 0096](../../../.decisions/0096-foreign-source-read-with-pinned-parsers.md)
records the rule this implies for any extractor that reads another language's
source: a parser it pins, not a core service and not text matching to find
declarations.

### Why not a parsing service in core

The owner's idea is the right shape for a different problem: many extractors, in
many languages, reading the same foreign languages. That problem may come.
Capacitor plugins bind TypeScript to Swift and Kotlin, Flutter's platform
channels bind Dart to them, and Expo Modules declare a DSL in Swift and Kotlin.
But for one TypeScript extractor today, a service costs a protocol concept, a
per-language contract and grammars pinned by the CLI rather than by the
extractor, and buys nothing option 2 doesn't give. And it would still leave the
conditional pass, the macros and the resolver to the extractor.

What to share instead, when a second extractor needs the same reading, is data:
the tree-sitter queries (`.scm` files, which every tree-sitter binding reads)
and the corpus of native snippets with the facts expected from each. Tree-sitter
has bindings in Rust, Node, Python, Go, Java, .NET, Ruby and Swift, so an
extractor in another SDK can run the same queries against the same corpus, the
way the SDK plan's "one format in several languages" keeps implementations in
step. Revisit a core service, with a record superseding 0096, if extractors in
three or more SDK languages need the same grammars, or one needs a grammar its
language has no binding for.

## The extractor

### Pipeline

A short pipeline of public, named stages
([0019](../../../.decisions/0019-extractors-are-stage-pipelines.md)), each
replaceable:

1. `projects`: the app or library at `packagePath`, whether or not its
   `package.json` declares `codegenConfig` (a legacy-only project has none, and
   still reaches the native stages), plus each `package.json` under it with
   `codegenConfig`, and each native root they own: for a library, its `ios/`,
   `android/` and C++ directories; for an app, its `ios/` and `android/`. Skips
   `node_modules`, `Pods`, build outputs and generated code (including a
   library's committed `includesGeneratedCode` output).
2. `specs`: codegen's filter and parser ([the spec side](#the-spec-side)).
3. `names`: the naming table ([the names](#the-names-codegen-generates)).
4. `candidates`: native files under each root that mention a generated name or a
   React Native binder token (`RCT_`, `ReactContextBaseJavaModule`,
   `@ReactMethod`, `ReactPackage`, `ViewManager`, `RCTViewComponentView`), plus
   the files the resolver later asks for by name.
5. `syntax`: the conditional pass and the parse, per file and view, with the
   facts listed in
   [what the extractor has to answer](#what-the-extractor-has-to-answer).
6. `bindings`: React Native's own rules over those facts, per platform: which
   class binds which spec or registers which legacy module or component, by
   conformance, by `getTurboModule:`, by `modulesProvider`, by macro or by base
   class.
7. `resolve`: aliases, inheritance through intermediate classes and constants,
   with React Native's base classes and the members they provide as a table.
8. `presence`: for each spec member and platform, `implemented`, `inherited`,
   `missing` or `unknown`.
9. `emit`: `api/v0` entities and `contains` relationships.

A team's convention is a stage before or after any of these; the
[conformance test](#tests) composes one.

### Model

One entity per module or component, its members nested by `contains`, for the
existing `api` renderer (#871's model, with these specifics):

- **A module's row is keyed by its JavaScript name**, the name JavaScript asks
  for (`getEnforcing`'s argument, `RCT_EXPORT_MODULE`'s, `getName()`'s), never
  by a class or file name. So netinfo is one `module:RNCNetInfo` row, and
  migrating a legacy module to a TurboModule changes its binding, not its ID.
- **Its signature says what binds it**: `TurboModule NativeRNCNetInfo`,
  `Fabric component ProgressRingNativeComponent`, `legacy bridge module` or
  `legacy view manager`.
- **Each platform's implementations are structured data** (`data.platforms`), so
  the comparison judges them and the renderer shows each changed field's old and
  new value. `data.platforms` has up to three keys, `ios`, `android` and `cpp`
  ([C++](#c-implementations)). Per platform: its status; each implementing
  class, by its qualified name (package and class on Android, class on iOS,
  namespace and class in C++), its binding (`spec`, `legacy` or `unknown`,
  [classified below](#how-a-binding-is-classified)), what it binds through
  (`extends NativeRNCNetInfoSpec`, `conforms to NativeRNCNetInfoSpec`,
  `RCT_EXPORT_MODULE`, `modulesProvider`) and, on iOS, the
  `RCT_NEW_ARCH_ENABLED` views it holds in (`defined`, `undefined` or both);
  and, on Android, the package class that registers it. Netinfo's Android entry
  lists the one class name twice, once with each binding.
- **Each member's presence is structured data too, per implementation**: one
  entry for each implementing class and binding the module lists, and on iOS for
  each `RCT_NEW_ARCH_ENABLED` view it holds in, each with its own status
  (`{"class": "…NetInfoModule", "binding": "spec", "status": "implemented"}`, or
  `"status": "inherited", "from": "RCTEventEmitter"`). So a method still
  implemented by netinfo's legacy class but missing from its spec subclass shows
  as exactly that, and one binding can't mask another's regression. Each
  platform also has a summary derived from its entries by the first of these
  rules that applies, so exactly one holds:
  1. `unknown` when any entry is `unknown` (or, for a C++ module, the platform's
     registration is), whatever the others say, so unresolved code is never
     reported as missing;
  2. `missing` when the platform has no entry at all, or every entry is
     `missing`;
  3. `implemented` when every entry implements or inherits the member;
  4. `mixed` otherwise: some entries implement or inherit it and others are
     `missing`.

  The comparison judges the entries; the summary is what the renderer shows
  first.

- **Files and lines are only evidence**, so moving a class between files isn't a
  change. A platform-specific spec (`NativeFoo.ios.ts`) marks the other platform
  `not-in-spec` rather than `missing`.

#### How a binding is classified

A class's binding is decided by what it binds through, after the resolver has
followed aliases and intermediate classes, never by its file's directory or a
build setting:

- **`spec`**: its supertypes reach the class or protocol codegen generated from
  the spec (`Native<X>Spec`, `Native<X>CxxSpec`, `<Name>ManagerInterface`); it
  returns the spec's `Native<X>SpecJSI` from `getTurboModule:`; it is an
  `RCTViewComponentView` whose `componentDescriptorProvider` provides the
  component's generated `<Name>ComponentDescriptor`, or the one the generated
  `<Name>Cls` function returns; or `codegenConfig` maps it to the spec
  (`ios.modulesProvider`, `ios.componentProvider`, or the class names under
  `ios.modules` and `ios.components`). This wins over a legacy base class, since
  the generated Android spec itself extends `ReactContextBaseJavaModule`.
- **`legacy`**: it binds only through React Native's legacy binders: a base
  class from the table (`ReactContextBaseJavaModule`, `BaseJavaModule`,
  `SimpleViewManager`, `ViewGroupManager`, `RCTViewManager`) or a macro
  (`RCT_EXPORT_MODULE`, `RCT_EXTERN_MODULE`).
- **`unknown`**: a supertype chain leaves the repository through a class that
  isn't in the table, so the extractor can't tell, with that class as the
  reason.

On iOS a class can bind both ways at once: netinfo's exports itself with
`RCT_EXPORT_MODULE()` in both views and conforms to the spec only where
`RCT_NEW_ARCH_ENABLED` is defined. That is two entries for one class, `legacy`
in both views and `spec` in the `defined` view. Which binding runs in a given
build is the build's choice (a Gradle property, a Podfile flag), which the
extractor doesn't read. A team that does want it can map its own source sets
with a stage of its own.

#### C++ implementations

A C++ TurboModule extends `Native<X>CxxSpec` and is shared: React Native loads
the same class on both platforms, registered by a `modulesProvider` entry or an
Objective-C++ provider on iOS and by the app's `OnLoad.cpp` or
`cxxModuleProvider` on Android. It appears once, under `cpp`, as the
implementation, not copied into `ios` and `android`, and a member's presence has
`cpp` entries beside the others. Sharing an implementation doesn't register it,
so `cpp` counts for a platform only through that platform's registration: each
platform records whether it registers the C++ class (`registered`, with what
registers it; `not-registered`; or `unknown` when the registration can't be
read, such as a provider the resolver can't follow). A platform's summary
includes the `cpp` entries only when it registers the class; with
`not-registered` the module is `missing` on that platform unless a class of its
own implements it, and with `unknown` the summary is `unknown`. Removing the iOS
provider of a C++ module registered on both platforms therefore shows iOS
changing from `implemented` to `missing`.

`unknown` always carries its reason: `superclass outside the repository`,
`macro not in the table`, `unparsed region`, `alias not resolved`. It is a state
of its own, so a comparison shows `implemented → unknown` as a change,
attributed through provenance to the extractor's version when that's what
changed.

## Contributor-ready answers

### Names and packages

<!-- prettier-ignore -->
| What | Answer |
|---|---|
| Built-in ID | `react-native-modules`: React Native's own word, covering native modules and native components |
| npm package | `@githubnext/projections-react-native`, on the TypeScript SDK (`@githubnext/projections-sdk`) |
| Library exports | the stages and default pipeline (`.`), the native-syntax reader (`./syntax`), and the extension testing harness from the SDK's `/extractor/testing` |
| Entry | a Rust crate, `projections-extractor-react-native-modules`, that describes the built-in and runs the bundled Node program, as `typescript-public-api` runs `typescript-support`'s helper, until npm publishes the package |
| Declaration | `.built-ins/extractors/react-native-modules.yaml`: library, entry, runtime, `composition: defaults`, conformance test |
| Schema and renderer | `api/v0`, drawn by `api` |

### Runtime, trust, network and determinism

<!-- prettier-ignore -->
| What | Answer |
|---|---|
| Runtime | Node.js 20 or newer, and, when it has specs, the `@react-native/codegen` its installed `react-native` (0.76 or newer) depends on ([which codegen](#the-spec-side)); never installed by Projections |
| Grammars | `web-tree-sitter` and five grammar builds, pinned exactly, inside the package (and the CLI's helper while bundled) |
| Trust | none by default (`Trust::None`): it parses, and runs nothing of the project's; `codegen: "run"` requires `--trust` |
| Network | none, in every mode; no `execution.network`, nothing for `--offline` to refuse |
| Access | `checkout`: it needs the installed codegen, so it can't be served from Git objects |
| Determinism | `environmental`: the installed codegen decides how specs parse |
| Default timeout | 2 minutes, for a cold first run over a large app |

### IDs

<!-- prettier-ignore -->
| Item | ID | Kind |
|---|---|---|
| A module (TurboModule or legacy) | `module:<JS name>` | `module` |
| Its method or event emitter | `module:<JS name>.<member>` | `method`, `event` |
| Its constant | `module:<JS name>.constants.<key>` | `property` |
| A component | `component:<component name>` | `component` |
| Its prop (events are props) | `component:<component name>.<prop>` | `property` |
| Its command | `component:<component name>.commands.<command>` | `method` |
| Containment | the SDK `Graph`'s ID for a `contains` relationship from parent to child | `contains` |

JavaScript calls a module's members by name, so a member's name identifies it
within its module; a schema holding two members with one name (an overloaded
method, if a codegen version accepts one) fails the extraction, naming both. Two
specs registering one JavaScript name for one platform fail the extraction,
naming both files ([0043](../../../.decisions/0043-public-api-fidelity.md)); one
per platform (`NativeFoo.ios.ts`, `NativeFoo.android.ts`) is one row. The
catalog's `IDENTITY_VERSIONS` gets an entry from the start.

### Inputs

Each input is sugar over a stage
([0021](../../../.decisions/0021-built-ins-from-public-parts.md)):

<!-- prettier-ignore -->
| Input | Meaning | Default |
|---|---|---|
| `packagePath` | The app's or library's directory | `.` |
| `platforms` | Which of `ios`, `android` and `cpp` to read | all three |
| `exclude` | Globs of native files to leave out, beyond `node_modules`, `Pods`, build outputs and generated code | none |
| `macros` | A team's wrappers of React Native's macros, each mapped to the macro it stands for (`{"MY_EXPORT": "RCT_EXPORT_METHOD"}`) | none |
| `codegen` | `table` derives generated names; `committed` reads a library's committed generated code; `run` runs the project's codegen into a temporary directory, with `--trust` | `table` |

### Detection

`projections explore` proposes one definition per `package.json` that declares
`codegenConfig`, or whose spec files call `TurboModuleRegistry` or
`codegenNativeComponent`, and per app whose native code uses React Native's
legacy macros or base classes. Its rules are the library's, listed in the
catalog's `candidacy.rs`, never restated in `explore`.

### Fixtures

All synthetic ([0015](../../../.decisions/0015-synthetic-fixtures.md)), each at
two revisions:

- **A connectivity library with netinfo's shape**: a spec under a `jsSrcsDir`;
  `javaPackageName`; Android new and legacy classes with one qualified name in
  two source-set directories, whose `getName()` returns a constant from a third
  class; an `.mm` class extension split by `#ifdef RCT_NEW_ARCH_ENABLED`;
  methods by `RCT_EXPORT_METHOD`; `RCTEventEmitter` providing `addListener` and
  `removeListeners`; a `getTurboModule:` inside the branch. Expected: one row, a
  `spec` and a `legacy` binding on each platform, both inherited members
  `inherited` on iOS.
- **A calculator app**: a Kotlin TurboModule through an abstract intermediate
  class in another package, with an import alias; an Objective-C module
  conforming through a category in another file; a C++ TurboModule with a
  `modulesProvider` entry and an Android `OnLoad.cpp` registration, expected
  once under `cpp`. The second revision adds a spec method implemented on
  Android only, and drops the C++ module's iOS provider (iOS `missing`).
- **A Swift module**: legacy, by `RCT_EXTERN_MODULE` and `RCT_EXTERN_METHOD`,
  with `@objc` methods in a Swift extension in another file and a `typealias`;
  the second revision migrates it to a TurboModule behind an Objective-C++
  adapter. Expected: one row, its binding changed.
- **A progress-ring component**: Fabric on both platforms, `ManagerInterface`
  setters on Android, an iOS view bound only through its
  `componentDescriptorProvider` and the generated `<Name>Cls` function, props
  read in `updateProps:`; the second revision adds a prop that only Android
  reads.
- **Legacy only**: a bridge module and a view manager with no specs and no
  `codegenConfig`, at a version without codegen installed.
- **One binding regresses**: in the connectivity library's second revision, a
  method stays in the legacy class and leaves the spec subclass; its Android
  summary becomes `mixed`, with the spec entry `missing`.
- **Hard cases**: a team's wrapper macro (`unknown`, then mapped with `macros`);
  a superclass from a dependency (`unknown`); a conformance in a comment and a
  class name in a string (ignored); committed `includesGeneratedCode` output
  (skipped as code, read with `codegen: "committed"`); a platform-specific spec;
  two specs registering one name (a failure).
- **Package layouts**: a pnpm workspace where only `react-native` depends on
  `@react-native/codegen`, and a monorepo with two apps on two React Native
  versions, each read with its own codegen.
- **Errors**: no `@react-native/codegen` installed; a spec codegen rejects; a
  codegen version older than the minimum; a Yarn Plug'n'Play install.

### Tests

- **End-to-end cases**, pinned byte for byte, for every fixture, input and
  error.
- **The extension conformance test**: a team's stage on top (for example, one
  that reads an `@owner` comment from each spec into the module's data), run
  through the SDK's harness.
- **The codegen oracle**, in our CI only: for every fixture and every supported
  codegen version, generate with codegen's own generators and check that the
  naming table gives exactly the names codegen wrote, and that the parser and
  filter paths in the version table load. A new React Native release that fails
  it is a pull request to the table, never a skipped case.
- **The grammar corpus**: per language, native snippets (each construct in
  [what any option has to survive](#what-any-option-has-to-survive)) with the
  facts the `syntax` stage must return. Upgrading a grammar is a pull request of
  its own that diffs the corpus's facts, as
  [0052](../../../.decisions/0052-yaml-with-granit-parser.md) upgrades YAML.
- **A compiler oracle for Android**, in our CI only: compile each Java fixture
  against the abstract class codegen generated, with the JDK CI already has, and
  check that what the extractor calls `missing` is what `javac` rejects. iOS has
  no equivalent without Xcode and React Native's headers, so the corpus carries
  it.
- **The offline and network checks**: the loopback canary and the offline job
  run it, proving the grammars never load from a URL.
- **The shared suites**: `first_party.rs`, `presence.rs`, the missing-input case
  and the CLI's extractor list, and an `api` renderer scenario whose fixture is
  this extractor's output.

### Failures and warnings

- **Fails** when `@react-native/codegen` isn't installed (run it after the
  install step), when codegen rejects a spec (codegen's message as the
  diagnostic, at the spec's file and line), when codegen is older than the
  minimum, and when two specs register one name for one platform.
- **Warns**, at most 20 times, about a wrapper macro not in the table, a
  superclass it can't follow, and a region it couldn't parse, each naming the
  file and line, and each with the `unknown` it caused.
- **An absent extraction** at a revision with no specs and no legacy bindings.

### Renderer and docs

- **The `api` renderer**: sections titled **Native modules** and **Native
  components** for these kinds, as MCP servers get sections of their own, with
  per-platform presence beside each signature. A renderer change of its own,
  with its scenarios, before or with the extractor.
- **Docs**: `docs/builtins/extractors/react-native-modules.md`, with
  **Limitations** (no autolinked modules in `node_modules`, no Expo Modules,
  Nitro or hand-written JSI, presence by name only, iOS props best effort,
  `unknown` where it can't see), the runtime requirements table, a runner
  coverage note and a changelog fragment.

### Order of work

1. The renderer's sections, with scenarios.
2. The library with the spec side, the naming table and its oracle, emitting
   modules and components with no native presence yet.
3. The native-syntax reader with its corpus: Java and Kotlin first, then
   Objective-C with the conditional pass and the macro table, then Swift, then
   C++.
4. Presence, the netinfo-shaped fixture and the rest of the fixtures.
5. The built-in's entry, declaration, detection, docs and shared suites.
6. Later, separately: `codegen: "run"`.

### #871's open questions, answered

1. **Name**: `react-native-modules`.
2. **Attributes on rows or a graph**: rows, with presence as structured data on
   each. A graph of spec and implementations is a different renderer over the
   same extraction, which a team can write.
3. **Expo Modules**: a separate built-in, since its binder (`ModuleDefinition`)
   is different, built on the same `syntax` export.
4. **Section title**: **Native modules** and **Native components**.

## Open questions

- **Minimum React Native version.** 0.76, when the New Architecture became the
  default, keeps the version table short; older projects with specs would fail
  with a message naming it. Lower if a contributor's users need it.
- **Where `syntax` lives.** An export of the React Native package until a second
  extractor wants it; then a package of its own, or a package of shared queries
  and corpus that each SDK's binding reads.
- **Windows and macOS.** React Native for Windows and for macOS bind the same
  specs in C++ and C#, and Objective-C. Out of scope at first; the platform list
  is open to them.

## Not in scope

As #871 says: autolinked native modules in `node_modules`, Expo Modules, Nitro
Modules and hand-written JSI host objects, and checking that native parameter
types match the spec (presence is by name).
