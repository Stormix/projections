// Runtime values shared by the type-only public entry and the TypeBox schemas. No TypeBox import here, so
// importing them doesn't put the schema builder into renderer bundles.

/**
 * The protocol version every extraction, comparison and comparator input carries (`protocolVersion`); documents of
 * any other version are rejected, never upgraded.
 */
export const protocolVersion = 0 as const
/**
 * The built-in comparators: comparator files that ship with the CLI, which a definition names by ID
 * (`"comparator": "api-compatibility"`), as it names a built-in renderer. `api-compatibility` classifies public-API
 * changes as breaking, additive or compatible for review; it never gates CI.
 */
export const builtinComparators = ['api-compatibility'] as const
/** A built-in comparator's ID, from `builtinComparators`. */
export type BuiltinComparatorId = (typeof builtinComparators)[number]
/** Every domain schema an extraction can declare as its `schema`, in documentation order. */
export const domainSchemas = ['graph/v0', 'dag/v0', 'treemap/v0', 'metrics/v0', 'api/v0', 'database/v0', 'architecture/v0'] as const
/** A domain schema name, such as `graph/v0`: what an extraction's items mean and which rules apply to them. */
export type DomainSchema = (typeof domainSchemas)[number]
/**
 * Vocabularies: typed conventions over a domain schema that an extraction opts into with `vocabularies`,
 * such as dependency injection over `architecture/v0`. The engine checks their rules like a schema's.
 */
export const vocabularyNames = [
  'dependency-injection/v0',
  'infrastructure/v0',
  'runtime-policy/v0',
  'agentic-workflows/v0',
  'aspire/v0',
  'scenarios/v0',
] as const
/** A vocabulary name, such as `dependency-injection/v0`, from `vocabularyNames`. */
export type Vocabulary = (typeof vocabularyNames)[number]
/**
 * What a label, or a part of one, is: `code` (an identifier, a path, a route, a package ID), which renderers set in the
 * code font, or `text` (words people wrote: a display name, a task name, a schedule), set in the UI font. An item
 * declares it with `labelFormat` or `labelParts`; a vocabulary can declare it for a kind; undeclared is `code`.
 */
export const labelFormats = ['code', 'text'] as const
/** What a label or a label part is, `code` or `text`; see `labelFormats`. */
export type LabelFormat = (typeof labelFormats)[number]
/** The format of a label nothing declares one for: the item's own fields, nor its kind in a declared vocabulary. */
export const undeclaredLabelFormat: LabelFormat = 'code'
/**
 * A number past ±(2^53 − 1), or an integer-valued double of that magnitude, written exactly: its canonical text, an
 * integer's exact digits or a double in exponent form as ECMAScript's `toExponential()` writes it (`1e+308`). The protocol's first reserved form, and a
 * `Json` object like any other: SDK output writers produce it, and a real one-key object whose key is `~*exactNumber` is
 * escaped with one more `~`.
 */
// eslint-disable-next-line @typescript-eslint/consistent-type-definitions -- A type alias is a `Json` object; an interface, without an index signature, isn't.
export type ExactNumber = {exactNumber: string}
/**
 * A JSON value as the protocol carries it, such as `data` values and `parseJson` results. The engine rejects
 * nonfinite numbers and integers outside the safe range rather than rounding them; such a number is an `ExactNumber`.
 */
export type Json = null | boolean | number | string | Json[] | {[key: string]: Json}

/**
 * How a host presents a comparison with a renderer:
 *
 * - `animated`: one frame, driven through `progress` from before to after.
 * - `side-by-side`: two frames, one held at progress 0 and one at 1.
 * - `swipe`: the same two frames stacked, with a divider between them.
 * - `diff`: one frame and no `progress` at all; the renderer draws its own
 *   static comparison of both subjects (`init.comparisonMode` is `'diff'`).
 *
 * In the order hosts list them. A renderer manifest's `comparisonModes` names those it supports.
 */
export const comparisonModes = ['diff', 'side-by-side', 'animated', 'swipe'] as const
/**
 * Colors a definition may give a kind (`presentation.kinds.<kind>.color`): a meaning (`danger`, `warning`, `success`,
 * `info`, `neutral`) or one of the theme's sixteen categorical hues, in palette order. Renderers paint them with theme
 * tokens, never a fixed value, so they follow every host's theme.
 */
export const kindTones = ['danger', 'warning', 'success', 'info', 'neutral'] as const
/** The theme's sixteen categorical hues a kind may take, in palette order. */
export const kindHues = [
  'blue',
  'teal',
  'pink',
  'lime',
  'purple',
  'cyan',
  'indigo',
  'sky',
  'orange',
  'green',
  'red',
  'violet',
  'emerald',
  'rose',
  'amber',
  'citron',
] as const
/** Every color a kind may take: the meanings in `kindTones`, then the hues in `kindHues`. */
export const kindColors = [...kindTones, ...kindHues] as const
/** A color a definition may give a kind: a meaning such as `danger` or a categorical hue such as `teal`. */
export type KindColor = (typeof kindColors)[number]

/**
 * Where the published JSON Schemas live: `<base><name>/v<major>.json`, a schema's `$id`. Each release also
 * publishes an immutable snapshot at `<base><name>/v<major>/<release>.json` (see docs/contracts.md).
 */
export const schemaBaseUrl = 'https://schemas.projections.githubnext.com/'

/** The URL, and `$id`, of a published JSON Schema, such as `schemaUrl('extraction')` or `schemaUrl('database')`. */
export function schemaUrl(name: string, version = 0): string {
  return `${schemaBaseUrl}${name}/v${version}.json`
}

/**
 * The longest path or glob a document names, in characters: a definition's, an environment's, a scenarios file's or a
 * saved document's.
 */
export const maxPathLength = 1024
/** The most globs a definition's `configuration` lists. */
export const maxConfigurationGlobs = 32
/**
 * The most globs a saved extraction's `provenance.configuration.declared` lists: a definition's `configuration` with
 * room for its built-in extractor's own.
 */
export const maxRecordedConfigurationGlobs = 64
/** The most files a saved extraction's `provenance.configuration.files` lists. */
export const maxConfigurationFiles = 1_000
/** The longest `provenance.extractor.release`, in characters. */
export const maxReleaseLength = 100
/** The parts of what produced an extraction that a comparison's `attribution` compares: configuration, identity, release. */
export const attributionParts = ['configuration', 'identity', 'release'] as const
/** A comparison's two sides. */
export const comparisonSides = ['before', 'after'] as const

// The bounds the TypeBox schemas, and so the published JSON Schemas, put on documents. Those marked as the engine's
// mirror a Rust constant, so a document the schema accepts isn't then rejected for its size.

/** A percentage: its bound in coverage reports and coverage gates. */
export const fullPercent = 100
/**
 * The longest `execution.timeoutMs` a definition, or `timeoutMs` a prepare step, may set, in milliseconds: an hour,
 * enough for a toolchain's cold first run.
 */
export const maxTimeoutMs = 3_600_000

// Bookmarks, scenarios and renderer manifests

/** The longest Git revision a bookmark names (a commit, branch or tag), in characters. */
export const maxRevisionLength = 1024
/** The longest title a bookmark or scenario has, in characters: a sentence or two, never a document. */
export const maxTitleLength = 1000
/**
 * The longest name a host shows in its menus and messages, in characters: a renderer's title, and in a CI artifact a
 * projection's title and the action that produced it.
 */
export const maxDisplayNameLength = 200
/** The most bookmarks a repository's `.projections-bookmarks.json` holds. */
export const maxBookmarks = 100
/** The longest scenario description, in characters. */
export const maxDescriptionLength = 4096
/** The most scenarios one scenarios file holds. */
export const maxScenarios = 1000
/** The most definition renderer names one renderer bundle handles (`handles`). */
export const maxRendererHandles = 100
/** The most domain schema and vocabulary pairs one renderer bundle accepts (`accepts`). */
export const maxRendererAccepts = 32
/** The most kinds one renderer bundle declares nouns for (`nouns`). */
export const maxRendererNouns = 256
/** The most built-in renderers one renderer bundle declares it nests (`nests`). */
export const maxRendererNests = 32
/** The capabilities a renderer declares as plain flags in its `ready` message. */
export const rendererCapabilityFlags = [
  'toggleableRelationships',
  'drawsRelationships',
  'ownTimeline',
  'hover',
  'anchors',
  'scrollSync',
  'filter',
  'changesScope',
  'context',
  'groups',
  'annotations',
  'annotationShapes',
  'properties',
] as const
/** The shortest step a renderer's `pace` declares, in milliseconds. */
export const minRendererPaceStepMs = 300
/** The longest step a renderer's `pace` declares, in milliseconds. */
export const maxRendererPaceStepMs = 5000
/** The longest path a renderer's source names (`output`, `build.output`), in characters. */
export const maxRendererSourcePathLength = 512

// Definitions

/** The most `sources` a command extractor lists. */
export const maxSources = 256
/** The most arguments a command extractor's `command` has, the program included. */
export const maxCommandArguments = 256
/** The longest noun a kind's presentation gives it for the summary bar, in characters. */
export const maxKindNounLength = 64
/** The most kinds a definition's `presentation.kinds` presents. */
export const maxKinds = 64
/** The longest kind a definition's `presentation.kinds` names, in characters. */
export const maxKindLength = 256
/** The most data fields one kind's presentation presents (`presentation.kinds.<kind>.fields`). */
export const maxKindFields = 16
/** The longest data field name a kind's `fields` names, in characters. */
export const maxKindFieldLength = 64
/** The longest phrase a kind's field presentation gives it (`presentation.kinds.<kind>.fields.<field>.phrase`), in characters. */
export const maxFieldPhraseLength = 64
/** The shortest playback `presentation.durationMs` may set, in milliseconds: half a second. */
export const minDurationMs = 500
/** The longest playback `presentation.durationMs` may set, in milliseconds: two minutes. */
export const maxDurationMs = 120_000
/** The most renderer controls a definition's `presentation.rendererOptions` sets. */
export const maxRendererOptions = 32
/** Maximum numeric metrics a graph card can show on its header line. */
export const maxCardMetrics = 4
/** Maximum characters in a graph header metric's unit. */
export const maxMetricUnitLength = 24
/** The most data attributes `presentation.versionAttributes` names. */
export const maxVersionAttributes = 16
/** The longest data attribute `presentation.versionAttributes` names, in characters. */
export const maxAttributeNameLength = 64
/** The most entries an extractor's `execution.scope` lists. */
export const maxScopeEntries = 100
/** The most globs an extractor's `execution.buildOutputs` lists. */
export const maxBuildOutputGlobs = 50
/**
 * The most prepare step IDs an extractor's `execution.prepare` names, and a saved extraction's
 * `provenance.environment.prepared` records.
 */
export const maxPrepareStepIds = 50
/** The most globs a definition's `relevance` lists. */
export const maxRelevanceGlobs = 100

// Environments

/** The most arguments a prepare step's `run` or a toolchain command has, the program included. */
export const maxStepArguments = 100
/** The most globs a prepare step's `key` lists. */
export const maxKeyGlobs = 50
/** The most prepare steps an environment file declares. */
export const maxPrepareSteps = 20
/** The most toolchain commands an environment file lists. */
export const maxToolchainCommands = 10

// Extractions and comparisons

/** The most entities an extraction holds, and the highest `execution.maxEntities`: the engine's `MAX_ENTITIES`. */
export const maxEntities = 250_000
/** The most relationships an extraction holds: the engine's `MAX_RELATIONSHIPS`. */
export const maxRelationships = 500_000
/** The most an extractor may write to stdout, and the highest `execution.maxOutputBytes`: the engine's `MAX_EXTRACTION_BYTES`, 128 MiB. */
export const maxExtractionBytes = 128 * 1024 * 1024
/** The most `volatile` declarations an extraction makes: the engine's `MAX_DECLARATIONS`. */
export const maxVolatileDeclarations = 256
/** The most `presentation` declarations an extraction makes: the engine's `MAX_PRESENTATION_DECLARATIONS`. */
export const maxPresentationDeclarations = 256
/** The longest JSON Pointer a `volatile` declaration names, in characters, as the engine's `MAX_POINTER_BYTES` bounds its bytes. */
export const maxPointerLength = 1024
/** The most `missingInputs` an extraction lists: the engine's `MAX_MISSING_INPUTS`. */
export const maxMissingInputs = 256
/** The most item IDs one side of a change names. */
export const maxChangeIds = 60_000
/** The most volatile values a change lists as differing (`varied`). */
export const maxVariedValues = 60_000
/** The most context IDs a change lists: the engine's `MAX_CONTEXT`. */
export const maxContextIds = 1_000
/** The most changes a comparison lists, and so the most a step or a comparison's steps hold. */
export const maxComparisonChanges = 120_000
/**
 * The most groups a comparison lists: each holds two or more changes and a change is in at most one, so half of
 * `maxComparisonChanges`.
 */
export const maxComparisonGroups = maxComparisonChanges / 2

// Saved documents and CI artifacts

/** The longest notice or diagnostic message, in characters. */
export const maxMessageLength = 4096
/** The most build output files a saved extraction or an extractor request lists. */
export const maxBuildOutputFiles = 10_000
/** The most notices a comparison or an artifact's projection carries. */
export const maxNotices = 20
/** The most diagnostics an artifact's projection carries. */
export const maxDiagnostics = 20
/** The longest diagnostic code in a CI artifact, in characters. */
export const maxDiagnosticCodeLength = 100
/** The longest diagnostic path (a JSON Pointer) in a CI artifact, in characters. */
export const maxDiagnosticPathLength = 1024
/** The CI artifact manifest version that first carries the run's built custom renderers (`renderers`). */
export const rendererArtifactVersion = 3 as const
/** The longest CLI version a CI artifact names as its producer, in characters. */
export const maxProducerLength = 100
/** The longest GitHub owner or repository name, in characters: GitHub allows repository names of up to 100. */
export const maxGitHubNameLength = 100

// CI artifacts (src/artifact.ts). Each profile's limits are named here; `artifactProfiles` assembles them.

/** A mebibyte, in bytes: the unit the artifact limits are stated in. */
const mebibyte = 1024 * 1024
/**
 * The most projections one artifact lists: one workflow run's. A run that defines more splits them across runs (or
 * across jobs' artifacts) rather than one consumer reading an unbounded manifest.
 */
export const maxArtifactProjections = 60
/**
 * The files one projection may add: its extraction and verification, and its (possibly shared) comparator and custom
 * renderer, whose output is one self-contained document, or a module and a stylesheet, with its notices.
 */
export const artifactDocumentsPerProjection = 6
/** The comparator contract's per-file ceiling. */
export const maxArtifactComparatorBytes = mebibyte
/**
 * The most shared runtimes an artifact carries (`runtimes`): `sdk`, and `react` on top of it, each once whatever the
 * number of renderers built against them.
 */
export const maxArtifactRuntimes = 2
/**
 * The largest self-contained renderer document (`index.html`, its scripts, styles and assets inline) in an artifact,
 * in bytes: room for a bundle with its own framework and assets. The largest real custom bundle measured was 0.84 MB,
 * and the largest built-in renderer 2.66 MB (docs/design/renderers-from-source.md, "Limits").
 */
export const maxArtifactRendererDocumentBytes = 8 * mebibyte
/**
 * The largest renderer build against shared runtimes, its module and stylesheet together, in bytes: five times the
 * largest real custom bundle and one and a half times the largest built-in renderer, runtime included.
 */
export const maxArtifactRendererBuildBytes = 4 * mebibyte
/**
 * The largest shared runtime, in bytes. A whole SDK-only renderer is 0.27 MB and a React kit renderer 0.84 MB; it's
 * Projections' own code, so the limit guards against a broken release.
 */
export const maxArtifactRuntimeBytes = 2 * mebibyte
/** The largest license notices beside a renderer's output (`THIRD_PARTY_NOTICES.txt`), in bytes. */
export const maxArtifactNoticesBytes = 2 * mebibyte
/** The largest manifest the CLI imports, in bytes: room for every projection's bounded diagnostics and notices. */
export const maxArtifactManifestBytes = mebibyte
/**
 * The largest extraction document in an artifact, in bytes: the Engine's ceiling for a saved document
 * (`MAX_JSON_BYTES`, twice its 128 MiB extraction ceiling and 64 MiB more), which the CLI reads back.
 */
export const maxArtifactExtractionBytes = 320 * mebibyte
/** The largest verification document in an artifact, in bytes: what enforcing rules found is far smaller than its extraction. */
export const maxArtifactVerificationBytes = 32 * mebibyte

/**
 * The bounds of a definition's `inputs.conventions` (docs/contracts/conventions.md), as the built-ins check them
 * (`packages/extractors/conventions/src/constants.rs`): the most `fields` entries and the longest data key, tag, prefix
 * or suffix, in characters. The longest hook bounds only the schema's removed hooks, which it keeps so it stays
 * additive until they're removed before 1.0.
 */
export const maxConventionFields = 256
export const maxConventionHookLength = 4096
export const maxConventionNameLength = 128

// The extractor SDK contract's numbers (src/sdk.ts says what each is for every SDK).
/** A kibibyte, in bytes: the unit the SDK contract's limits are stated in. */
const kibibyte = 1024
/** The most warnings one extraction reports. */
export const sdkMaxWarnings = 20
/** The most named parts one basis may have; the Engine's `MAX_BASIS_PARTS`. */
export const sdkMaxBasisParts = 16
/** The longest basis part, in UTF-8 bytes; the Engine's `MAX_BASIS_PART_BYTES`. */
export const sdkMaxBasisPartBytes = 256
/** The largest request an SDK reads: an expanded `repository.scope` alone can run to many mebibytes. */
export const sdkMaxRequestBytes = 256 * mebibyte
/** What a tool may write to stdout by default. */
export const sdkDefaultStdout = 64 * mebibyte
/** The most a tool may write to stdout: the Engine's extraction ceiling. */
export const sdkMaxStdout = 128 * mebibyte
/** How much of the end of a tool's stderr is kept. */
export const sdkMaxStderr = 64 * kibibyte
/** The most of an extractor's error its entry point writes to stderr. */
export const sdkMaxErrorBytes = 16 * kibibyte

/**
 * The name of an environment variable a definition or prepare step passes through: a letter or underscore, then
 * letters, digits and underscores, optionally followed by a parenthesized suffix as in Windows' `ProgramFiles(x86)`.
 */
export const environmentVariableName = String.raw`^[A-Za-z_][A-Za-z0-9_]*(\([A-Za-z0-9_]+\))?$`
