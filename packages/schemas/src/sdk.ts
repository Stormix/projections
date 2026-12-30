// The extractor SDK contract: what every extractor SDK shares besides the published JSON Schemas. Its constants and
// limits, the codes a run's diagnostics carry, the shared protocol messages and the concept table's names per SDK,
// defined once. scripts/generate.mjs writes it as `fixtures/sdk/contract.json`, which a third-party SDK can read too,
// and tools/sdkgen generates each SDK's constants, messages and the concept table in docs/contracts/extractors.md from
// that file (docs/design/proposals/extractor-sdks.md). No TypeBox import, so readers load it without the schema builder.
import {
  sdkDefaultStdout,
  sdkMaxBasisPartBytes,
  sdkMaxBasisParts,
  sdkMaxErrorBytes,
  sdkMaxRequestBytes,
  sdkMaxStderr,
  sdkMaxStdout,
  sdkMaxWarnings,
} from './constants.js'
import {sdkConcepts} from './sdk-concepts.js'
import {sdkFamilies, sdkTiers} from './sdk-conformance.js'

/** A language an SDK of this repository is written in, as `.sdks/` and the emitters name it. */
export type SdkLanguage = 'typescript' | 'python' | 'rust' | 'go' | 'dotnet' | 'java' | 'swift' | 'elixir' | 'php' | 'ruby'

/** The SDKs, in the concept table's column order, each with the name its column shows. */
export const sdkLanguages: readonly {language: SdkLanguage; title: string}[] = [
  {language: 'typescript', title: 'TypeScript'},
  {language: 'python', title: 'Python'},
  {language: 'rust', title: 'Rust'},
  {language: 'go', title: 'Go'},
  {language: 'dotnet', title: 'C#'},
  {language: 'java', title: 'Java'},
  {language: 'swift', title: 'Swift'},
  {language: 'elixir', title: 'Elixir'},
  {language: 'php', title: 'PHP'},
  {language: 'ruby', title: 'Ruby'},
]

/** A size in bytes, written as a multiple of its unit in each language so a reader sees `64 * 1024 * 1024`. */
interface Bytes {
  bytes: number
}

/** One shared constant. Its `name` is camelCase; each SDK spells it in its own case (`MAX_WARNINGS`, `MaxWarnings`). */
export interface SdkConstant {
  name: string
  description: string
  /** A string, a whole number, or a size in bytes. */
  value: string | number | Bytes
}

/** A diagnostic code a failed run's diagnostic carries, which a reader of its result may match. */
export interface SdkCode {
  code: string
  description: string
}

/**
 * A shared message: the words every SDK says for the same protocol error. Its `template` holds `{placeholder}`s, each
 * filled by the SDK as `placeholders` describes (a value `quoted` as JSON, `described` as its kind, or `text` as
 * given), so the messages agree without each SDK copying them.
 */
export interface SdkMessage {
  name: string
  /** When an SDK says it: `the request is not JSON`. */
  when: string
  template: string
  placeholders: Readonly<Record<string, string>>
}

/** One SDK's cell of a concept: the names it declares (`Owner.member`, `name()`), or why it has none. */
export type SdkCell = readonly string[] | {gap: string}

/**
 * A shared concept and each SDK's names for it, the concept table in docs/contracts/extractors.md#sdk-consistency.
 * `constants` names shared constants instead of cells: each SDK's cell is their names in its case, unless `gaps` says
 * why an SDK doesn't offer them yet.
 */
export type SdkConcept =
  | {concept: string; cells: Readonly<Record<SdkLanguage, SdkCell>>}
  | {concept: string; constants: readonly string[]; gaps?: Readonly<Partial<Record<SdkLanguage, string>>>}

/** The constants and limits every SDK shares. */
export const sdkConstants: readonly SdkConstant[] = [
  {name: 'protocolVersion', description: "The extractor protocol's version, of requests and extractions.", value: 0},
  {
    name: 'defaultSchema',
    description: 'The domain schema an extraction declares unless it names another: the general one.',
    value: 'graph/v0',
  },
  {name: 'maxWarnings', description: 'The most warnings one extraction reports; the rest are dropped.', value: sdkMaxWarnings},
  {name: 'maxBasisParts', description: "The most named parts one generated value's basis may have.", value: sdkMaxBasisParts},
  {name: 'maxBasisPartBytes', description: 'The longest value of one basis part, in UTF-8 bytes.', value: sdkMaxBasisPartBytes},
  {
    name: 'maxRequestBytes',
    description:
      'The largest request an extractor reads. Most are a few kibibytes, but a scope whose globs match many files lists every one of them in `repository.scope`.',
    value: {bytes: sdkMaxRequestBytes},
  },
  {
    name: 'defaultStdout',
    description:
      "What a tool may write to stdout unless the definition's `execution.maxOutputBytes` raises it: what the extractor itself may write.",
    value: {bytes: sdkDefaultStdout},
  },
  {
    name: 'maxStdout',
    description: "The most a tool may write to stdout: the Engine's extraction limit, the most `execution.maxOutputBytes` may allow.",
    value: {bytes: sdkMaxStdout},
  },
  {
    name: 'maxStderr',
    description: "How much of a tool's stderr is kept: its end, as a build's warnings can run far longer.",
    value: {bytes: sdkMaxStderr},
  },
  {
    name: 'maxErrorBytes',
    description: "The most of an extractor's error its entry point writes to stderr, well inside the runner's 64 KiB bound.",
    value: {bytes: sdkMaxErrorBytes},
  },
]

/** The codes a failed run's diagnostic carries (docs/runner/execution.md). */
export const sdkCodes: readonly SdkCode[] = [
  {code: 'TRUST_REQUIRED', description: 'The extractor runs repository code, and the run is not trusted (`--trust`).'},
  {code: 'INVALID_DEFINITION', description: "The projection's definition is not valid."},
  {code: 'BUILD_OUTPUTS_UNAVAILABLE', description: 'Build outputs the definition declares are not there.'},
  {code: 'RUNNER_ERROR', description: 'Any other failure, an extractor that failed among them.'},
]

const value = 'the value, quoted as JSON'
const kind = 'the value described as its kind: null, a boolean, a number, a string, an array or an object'
const item =
  'an item: its label quoted as JSON (a relationship without one, its `from` and `to` quoted and joined by ` → `), then ` (source:line)` for its first evidence (` (source)` without a location), the way the Engine names it'

/** The shared protocol messages (packages/schemas/fixtures/sdk/protocol.json holds the SDKs to them). */
export const sdkMessages: readonly SdkMessage[] = [
  {
    name: 'noRequest',
    when: 'stdin is a terminal, so no runner sent a request',
    template:
      'No extractor request on stdin. Projections sends one when it runs this extractor (projections show -p <id> --trust); to run it by hand, pipe a request in',
    placeholders: {},
  },
  {
    name: 'requestNotJson',
    when: 'the request is not JSON',
    template: 'The extractor request on stdin is not JSON: {error}',
    placeholders: {error: "the parser's own message, as text"},
  },
  {
    name: 'requestNotObject',
    when: 'the request is JSON but not an object',
    template: 'The extractor request on stdin is not a JSON object',
    placeholders: {},
  },
  {
    name: 'requestProtocolVersion',
    when: 'the request speaks another protocol version',
    template:
      'The extractor request has protocolVersion {version}; this module speaks {protocolVersion}. Use the module of the Projections that runs the extractor',
    placeholders: {version: value, protocolVersion: 'the protocol version the SDK speaks'},
  },
  {
    name: 'requestNoProtocolVersion',
    when: 'the request has no protocol version',
    template:
      'The extractor request has no protocolVersion; this module speaks {protocolVersion}. Use the module of the Projections that runs the extractor',
    placeholders: {protocolVersion: 'the protocol version the SDK speaks'},
  },
  {
    name: 'noRoot',
    when: 'the request has no repository root to read files from',
    template: "This request has no repository.root, so the extractor can't read the examined revision",
    placeholders: {},
  },
  {
    name: 'fileListNotPaths',
    when: "the runner's listing of the revision's files is not a JSON array of strings",
    template: "The revision's file list {file} is not an array of paths",
    placeholders: {file: "the listing file's path, as text"},
  },
  {
    name: 'tokensNeedEstimator',
    when: "tokens were estimated with the definition's estimator, and the definition names none",
    template: '{function} needs the definition to name a token estimator: add "tokens": {"estimator": "1"} to it',
    placeholders: {function: "the SDK's name for estimating tokens with the definition's estimator"},
  },
  {
    name: 'itemsNotCollection',
    when: 'entities or relationships are neither a list nor a map keyed by ID',
    template: '{field} must be an array of objects, or an object of them keyed by ID, not {kind}',
    placeholders: {field: '`entities` or `relationships`', kind},
  },
  {
    name: 'itemNotObject',
    when: 'an item is not an object',
    template: '{field}[{key}] is {kind}, not an object',
    placeholders: {field: '`entities` or `relationships`', key: 'its index, or its key quoted as JSON', kind},
  },
  {
    name: 'itemKeyMismatch',
    when: 'an item keyed by ID has another ID of its own',
    template: "{field}[{key}] has the id {id}; give it its key's, or none",
    placeholders: {field: '`entities` or `relationships`', key: 'its key, quoted as JSON', id: value},
  },
  {
    name: 'itemNoId',
    when: 'an item in a list has no ID',
    template: '{field}[{index}] has no id',
    placeholders: {field: '`entities` or `relationships`', index: 'its index'},
  },
  {
    name: 'itemIdNotString',
    when: "an item's ID is not a nonempty string",
    template: "{item}'s id must be a nonempty string, not {id}",
    placeholders: {item: '`An entity` or `A relationship`', id: value},
  },
  {
    name: 'itemNeedsField',
    when: 'an item lacks a field its kind of item needs, or has one that is not a string',
    template: 'The {item} {id} needs {field}, a string',
    placeholders: {item: '`entity` or `relationship`', id: value, field: 'the field: `kind`, `label`, `from` or `to`'},
  },
  {
    name: 'duplicateId',
    when: 'two items share an ID',
    template: 'Two items have the id {id}: {first} and {second}; entities and relationships share one set of IDs',
    placeholders: {
      id: value,
      first: `the first, ${item}`,
      second: `the second, ${item}`,
    },
  },
  {
    name: 'schemaNotDomain',
    when: 'the extraction names something other than a domain schema',
    template: 'schema must name a domain schema, such as {defaultSchema}, not {schema}',
    placeholders: {defaultSchema: 'the default schema, quoted as JSON', schema: value},
  },
  {
    name: 'extractionUnknownField',
    when: 'the extraction has a field the protocol does not define',
    template: 'An extraction has no field {field}; besides its entities and relationships it may have {fields}',
    placeholders: {field: value, fields: 'its optional fields, comma-separated'},
  },
  {
    name: 'resultWrittenTwice',
    when: 'the extraction was written a second time',
    template: "{function} already wrote this extractor's extraction; call it once, with everything",
    placeholders: {function: "the SDK's name for writing the extraction"},
  },
  {
    name: 'resultTooLarge',
    when: "the extraction is larger than the request's `result.maxBytes`",
    template: 'The extraction is {bytes} bytes, more than the {maxBytes} the runner reads; raise execution.maxOutputBytes or extract less',
    placeholders: {bytes: "the extraction's size, in UTF-8 bytes", maxBytes: "the request's `result.maxBytes`"},
  },
  {
    name: 'anchorInvalid',
    when: 'a subject anchor is empty or not a path',
    template: 'An anchor of the subject is a nonempty project-relative path or glob, not {anchor}',
    placeholders: {anchor: value},
  },
  {
    name: 'anchorOutsideProject',
    when: 'a subject anchor leaves the project',
    template: "The anchor {anchor} isn't within the project; name it relative to the project",
    placeholders: {anchor: value},
  },
  {
    name: 'anchorOutsideScope',
    when: "a subject anchor is outside the definition's declared scope",
    template: "The anchor {anchor} is outside the declared scope ({scope}); declare it in the definition's scope",
    placeholders: {anchor: 'its repository-relative path, quoted as JSON', scope: 'the scope, comma-separated'},
  },
  {
    name: 'subjectAbsentWithItems',
    when: 'no subject anchor exists, and the extraction has items',
    template:
      "None of the extractor's subject exists at the revision ({missing}), but its extraction has items; return none when its subject is absent",
    placeholders: {missing: 'the missing anchors in byte order, comma-separated'},
  },
  {
    name: 'diagnosticNotObject',
    when: 'a warning or failure detail is neither a message nor an object with one',
    template: '{label} must be a string or an object with a message, not {kind}',
    placeholders: {label: '`A warning`, or the detail being checked', kind},
  },
  {
    name: 'diagnosticNeedsMessage',
    when: "a diagnostic's message is not a nonempty string",
    template: '{label} needs a message, a nonempty string, not {message}',
    placeholders: {label: '`A warning`, or the detail being checked', message: value},
  },
  {
    name: 'diagnosticFieldNotString',
    when: "a diagnostic's path or code is not a string",
    template: "{label}'s {field} must be a string, not {value}",
    placeholders: {label: '`A warning`, or the detail being checked', field: '`path` or `code`', value},
  },
  {
    name: 'diagnosticFieldNotPositive',
    when: "a diagnostic's line or column is not a whole number from 1",
    template: "{label}'s {field} must be a whole number from 1, not {value}",
    placeholders: {label: '`A warning`, or the detail being checked', field: '`line` or `column`', value},
  },
  {
    name: 'failNeedsSummary',
    when: "a failure's summary is not a nonempty string",
    template: '{function} needs a summary, a nonempty string, not {summary}',
    placeholders: {function: "the SDK's name for reporting a failure", summary: value},
  },
  {
    name: 'extractorFailed',
    when: 'an extractor ends with an error that says nothing, which its failure report names',
    template: 'The extractor failed',
    placeholders: {},
  },
  {
    name: 'stageMissing',
    when: "a pipeline puts a stage before, after or in place of one it doesn't have, or removes one it doesn't have",
    template: "the pipeline was to run a stage {place} `{name}`, which it doesn't have; its stages are {stages}",
    placeholders: {
      place: '`before`, `after`, `in place of` or `without`',
      name: "the stage's name",
      stages: "the pipeline's stages, in order, separated by `, `",
    },
  },
  {
    name: 'stageDuplicate',
    when: 'a pipeline has two stages with one name',
    template: 'the pipeline has two stages named `{name}`; its stages are {stages}',
    placeholders: {name: "the stages' name", stages: "the pipeline's stages, in order, separated by `, `"},
  },
  {
    name: 'extensionLostItem',
    when: "an extension's extraction lacks an item the built-in's has",
    template: 'The extension lost built-in item {id}',
    placeholders: {id: "the item's ID"},
  },
  {
    name: 'extensionChangedItem',
    when: "an extension's extraction has an item of the built-in's, changed",
    template: 'The extension changed built-in item {id}',
    placeholders: {id: "the item's ID"},
  },
  {
    name: 'extensionChangedSchema',
    when: "an extension's extraction has another schema than the built-in's",
    template: 'The extension changed the built-in schema',
    placeholders: {},
  },
  {
    name: 'extensionNotDeterministic',
    when: 'an extension draws another extraction when run again on the same input',
    template: 'The extension is not deterministic',
    placeholders: {},
  },
  {
    name: 'extensionAmbiguousPreviousId',
    when: 'an extraction the harness reads claims an ID it has as a previous ID, or entities and relationships claim one previous ID',
    template: 'Ambiguous previous ID {id}',
    placeholders: {id: value},
  },
  {
    name: 'wellFormedItemField',
    when: 'an item of an extraction the harness reads has a field the extraction schema does not define',
    template: 'Extraction is not well formed: {item} has no field {field}',
    placeholders: {
      item: 'the item as a JSON Pointer, such as `/entities/0`',
      field: "the field's name, as text: the first in code point order when it has several",
    },
  },
  {
    name: 'wellFormedNesting',
    when: 'an extraction the harness reads nests a value deeper than 50 levels, the document being level 0',
    template: 'Extraction JSON nesting exceeds 50 levels',
    placeholders: {},
  },
  {
    name: 'wellFormedNumber',
    when: 'an extraction the harness reads holds a number beyond the safe integers outside free-form data, where none is written exactly',
    template: 'Extraction is not well formed: {path} is a number beyond ±9007199254740991',
    placeholders: {path: 'the number as a JSON Pointer, such as `/entities/0/evidence/0/location/line`'},
  },
  {
    name: 'wellFormedDeclarations',
    when: "an extraction the harness reads has `volatile` or `presentation` declarations that aren't an array of objects",
    template: 'Extraction is not well formed: {path} must be an array of objects',
    placeholders: {path: '`/volatile` or `/presentation`'},
  },
  {
    name: 'wellFormedMissingInputCount',
    when: 'an extraction the harness reads names more than 256 missing inputs',
    template: 'Extraction is not well formed: /missingInputs names at most 256 paths, not {count}',
    placeholders: {count: 'how many it names'},
  },
  {
    name: 'wellFormedMissingInput',
    when: "a missing input of an extraction the harness reads isn't a nonblank string of at most 1024 Unicode scalar values without NUL",
    template: 'Extraction is not well formed: {path} must be a nonblank path of at most 1024 Unicode scalar values, without NUL',
    placeholders: {path: 'the first such entry, in input order, as a JSON Pointer, such as `/missingInputs/2`'},
  },
  {
    name: 'wellFormedMissingInputTwice',
    when: 'an extraction the harness reads names one missing input more than once',
    template: 'Extraction is not well formed: /missingInputs names {input} more than once',
    placeholders: {input: 'the first entry, in input order, that an earlier one already names, quoted as JSON'},
  },
  {
    name: 'numberNotFinite',
    when: 'a value to write as JSON holds a number JSON cannot hold',
    template: 'JSON numbers are finite, not {value}',
    placeholders: {value: '`NaN`, `Infinity` or `-Infinity`'},
  },
  {
    name: 'basisPartCount',
    when: 'a basis has no parts, or too many',
    template: 'A basis has 1 to {maxBasisParts} parts, not {count}',
    placeholders: {maxBasisParts: 'the most parts a basis may have', count: 'how many it has'},
  },
  {
    name: 'basisPartName',
    when: "a basis part's name is not a letter, then up to 63 letters, digits, `_` or `-`",
    template: 'Basis part {name}: a letter, then up to 63 letters, digits, _ or -',
    placeholders: {name: value},
  },
  {
    name: 'basisVerbatimPart',
    when: 'a basis part kept verbatim is not a nonempty string of at most the limit',
    template: 'Basis part {name} is kept verbatim, so it must be a nonempty string of at most {maxBasisPartBytes} bytes',
    placeholders: {name: 'its name, as text', maxBasisPartBytes: 'the longest a basis part may be, in bytes'},
  },
]

export {sdkConcepts} from './sdk-concepts.js'

export type {SdkFamily, SdkTier} from './sdk-conformance.js'
export {sdkFamilies, sdkTiers} from './sdk-conformance.js'

/** The contract as `fixtures/sdk/contract.json` holds it. */
export const sdkContract = {
  version: 0,
  description:
    "The extractor SDK contract: the constants, codes, shared messages and concept names every extractor SDK shares besides the published JSON Schemas. Generated from packages/schemas/src/sdk.ts; tools/sdkgen generates each SDK's constants and messages from it.",
  languages: sdkLanguages,
  constants: sdkConstants,
  codes: sdkCodes,
  messages: sdkMessages,
  concepts: sdkConcepts,
  tiers: sdkTiers,
  families: sdkFamilies,
}
