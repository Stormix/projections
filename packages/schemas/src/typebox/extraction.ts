import Type from 'typebox'
import {
  domainSchemas,
  labelFormats,
  maxEntities,
  maxMissingInputs,
  maxPathLength,
  maxPointerLength,
  maxRelationships,
  maxPresentationDeclarations,
  maxVolatileDeclarations,
  type ExactNumber,
  type Json,
  vocabularyNames,
} from '../constants.js'
import {annotated, Closed, define, Dictionary, NonBlank} from './support.js'

const document = 'extraction'
const safe = Number.MAX_SAFE_INTEGER
// An `ExactNumber`'s canonical text: an integer's exact digits, or a double in exponent form as ECMAScript's
// `toExponential()` writes it, so an integer and a double never share one.
const exactNumberPattern = '^-?(0|[1-9][0-9]*)$|^-?[1-9](\\.[0-9]*[1-9])?e[+-](0|[1-9][0-9]*)$'

/** A string that isn't empty or only whitespace, as IDs and kinds must be; the extraction schema's `$defs/text`. */
export const Text = define(document, 'text', NonBlank())
/**
 * A number within ±`Number.MAX_SAFE_INTEGER`, the extraction schema's `$defs/number`. JSON Schema can't say finite or
 * safe-integer; the engine rejects the rest.
 */
export const SafeNumber = define(document, 'number', Type.Number({minimum: -safe, maximum: safe}))
/**
 * A number past `SafeNumber`'s range, written exactly as its canonical text (see `ExactNumber`); the extraction schema's
 * `$defs/exactNumber`. The object is also valid as any other `JsonValue` object, so naming it accepts nothing new.
 */
export const ExactNumberSchema = define(
  document,
  'exactNumber',
  Type.Unsafe<ExactNumber>({
    description:
      'A number past ±(2^53 − 1), or an integer-valued double of that magnitude, written exactly: an integer as its ' +
      "exact decimal digits, a double in exponent form as ECMAScript's `toExponential()` writes it (`1e+308`, " +
      '`9.223372036854776e+18`). SDK output writers produce it; a real one-key object whose key is `~*exactNumber` is ' +
      'escaped with one more `~`. See "Reserved forms" in the extractions contract.',
    type: 'object',
    required: ['exactNumber'],
    additionalProperties: false,
    properties: {exactNumber: {type: 'string', pattern: exactNumberPattern}},
  }),
)
/** Any JSON value whose numbers are `SafeNumber`s or `ExactNumber`s, typed as `Json`; the extraction schema's `$defs/json`. */
export const JsonValue = define(
  document,
  'json',
  Type.Unsafe<Json>({
    anyOf: [
      {type: 'null'},
      {type: 'boolean'},
      {type: 'string'},
      {$ref: '#/$defs/number'},
      {$ref: '#/$defs/exactNumber'},
      {type: 'array', items: {$ref: '#/$defs/json'}},
      {type: 'object', additionalProperties: {$ref: '#/$defs/json'}},
    ],
  }),
)
/**
 * An open JSON object: an item's `data`, an extraction's `metadata`, a definition's `inputs` or a custom comparator's
 * `options`. Domain schemas type some of its fields per kind; the extraction schema's `$defs/data`.
 */
export const Data = define(document, 'data', Dictionary(JsonValue))
/** One of `domainSchemas`, an extraction's `schema`; the extraction schema's `$defs/domainSchema`. */
export const DomainSchemaName = define(document, 'domainSchema', Type.Enum([...domainSchemas]))
/** One of `vocabularyNames`, an entry of an extraction's `vocabularies`; the extraction schema's `$defs/vocabulary`. */
export const VocabularyName = define(document, 'vocabulary', Type.Enum([...vocabularyNames]))
/** An item's `confidence`, the `Confidence` type; the extraction schema's `$defs/confidence`. */
export const ConfidenceLevel = define(
  document,
  'confidence',
  Type.Enum(['authoritative', 'derived', 'inferred'], {
    description:
      'How an item is known: `authoritative`, read from the source of truth such as a compiler or a lockfile; `derived`, computed from authoritative facts; or `inferred`, a heuristic guess.',
  }),
)
/**
 * The distinct IDs an item had at earlier revisions, declaring identity continuity for comparators; the extraction
 * schema's `$defs/previousIds`. Several items may claim one previous ID, which declares a split.
 */
export const PreviousIds = define(document, 'previousIds', Type.Array(Text, {uniqueItems: true}))
const Position = Type.Integer({minimum: 1, maximum: safe})
/** The JSON Schema of `Evidence`, the extraction schema's `$defs/evidence`. */
export const EvidenceSchema = define(
  document,
  'evidence',
  Closed(
    {
      kind: annotated(Text, {description: 'What the source is, such as `file`.'}),
      source: annotated(Text, {description: 'The file or other source, relative to the project for a file.'}),
      location: Type.Optional(
        Closed(
          {
            line: annotated(Position, {description: 'The line, from 1.'}),
            column: Type.Optional(annotated(Position, {description: 'The column in the line, from 1.'})),
          },
          {description: 'The place in the source, when known.'},
        ),
      ),
    },
    {description: 'Where an item was found: a file and, optionally, a place in it.'},
  ),
)

const annotations = {
  data: Type.Optional(annotated(Data, {description: 'What the renderer shows, as JSON.'})),
  previousIds: Type.Optional(
    annotated(PreviousIds, {description: 'IDs the item had at earlier revisions, so a rename is not a removal and an addition.'}),
  ),
  evidence: Type.Optional(Type.Array(EvidenceSchema, {description: 'Where the item was found.'})),
  confidence: Type.Optional(annotated(ConfidenceLevel, {description: 'How the item is known.'})),
}
const itemId = annotated(Text, {description: 'Identifies the item across revisions; entities and relationships share one set of IDs.'})

/**
 * What a label or a part of one is, `code` or `text` (see `labelFormats`); the extraction schema's `$defs/labelFormat`.
 * "Format", not "font": the extraction says what the label is, and renderers choose how to set it.
 */
export const LabelFormatSchema = define(
  document,
  'labelFormat',
  Type.Enum([...labelFormats], {
    description:
      '`code`: an identifier, a path, a route, a package ID, set in the code font. `text`: words people wrote (a display name, a task name, a schedule), set in the UI font.',
  }),
)
/** One run of a label in one format; the extraction schema's `$defs/labelPart`. */
export const LabelPartSchema = define(
  document,
  'labelPart',
  Closed(
    {
      text: Type.String({minLength: 1, description: "The run's text; never empty."}),
      format: annotated(LabelFormatSchema, {description: 'What the run is.'}),
    },
    {description: 'One run of a label, in one format.'},
  ),
)

// A label's format is presentation: it never changes the item's content, so a comparison doesn't count a change of
// format alone. The engine checks what JSON Schema can't: that the parts join to the label.
const labelFormatting = {
  labelFormat: Type.Optional(
    annotated(LabelFormatSchema, {
      description:
        "What the whole label is, `code` or `text`. Absent: the default the item's kind has in a vocabulary the extraction declares, else `code`.",
    }),
  ),
  labelParts: Type.Optional(
    Type.Array(LabelPartSchema, {
      minItems: 1,
      description:
        'The label as runs of code and text, in order, for a label that mixes them, such as a route `GET /users` (text, then code). Their texts joined must equal `label`. Takes precedence over `labelFormat`.',
    }),
  ),
}

// The engine requires entity labels and allows empty ones; relationship labels are optional.
/** The JSON Schema of an `Entity`, the extraction schema's `$defs/entity`. */
export const EntitySchema = define(
  document,
  'entity',
  Closed(
    {
      id: itemId,
      kind: annotated(Text, {
        description: 'What the entity is, such as `package`, `service` or `flag`; renderers and comparators key on it.',
      }),
      label: Type.String({description: "The entity's name as people read it."}),
      ...labelFormatting,
      ...annotations,
    },
    {description: 'One thing an extraction describes.'},
  ),
)
/** The JSON Schema of a `Relationship`, the extraction schema's `$defs/relationship`: `labelParts` only with a `label`. */
export const RelationshipSchema = define(
  document,
  'relationship',
  Closed(
    {
      id: itemId,
      kind: annotated(Text, {description: 'What the link is, such as `depends-on` or `contains`.'}),
      from: annotated(Text, {description: 'The ID of the entity the link starts at.'}),
      to: annotated(Text, {description: 'The ID of the entity the link ends at.'}),
      label: Type.Optional(Type.String({description: "The link's name as people read it, if it has one."})),
      ...labelFormatting,
      ...annotations,
    },
    {description: 'A directed link between two entities, by their IDs.', dependentRequired: {labelParts: ['label']}},
  ),
)

const Pointer = Type.String({
  pattern: '^/data/([^~]|~[01])*$',
  maxLength: maxPointerLength,
})
const Bound = Type.Number({minimum: 0})
/**
 * The JSON Schema of a `Tolerance`, the extraction schema's `$defs/tolerance`: at least one bound, and `factor` only
 * with `spread`.
 */
export const ToleranceSchema = define(
  document,
  'tolerance',
  Closed(
    {
      absolute: Type.Optional(annotated(Bound, {description: 'Within when `|after − before| ≤ absolute`.'})),
      relative: Type.Optional(annotated(Bound, {description: 'Within when `|after − before| ≤ relative × max(|before|, |after|)`.'})),
      spread: Type.Optional(
        annotated(Pointer, {
          description:
            "A pointer under `/data/` into the same item naming the spread the extractor recorded, such as a standard deviation. Within when `|after − before| ≤ factor × √(spread_before² + spread_after²)`; a spread missing or not a finite nonnegative number on either side can't hold. Its `*` segments take the keys the path's `*` segments matched, in order.",
        }),
      ),
      factor: Type.Optional(annotated(Bound, {description: 'Scales the spread bound; defaults to 1. Requires `spread`.'})),
    },
    {
      description:
        'How much a numeric value may vary. Within when any declared bound holds; values that are not numbers on both sides are beyond.',
      anyOf: [{required: ['absolute']}, {required: ['relative']}, {required: ['spread']}],
      dependentRequired: {factor: ['spread']},
    },
  ),
)
/**
 * The JSON Schema of a `Volatile` declaration, the extraction schema's `$defs/volatile`: a `path` under `/data/`,
 * optionally with a `tolerance` or as a `generated` value with its `basis`, not both.
 */
export const VolatileSchema = define(
  document,
  'volatile',
  Closed(
    {
      collection: Type.Optional(Type.Enum(['entities', 'relationships'], {description: 'Defaults to `entities`.'})),
      kinds: Type.Optional(
        Type.Array(Text, {minItems: 1, uniqueItems: true, description: 'The kinds it applies to; absent for every kind.'}),
      ),
      path: annotated(Pointer, {
        description:
          'A JSON pointer under `/data/`, with RFC 6901 escapes; a `*` segment matches any object key or array index, so a key that is literally `*` cannot be addressed.',
      }),
      tolerance: Type.Optional(annotated(ToleranceSchema, {description: 'How much a number may vary; absent for any difference.'})),
      generated: Type.Optional(
        Type.Literal(true, {
          description:
            'A generated value, such as a summary a language model wrote: judged by its `basis`, not its wording. Requires `basis`; has no `tolerance`.',
        }),
      ),
      basis: Type.Optional(
        annotated(Pointer, {
          description:
            "A pointer under `/data/` into the same item naming the generated value's basis: an object of 1 to 16 named parts (`input`, `prompt`, `model`, ...), each a nonempty string of at most 256 bytes. Equal bases make any rewording expected variation; a changed part makes a change. Its `*` segments take the keys the path's `*` segments matched, in order, and it can't be volatile itself.",
        }),
      ),
    },
    {
      description:
        "Values that may vary between runs at one revision. Without a tolerance any difference is expected variation; with one, only numbers within it are; a generated value is judged by its basis. A pair's declarations from both sides combine, the tighter winning.",
      dependentRequired: {generated: ['basis'], basis: ['generated']},
      if: {required: ['generated']},
      then: {not: {required: ['tolerance']}},
    },
  ),
)

/**
 * The JSON Schema of a `Presentation` declaration, the extraction schema's `$defs/presentation`: a whole top-level
 * `data` field the extractor owns and supplies in its ecosystem's own idiom for presentation, beside the structured
 * fields a comparison judges, optionally for some kinds of one collection (decision 0074).
 */
export const PresentationSchema = define(
  document,
  'presentation',
  Closed(
    {
      collection: Type.Optional(Type.Enum(['entities', 'relationships'], {description: 'Defaults to `entities`.'})),
      kinds: Type.Optional(
        Type.Array(Text, {minItems: 1, uniqueItems: true, description: 'The kinds it applies to; absent for every kind.'}),
      ),
      field: annotated(Text, {
        description:
          "A top-level `data` key, whole: not a pointer. A field the extraction's schema defines for these kinds is the schema's to declare, and a field can't also be volatile, a generated value's basis or a tolerance's spread.",
      }),
    },
    {
      description:
        "A `data` field the extractor supplies in its ecosystem's own idiom specifically for presentation, such as a declaration as its language writes it, which would be exhausting to model as structured data. " +
        "The item's structured fields stay what a comparison judges, so a difference in it on a matched item is never a change when it is presentation for both versions, each marked by the schema or declared by its own extraction. " +
        'Its value is still shown, validated, part of the digest and checked by reruns. ' +
        'Put facts in structured fields and keep presentation for display concerns; when unsure, model it as structured data.',
    },
  ),
)

/**
 * The JSON Schema of an `Extraction`, the root of the published `extraction/v0.json`: at most 250,000 entities, 500,000
 * relationships, 256 `volatile` declarations and 256 `presentation` declarations. Structure only; the engine also checks the domain schema's and
 * vocabularies' rules, endpoints and identity.
 */
export const ExtractionSchema = define(
  document,
  undefined,
  Closed(
    {
      protocolVersion: Type.Literal(0, {description: "The extractor protocol's version."}),
      schema: annotated(DomainSchemaName, {description: 'The domain schema the extraction follows, such as `graph/v0`.'}),
      vocabularies: Type.Optional(
        Type.Array(VocabularyName, {
          description:
            'Vocabularies the extraction follows: typed conventions over its schema, such as `dependency-injection/v0` over `architecture/v0`. The engine checks their rules too.',
          uniqueItems: true,
        }),
      ),
      entities: Type.Array(EntitySchema, {
        maxItems: maxEntities,
        description:
          "The extraction's entities: as many as its definition's `execution.maxEntities` allows (50,000 by default), at most 250,000.",
      }),
      relationships: Type.Array(RelationshipSchema, {
        maxItems: maxRelationships,
        description: "The extraction's relationships: directed links between its entities, by their IDs.",
      }),
      volatile: Type.Optional(
        Type.Array(VolatileSchema, {
          maxItems: maxVolatileDeclarations,
          description:
            'Data that may vary between runs at the same revision, such as durations or measurements, and how much. Part of the digest.',
        }),
      ),
      presentation: Type.Optional(
        Type.Array(PresentationSchema, {
          maxItems: maxPresentationDeclarations,
          description:
            "Data fields the extractor owns and supplies in its ecosystem's own idiom for presentation, beside the structured fields a comparison judges: a difference in one is never a change when it is presentation for both versions of an item. A schema declares its own fields' presentation in its data rules. Part of the digest.",
        }),
      ),
      missingInputs: Type.Optional(
        Type.Array(NonBlank({maxLength: maxPathLength}), {
          maxItems: maxMissingInputs,
          uniqueItems: true,
          description:
            "Declared inputs (repository-relative files, folders or globs) that don't exist at the examined revision. The extraction describes the revision without them, so a comparison shows their contents as added or removed, with a notice. Part of the digest.",
        }),
      ),
      presence: Type.Optional(
        Type.Union([Type.Literal('present'), Type.Literal('absent')], {
          description:
            'Whether what the projection describes (its subject: a workflow, a manifest, a schema file) exists at the examined revision. ' +
            "`present`: it does, though it may be empty. `absent`: it doesn't (for example a workflow the revision predates), so the " +
            'extraction has no entities or relationships and `missingInputs` names what is missing. Omitted: not reported, which is ' +
            'unknown, never present; v1 will require it. Part of the digest when written.',
        }),
      ),
      metadata: Type.Optional(annotated(Data, {description: 'Data about the extraction as a whole.'})),
      correspondence: Type.Optional(
        Dictionary(Type.Array(Text, {minItems: 1, uniqueItems: true}), {
          propertyNames: {minLength: 1},
          description:
            "The identity claims the projection's `correspondence` makes, by item ID, which the runner writes when it applies it: each key an item of the extraction, and each claim one of that item's `previousIds`. " +
            "Comparators match these claims before the item's other `previousIds`, so a claim the projection configures wins over one the extractor wrote. Extractors don't write it. Not part of the digest, like `previousIds`.",
        }),
      ),
    },
    {
      description: 'One aspect of the code at one revision, as produced by an extractor on stdout.',
      if: {properties: {presence: {const: 'absent'}}, required: ['presence']},
      then: {
        properties: {entities: {maxItems: 0}, relationships: {maxItems: 0}, missingInputs: {minItems: 1}},
        required: ['missingInputs'],
      },
    },
  ),
)
