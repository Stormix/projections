// Schemas for the repository's own tooling files. Each is internal and unversioned: nothing outside this repository
// reads these files.
import Type from 'typebox'
import {Closed, Dictionary} from '../typebox/support.js'
import {fullPercent} from '../constants.js'

const Text = Type.String({minLength: 1, pattern: '\\S'})
const RepositoryPath = Type.String({minLength: 1, pattern: '^[^/\\\\][^\\\\]*$', description: 'A repository-relative path.'})

/**
 * `.built-ins/stages-pending.json`: the extractor libraries that don't follow decision 0019's stage rules yet, by rule;
 * the lists only shrink (tools/scripts/check-built-ins/stages.mjs).
 */
export const StagesPendingSchema = Closed({
  description: Type.Array(Text, {minItems: 1, description: 'What the lists are, one line each.'}),
  factories: Type.Array(Text, {description: 'Libraries with a stage name no exported factory builds.'}),
  options: Type.Array(Text, {description: "Libraries that read the definition's inputs outside their options module."}),
})

/** `.portability.yaml`: the operating-system assumptions in shipped code that are intended (tools/scripts/check-portability.mjs). */
export const PortabilitySchema = Closed({
  allow: Type.Array(
    Closed({
      path: RepositoryPath,
      rule: Type.String({pattern: '^[a-z][a-z0-9-]*$', description: "A rule's name in tools/scripts/check-portability.mjs."}),
      reason: Type.String({minLength: 1, pattern: '\\S', description: 'Why the code is right on Linux, macOS and Windows.'}),
    }),
  ),
})

/**
 * `.change-hues.yaml`: the renderer files built on the kit that may name a change hue, where it is categorical rather
 * than a change (tools/scripts/check-change-hues.mjs).
 */
export const ChangeHuesSchema = Closed({
  allow: Type.Array(
    Closed({
      path: RepositoryPath,
      reason: Type.String({minLength: 1, pattern: '\\S', description: 'Why the hue is categorical, not a change.'}),
    }),
  ),
})

/**
 * `.silent-failures.yaml`: the files whose failures read as `undefined` on purpose, with how many each has
 * (tools/scripts/check-silent-failures.mjs).
 */
export const SilentFailuresSchema = Closed({
  allow: Type.Array(
    Closed({
      path: RepositoryPath,
      count: Type.Integer({minimum: 1, description: 'How many failures the file reads as undefined.'}),
      reason: Type.String({
        minLength: 1,
        pattern: '\\S',
        description: 'Why a failure there means absence, or only drops an optional detail.',
      }),
    }),
  ),
})

/** A built-in, as `.built-ins/` names it: `extractors/<id>` or `renderers/<id>`. */
const BuiltIn = Type.String({pattern: '^(extractors|renderers)/[a-z0-9]+(-[a-z0-9]+)*$', description: 'A built-in extractor or renderer.'})

/** A Go package or Rust crate directory, or an export of @githubnext/projections-sdk. */
const LibraryPath = Type.String({
  minLength: 1,
  pattern: '^[^/\\\\][^\\\\]*$',
  description: 'A repository-relative path, or an @githubnext/projections-sdk export.',
})

const OneOrMore = <T extends ReturnType<typeof Type.String>>(item: T) =>
  Type.Union([item, Type.Array(item, {minItems: 1, uniqueItems: true})])

/**
 * `.built-ins/`: each built-in's public parts, and the built-ins without public parts yet, a list that only shrinks
 * (tools/scripts/check-built-ins.mjs, docs/design/built-ins-from-public-parts.md).
 */
export const BuiltInsSchema = Closed({
  parts: Dictionary(
    Closed({
      library: OneOrMore(LibraryPath),
      entry: OneOrMore(RepositoryPath),
      runtime: Type.Optional(OneOrMore(RepositoryPath)),
      composition: Type.String({
        minLength: 1,
        pattern: '\\S',
        description: "The built-in's default composition, as the conformance test names it.",
      }),
      conformance: RepositoryPath,
    }),
    {propertyNames: {pattern: '^(extractors|renderers)/[a-z0-9]+(-[a-z0-9]+)*$'}},
  ),
  pending: Type.Array(BuiltIn, {uniqueItems: true}),
})

const Argv = Type.Array(Type.String({minLength: 1}), {minItems: 1})
/** A command: its argv, run from `cwd` (repository-relative, the root by default), with `env` added. */
const SdkCommand = Closed({
  argv: Argv,
  cwd: Type.Optional(RepositoryPath),
  env: Type.Optional(Dictionary(Type.String())),
})

/**
 * `.sdks/<language>.yaml`: an extractor SDK, as `.built-ins/` declares each built-in. Its root, packages, published
 * name and manifest; its conformance driver (built once, then run once per case, `{out}` naming a directory the runner
 * makes for its build, `{cargo-target}` Cargo's target directory and `{python}` the Python 3 launcher the runner finds);
 * the conformance tiers it implements (docs/contracts/extractors.md#conformance); and the built-ins check's
 * adapter for its language (`gate`), when a built-in's library may be in it. The
 * conformance runner (tools/scripts/sdk-conformance.mjs) and extractor-sdks.test.mjs read it.
 */
export const SdkSchema = Closed({
  language: Type.Enum(['typescript', 'python', 'rust', 'go', 'dotnet', 'java']),
  title: Text,
  root: RepositoryPath,
  packages: Type.Array(RepositoryPath, {minItems: 1, description: "The directories of the SDK's public sources."}),
  published: Type.Optional(Text),
  manifest: Type.Optional(RepositoryPath),
  driver: Closed({build: Type.Optional(SdkCommand), run: SdkCommand}),
  tiers: Type.Array(Type.String({pattern: '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$'}), {minItems: 1, uniqueItems: true}),
  /** The built-ins check's adapter for the language, when a built-in's library may be in this SDK. */
  gate: Type.Optional(Type.String({pattern: '^tools/scripts/check-built-ins/languages/[a-z]+\\.mjs$'})),
})

/** `packages/cli/clippy.toml`: the methods Clippy refuses in the CLI crate (`disallowed_methods`). */
export const ClippySchema = Closed({
  'disallowed-methods': Type.Array(
    Closed({
      path: Type.String({pattern: '^[A-Za-z_][A-Za-z0-9_]*(::[A-Za-z_][A-Za-z0-9_]*)+$', description: "The method's full path."}),
      reason: Type.String({minLength: 1, pattern: '\\S', description: 'Why it is refused, which Clippy prints.'}),
    }),
  ),
})

const Glob = Type.String({minLength: 1, description: 'A repository-relative glob: `*` within a path segment, `**` across them.'})
const Percent = Type.Number({minimum: 0, maximum: fullPercent})

/** `.cargo/coverage.json`: the Rust coverage gates and their thresholds (tools/scripts/rust-coverage.mjs). */
export const CoverageGatesSchema = Closed({
  description: Text,
  gates: Type.Array(
    Closed({
      name: Type.String({pattern: '^[a-z][a-z0-9-]*$', description: 'What `npm run test:rust:coverage -- <name>` runs.'}),
      description: Text,
      packages: Type.Array(Type.String({pattern: '^[a-z][a-z0-9_-]*$'}), {
        minItems: 1,
        description: 'The Cargo packages whose tests run (`cargo llvm-cov -p`).',
      }),
      args: Type.Array(Type.String({minLength: 1}), {description: "cargo llvm-cov's other arguments; after `--`, the tests'."}),
      watch: Type.Optional(
        Type.Array(Glob, {
          minItems: 1,
          description: 'The files whose change runs the gate in CI; without it, a change that reaches one of its packages does.',
        }),
      ),
      thresholds: Type.Array(
        Closed({
          paths: Type.Array(Glob, {minItems: 1, description: 'The files whose coverage is summed.'}),
          lines: Percent,
          regions: Percent,
        }),
        {minItems: 1},
      ),
    }),
    {minItems: 1},
  ),
})

/** `packages/engine/verified/verus.toml`: the Verus release that proves the verified crate (scripts/verify.mjs). */
export const VerusSchema = Closed({
  release: Type.String({pattern: '^[0-9][0-9A-Za-z.]*$', description: "Verus's release name, such as `0.2026.11.02.8bf68ee`."}),
  toolchain: Type.String({pattern: '^[0-9]+\\.[0-9]+\\.[0-9]+$', description: 'The Rust toolchain the release needs.'}),
  macros: Type.String({minLength: 1, description: 'The `verus_builtin_macros` version the release was built with.'}),
})

/** `notices/notices.json`: the upstream license texts in notices/ and the locked crate versions each covers (tools/scripts/notices.mjs). */
export const NoticesSchema = Closed({
  $comment: Type.Optional(Type.String()),
  notices: Type.Array(
    Closed({
      directory: Type.String({pattern: '^[A-Za-z0-9._-]+$', description: 'The directory in notices/ holding the texts.'}),
      crates: Dictionary(Type.Array(Type.String({minLength: 1}), {minItems: 1, uniqueItems: true}), {
        description: 'Each crate the texts cover, with its exact locked versions.',
      }),
      repository: Type.String({pattern: '^https://', description: 'The upstream repository the texts come from.'}),
      tag: Type.String({minLength: 1, description: 'The upstream tag or commit they were taken at.'}),
      files: Dictionary(Type.String({minLength: 1}), {
        minProperties: 1,
        description: 'Each license file in the directory, by the upstream path it was copied from.',
      }),
      note: Type.Optional(Text),
    }),
  ),
})

/** `tools/scripts/check-machines/baseline.json`: the lifecycle findings each file may still have, which only shrink. */
export const MachinesBaselineSchema = Dictionary(Type.Integer({minimum: 1}), {
  propertyNames: {pattern: '^[^/\\\\][^\\\\]*$'},
  description: 'Each file, by repository path, and how many lifecycle-rule findings it may have.',
})

const Milliseconds = Type.Number({minimum: 0})
const Operation = Closed({
  nativeMedianMs: Milliseconds,
  wasmMedianMs: Milliseconds,
  responseBytes: Type.Integer({minimum: 0}),
  agreement: Type.Boolean(),
})

/** `docs/design/engine-measurements.json`: the Engine's measured size, speed and native/Wasm agreement (docs/design/engine-evaluation.md). */
export const EngineMeasurementsSchema = Closed({
  date: Type.String({pattern: '^\\d{4}-\\d{2}-\\d{2}$'}),
  scope: Text,
  environment: Dictionary(Type.String()),
  artifacts: Dictionary(Type.Number({minimum: 0})),
  samples: Type.Array(
    Closed({
      nodes: Type.Integer({minimum: 0}),
      edges: Type.Integer({minimum: 0}),
      stateBytes: Type.Integer({minimum: 0}),
      repetitions: Type.Integer({minimum: 1}),
      operations: Dictionary(Operation),
    }),
  ),
  conformance: Dictionary(Type.Union([Type.Integer({minimum: 0}), Type.Boolean(), Type.Array(Type.String())])),
  qualifications: Type.Array(Text),
})

const Sha = Type.String({pattern: '^[0-9a-f]{40}$'})

/** `packages/host/core/src/ui/components/upstream/manifest.json`: the shadcn/ui release the vendored components come from. */
export const UpstreamComponentsSchema = Closed({
  style: Text,
  version: Type.String({pattern: '^\\d+\\.\\d+\\.\\d+(\\+[0-9a-f]{7,40})?$'}),
  tag: Type.String({pattern: '^shadcn@\\d+\\.\\d+\\.\\d+$'}),
  commit: Sha,
  registryCommit: Sha,
})
