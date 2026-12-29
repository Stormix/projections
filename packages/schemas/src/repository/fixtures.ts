// Schemas for test data formats that are this repository's own: what its tests and stories read. Each is internal
// and unversioned.
import Type from 'typebox'
import {schemaUrl} from '../constants.js'
import {Closed, Dictionary} from '../typebox/support.js'

const Text = Type.String({minLength: 1, pattern: '\\S'})
const published = (name: string, pointer = '') => Type.Unsafe({$ref: `${schemaUrl(name)}${pointer}`})

/** `packages/host/vscode-ui/fixtures/themes/*.json`: a VS Code theme's webview variables, captured for the stories. */
export const VscodeThemeSchema = Closed({
  id: Type.String({pattern: '^[a-z0-9][a-z0-9-]*$'}),
  name: Text,
  setting: Text,
  kind: Type.Enum(['light', 'dark', 'hc-light', 'hc-dark']),
  source: Text,
  bodyClasses: Type.Array(Type.String({pattern: '^vscode-[a-z-]+$'}), {minItems: 1}),
  themeKind: Type.String({pattern: '^vscode-[a-z-]+$'}),
  variables: Dictionary(Type.String(), {propertyNames: {pattern: '^--vscode-'}, minProperties: 1}),
})

/** A built-in extractor's end-to-end case's repository, or its two (packages/extractors/<id>/tests/cases/<case>/). */
const CaseRepository = Type.String({minLength: 1, description: "A path relative to the case's directory, inside the extractor's tests/."})

/**
 * `packages/extractors/<id>/tests/cases/<case>/case.yaml`: a built-in extractor's end-to-end case, which
 * tools/scripts/extractor-cases.mjs runs through the CLI (packages/extractors/README.md#end-to-end-cases).
 */
export const ExtractorCaseSchema = Closed({
  description: Text,
  requires: Type.Optional(
    Type.Array(Type.String({pattern: '^(go|python|java|dotnet|node)(\\s*>=\\s*[0-9]+(\\.[0-9]+)*)?$'}), {
      description: 'The toolchains it needs, each alone or with its oldest version (go>=1.24).',
    }),
  ),
  trust: Type.Optional(Type.Boolean({description: 'Run it with --trust.'})),
  inputs: Type.Optional(published('definition', '#/properties/inputs')),
  execution: Type.Optional(published('definition', '#/properties/execution')),
  repository: Type.Optional(Type.Union([CaseRepository, Closed({before: CaseRepository, after: CaseRepository})])),
  expected: Type.Optional(Type.Union([Closed({extraction: Text}), Closed({before: Text, after: Text})])),
})

/** `packages/extractors/<id>/tests/cases/<case>/expected[-<side>]-failure.json`: the failure a case expects. */
export const ExtractorCaseFailureSchema = Closed({code: Text, summary: Type.String(), first: Type.Optional(Type.String())})

/** `packages/extractors/<id>/tests/cases/<case>/expected[-<side>]-warnings.json`: the warnings a case expects. */
export const ExtractorCaseWarningsSchema = Type.Array(Type.String(), {minItems: 1})

/** `examples/extractors/*\/test/cases.json`: each fixture a sample extractor runs on, with the definition inputs. */
export const ExampleCasesSchema = Type.Array(
  Closed({name: Type.String({pattern: '^[a-z0-9][a-z0-9-]*$'}), inputs: published('definition', '#/properties/inputs')}),
  {minItems: 1},
)

const Digest = Type.String({pattern: '^sha256:[0-9a-f]{64}$'})

/**
 * `packages/comparators/rules/tests/golden/*.json`: an original comparator's verdict on every case, which the rules
 * port must reproduce (packages/comparators/rules/tests/common/mod.rs): its comparison, its error code, or `sameAs`
 * an earlier case; `"baseline": "rules"` marks the rules' own comparison where no original recorded one.
 */
export const ComparatorGoldenSchema = Closed({
  comparator: Type.String({pattern: '^[a-z0-9][a-z0-9-]*$'}),
  original: Text,
  cases: Type.Array(
    Type.Union([
      Closed({case: Text, input: Digest, baseline: Type.Optional(Type.Literal('rules')), comparison: published('comparison')}),
      Closed({case: Text, input: Digest, baseline: Type.Optional(Type.Literal('rules')), error: Type.String({pattern: '^[a-z][a-z-]*$'})}),
      Closed({case: Text, input: Digest, sameAs: Text}),
    ]),
  ),
})

const Id = Type.String({pattern: '^[a-z0-9][a-z0-9-]*$'})
const ErrorCode = Type.String({pattern: '^[a-z][a-z-]*$', description: 'The diagnostic code the engine must fail with.'})

/**
 * `packages/schemas/fixtures/conformance.json`: the corpus the native and Wasm engines must agree on. Its inputs are
 * deliberately loose, since many are invalid on purpose.
 */
export const ConformanceSchema = Closed({
  version: Type.Literal(0),
  cases: Type.Array(
    Closed({
      id: Id,
      request: Type.Object(
        {
          version: Type.Literal(0),
          operation: Type.Enum([
            'decode',
            'normalize',
            'canonicalize',
            'digest',
            'pair',
            'presence',
            'vary',
            'review',
            'validate-comparison',
            'validate-revision',
          ]),
        },
        {description: "An engine request; the other fields are the operation's."},
      ),
      expectError: Type.Optional(ErrorCode),
      expectedErrorPath: Type.Optional(Type.String()),
      expectedCanonical: Type.Optional(Type.String()),
      expectedResult: Type.Optional(Type.Unknown()),
    }),
  ),
  comparisons: Type.Array(
    Closed({
      id: Id,
      before: Type.Object({}),
      after: Type.Object({}),
      expectError: Type.Optional(ErrorCode),
      expected: Type.Optional(published('comparison')),
    }),
  ),
})

const NoticeDocument = Type.Object(
  {projection: Type.Object({id: Id}), extraction: Type.Object({}), provenance: Type.Object({revision: Type.Object({})})},
  {description: "An extraction document, cut to what notices read: the projection's ID, the extraction and its revision."},
)

/**
 * `packages/engine/tests/fixtures/diagnostics.json`: what the engine answered to each request of its diagnostics corpus
 * (`packages/engine/tests/diagnostics.rs`), by case ID: a valid extraction's digest, or each diagnostic's code, JSON
 * Pointer path and message.
 */
export const DiagnosticsSnapshotSchema = Dictionary(
  Type.Union([
    Type.String({pattern: '^[0-9a-f]{64}$', description: 'A valid extraction: its digest.'}),
    Type.Array(Type.Array(Type.String(), {minItems: 3, maxItems: 3}), {
      minItems: 1,
      description: 'Each diagnostic: code, path and message.',
    }),
  ]),
)

/**
 * `packages/schemas/fixtures/missing-input-notices.json`: the notices for declared inputs a revision lacks, and where
 * what the projection describes exists, which the CLI (`artifact::missing_input_notices`) and the Inspector
 * (`notices.ts`, with `presenceChange` from this package) must word and infer alike. A comparison expects its
 * `presence` change and `notices`; one extraction its `presence` and `notice`, or `null` for none.
 */
export const MissingInputNoticesSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  comparisons: Type.Array(
    Closed({
      id: Id,
      before: NoticeDocument,
      after: NoticeDocument,
      presence: Type.Enum(['added', 'removed', 'absent', 'present', 'unknown']),
      notices: Type.Array(Text),
    }),
    {minItems: 1},
  ),
  extractions: Type.Array(
    Closed({
      id: Id,
      document: NoticeDocument,
      presence: Type.Enum(['absent', 'present', 'unknown']),
      notice: Type.Union([Text, Type.Null()]),
    }),
    {minItems: 1},
  ),
})

/**
 * `packages/schemas/fixtures/no-changes-wording.json`: what a comparison without changes says, from the projection's
 * title and declared noun (`presentation.noun`), which the renderer SDK (`noChangesWords`) and the CLI
 * (`render::no_changes_words`) must word alike. Each case expects its `heading`, `detail` and `sentence`.
 */
export const NoChangesWordingSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  cases: Type.Array(
    Closed({
      id: Id,
      projection: Closed({title: Text, noun: Type.Optional(published('definition', '#/$defs/projectionNoun'))}),
      heading: Text,
      detail: Text,
      sentence: Text,
    }),
    {minItems: 1},
  ),
})

const AttributionSide = Type.Object(
  {provenance: Type.Object({extractor: Type.Object({version: Text})})},
  {description: "An extraction document, cut to what attribution reads: its provenance's extractor and configuration record."},
)

/**
 * `packages/schemas/fixtures/attribution-notices.json`: whether what produced a comparison's two extractions differs
 * besides the code, which the engine (`attribute`) derives, and which the CLI (`artifact::attribution_notices`) and the
 * hosts (`attributionNotices` in `@githubnext/projections-host`) must word alike. Each case expects its `attribution`
 * and the `lead` and `note` it says for `reviewable` changes, `null` for none.
 */
export const AttributionNoticesSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  cases: Type.Array(
    Closed({
      id: Id,
      description: Text,
      before: AttributionSide,
      after: AttributionSide,
      reviewable: Type.Integer({minimum: 0}),
      attribution: published('comparison-document', '#/$defs/attribution'),
      lead: Type.Union([Text, Type.Null()]),
      note: Type.Union([Text, Type.Null()]),
    }),
    {minItems: 1},
  ),
})

const EstimatorVersion = Type.String({pattern: '^[0-9]+$'})

const Milli = Type.Integer({minimum: 0})
const TokenCosts = Closed({lengths: Type.Array(Milli, {minItems: 1}), beyond: Milli})
const CodePoint = Type.String({pattern: '^[0-9A-F]{4,6}$'})

/**
 * `packages/tokens/weights/<version>.json`: a token estimator version's weight table, which
 * tools/scripts/tokens/calibrate.py writes and the crate checks as it reads (packages/tokens/src/weights.rs).
 */
export const TokenWeightsSchema = Closed({
  estimator: EstimatorVersion,
  pretokenizer: Type.Integer({minimum: 1}),
  default: Text,
  scripts: Type.Array(Type.String({pattern: '^[a-z][a-z-]*$'}), {minItems: 1, uniqueItems: true}),
  classes: Type.Array(
    Type.Unsafe<[string, string, string]>({
      type: 'array',
      prefixItems: [CodePoint, CodePoint, {type: 'string', pattern: '^[a-z][a-z-]*$'}],
      items: false,
      minItems: 3,
    }),
  ),
  common: Type.String({pattern: '^([A-Za-z]+( [A-Za-z]+)*)?$'}),
  families: Dictionary(
    Closed({
      description: Text,
      range: Type.Optional(Closed({low: Milli, high: Milli})),
      spans: Type.Optional(Type.Array(Text, {minItems: 1})),
      tables: Dictionary(TokenCosts),
    }),
    {minProperties: 1},
  ),
})

/** `tools/scripts/tokens/synthetic.json`: the token calibration's synthetic paragraphs, by class. */
export const TokenCorpusSchema = Closed({
  description: Text,
  cjk: Type.Array(Text, {minItems: 1}),
  multilingual: Type.Array(Text, {minItems: 1}),
  emoji: Type.Array(Text, {minItems: 1}),
})

/**
 * `packages/schemas/fixtures/token-estimates.json`: the token estimator's shared cases. The Rust crate
 * (packages/tokens) writes each case's answer, which every port must give: `expected` (and the pre-tokenizer's
 * `pieces` for a short text) or an `error`. A version never changes, so neither do its cases' answers.
 */
export const TokenEstimatesSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  cases: Type.Array(
    Type.Union([
      Closed({
        id: Id,
        text: Type.String(),
        estimator: EstimatorVersion,
        family: Type.Optional(Type.String({minLength: 1})),
        expected: Closed({
          estimate: Type.Integer({minimum: 0}),
          low: Type.Integer({minimum: 0}),
          high: Type.Integer({minimum: 0}),
          estimator: EstimatorVersion,
          family: Type.String({minLength: 1}),
        }),
        pieces: Type.Optional(
          Type.Array(
            Type.Unsafe<[string, [string, number][]]>({
              type: 'array',
              prefixItems: [
                {type: 'string', minLength: 1},
                {
                  type: 'array',
                  items: {
                    type: 'array',
                    prefixItems: [
                      {type: 'string', pattern: '^[a-z-]+$'},
                      {type: 'integer', minimum: 1},
                    ],
                    items: false,
                    minItems: 2,
                  },
                },
              ],
              items: false,
              minItems: 2,
            }),
          ),
        ),
      }),
      Closed({
        id: Id,
        text: Type.String(),
        estimator: Type.String({minLength: 1}),
        family: Type.Optional(Type.String({minLength: 1})),
        error: Text,
      }),
    ]),
    {minItems: 1},
  ),
})

/**
 * `packages/schemas/fixtures/sdk/protocol.json`: the cases the Python and Node extractor helpers must agree on, and
 * the Go and Rust extractor SDKs run as far as they apply.
 * Each reads `stdin` (deliberately any JSON, valid requests or not) or `stdinText`, with `files` written to a fresh
 * `repository.root`, then reads `accessors`, calls the request's methods in `checks` (each `[name, argument]`), reports
 * the `warnings` listed, and calls result() with `result` or fail() with `fail` (`[summary, first?]`), and expects
 * `expected` (the checks' values without a `result`), the failure report on stdout (`report`), an `error` or a message
 * starting with `errorStartsWith`. A case's `generations` are the generation store's entries (`path`, `basis`, `value`)
 * its request replays.
 */
export const ExtractorHelpersSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  cases: Type.Array(
    Type.Intersect(
      [
        Type.Object({id: Id}),
        Type.Union([
          Type.Object({stdin: Type.Unknown()}, {required: ['stdin']}),
          Type.Object({stdinText: Type.String()}, {required: ['stdinText']}),
        ]),
        Type.Union([
          Type.Object({accessors: Type.Array(Type.String({pattern: '^[a-zA-Z][a-zA-Z0-9]*$'}), {minItems: 1})}),
          Type.Object({result: Type.Unknown()}, {required: ['result']}),
          Type.Object({fail: Type.Array(Type.Unknown(), {minItems: 1, maxItems: 2})}, {required: ['fail']}),
          Type.Object(
            {
              checks: Type.Array(
                // A pair, as JSON Schema 2020-12 writes one: the method's name and its argument.
                Type.Unsafe<[string, unknown]>({
                  type: 'array',
                  prefixItems: [{type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9]*$'}, {}],
                  items: false,
                  minItems: 2,
                }),
                {minItems: 1},
              ),
            },
            {required: ['checks']},
          ),
        ]),
        Type.Object({files: Type.Optional(Type.Array(Type.String({minLength: 1}), {minItems: 1}))}),
        Type.Object({warnings: Type.Optional(Type.Array(Type.Unknown(), {minItems: 1}))}),
        Type.Object({
          generations: Type.Optional(
            Type.Array(Closed({path: Type.String({minLength: 1}), basis: Text, value: Type.Unknown()}), {minItems: 1}),
          ),
        }),
        Type.Union([
          Type.Object({expected: Type.Unknown()}, {required: ['expected']}),
          Type.Object({report: Type.Unknown()}, {required: ['report']}),
          Type.Object({error: Text}),
          Type.Object({errorStartsWith: Text}),
        ]),
      ],
      {unevaluatedProperties: false},
    ),
    {minItems: 1},
  ),
})

const Camel = Type.String({pattern: '^[a-z][a-zA-Z0-9]*$'})
const Kebab = Type.String({pattern: '^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$'})
const Language = Type.Enum(['typescript', 'python', 'rust', 'go', 'dotnet', 'java', 'swift', 'elixir', 'php', 'ruby'])
const Cell = Type.Union([Type.Array(Type.String({minLength: 1}), {minItems: 1}), Closed({gap: Text})])

/**
 * `packages/schemas/fixtures/sdk/contract.json`: the extractor SDK contract (src/sdk.ts), the constants, codes, shared
 * messages and concept names every SDK shares besides the published schemas, which tools/sdkgen generates them from.
 */
export const SdkContractSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  languages: Type.Array(Closed({language: Language, title: Text}), {minItems: 1}),
  constants: Type.Array(
    Closed({
      name: Camel,
      description: Text,
      value: Type.Union([Type.String({minLength: 1}), Type.Integer({minimum: 0}), Closed({bytes: Type.Integer({minimum: 1})})]),
    }),
  ),
  codes: Type.Array(Closed({code: Type.String({pattern: '^[A-Z][A-Z_]*$'}), description: Text})),
  messages: Type.Array(
    Closed({name: Camel, when: Text, template: Text, placeholders: Dictionary(Text, {propertyNames: {pattern: '^[a-zA-Z]+$'}})}),
  ),
  concepts: Type.Array(
    Type.Union([
      Closed({
        concept: Text,
        cells: Closed({
          typescript: Cell,
          python: Cell,
          rust: Cell,
          go: Cell,
          dotnet: Cell,
          java: Cell,
          swift: Cell,
          elixir: Cell,
          php: Cell,
          ruby: Cell,
        }),
      }),
      Closed({
        concept: Text,
        constants: Type.Array(Camel, {minItems: 1}),
        gaps: Type.Optional(
          Closed({
            typescript: Type.Optional(Text),
            python: Type.Optional(Text),
            rust: Type.Optional(Text),
            go: Type.Optional(Text),
            dotnet: Type.Optional(Text),
            java: Type.Optional(Text),
            swift: Type.Optional(Text),
            elixir: Type.Optional(Text),
            php: Type.Optional(Text),
            ruby: Type.Optional(Text),
          }),
        ),
      }),
    ]),
  ),
  tiers: Type.Array(Closed({name: Kebab, description: Text, required: Type.Boolean()}), {minItems: 1}),
  families: Type.Array(
    Closed({name: Kebab, tier: Kebab, description: Text, cases: Type.Optional(Type.String({pattern: '^[a-z0-9/-]+\\.json$'}))}),
    {minItems: 1},
  ),
})

/**
 * `packages/schemas/fixtures/sdk/round-trip.json`: the conformance suite's round-trip family, a request or an extraction
 * using every property, which an SDK decodes into its types and encodes unchanged.
 */
export const SdkRoundTripSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  cases: Type.Array(Closed({id: Id, message: Type.Enum(['request', 'extraction']), value: Type.Record(Type.String(), Type.Unknown())}), {
    minItems: 1,
  }),
})

/**
 * `packages/schemas/fixtures/sdk/gaps.json`: per SDK, each conformance case it doesn't run (`<family>/<case>`) and why.
 * `ceiling` is how many there are: a gap can only be removed, lowering it.
 */
export const SdkGapsSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  ceiling: Type.Integer({minimum: 0}),
  gaps: Closed({
    typescript: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    python: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    rust: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    go: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    dotnet: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    java: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    swift: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    elixir: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    php: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
    ruby: Type.Optional(Dictionary(Text, {propertyNames: {pattern: '^[a-z-]+/[a-z0-9-]+$'}})),
  }),
})

/**
 * `packages/schemas/fixtures/sdk/<family>.json` for the families whose cases have no shape of their own here
 * (composition, preservation, failures): each case has an `id`, what it gives, and an `expected` value or an `error`,
 * as the family's `description` says.
 */
export const SdkCasesSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  cases: Type.Array(Type.Object({id: Id}, {additionalProperties: true}), {minItems: 1}),
})

/**
 * `packages/schemas/fixtures/pep440-versions.json`: PEP 440 versions, whose changes the CLI's sweep
 * (`sweep::versions::version_only`) takes as only moving versions and the dependencies renderer (`compareVersions` and
 * `versionBump`) orders alike. `order` runs from oldest to newest; each change expects its `direction` and `bump`.
 */
export const Pep440VersionsSchema = Closed({
  version: Type.Literal(0),
  description: Text,
  order: Type.Array(Text, {minItems: 2}),
  changes: Type.Array(
    Closed({
      id: Id,
      before: Text,
      after: Text,
      direction: Type.Enum(['upgraded', 'downgraded']),
      bump: Type.Enum(['major', 'minor', 'patch', 'prerelease']),
    }),
    {minItems: 1},
  ),
})
