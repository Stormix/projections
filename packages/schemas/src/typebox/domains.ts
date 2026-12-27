import Type, {type TSchema} from 'typebox'
import {domainSchemas, vocabularyNames, type DomainSchema, type Vocabulary} from '../constants.js'
import {
  dataRules,
  domainDescriptions,
  vocabularies,
  type DataRule,
  type FieldRule,
  type KindLabelFormats,
  type PrimitiveType,
  type Shape,
  type VocabularyDefinition,
} from '../domains.js'
import {ExtractionSchema, Text} from './extraction.js'
import {annotated, define} from './support.js'

/** The published document name of a domain schema: `database/v0` is `database` (`/schemas/database/v0.json`). */
export const domainDocument = (schema: DomainSchema) => schema.replace(/\/v\d+$/u, '')
/** The published document name of a vocabulary: `vocabularies/dependency-injection` for `dependency-injection/v0`. */
export const vocabularyDocument = (vocabulary: Vocabulary) => `vocabularies/${vocabulary.replace(/\/v\d+$/u, '')}`

// As the engine checks them: numbers are any finite JSON number.
const primitiveSchemas: Record<PrimitiveType, () => object> = {
  text: () => Text,
  string: () => ({type: 'string'}),
  number: () => ({type: 'number'}),
  nonnegative: () => ({type: 'number', minimum: 0}),
  boolean: () => ({type: 'boolean'}),
  'nullable-string': () => ({type: ['string', 'null']}),
  strings: () => ({type: 'array', items: {type: 'string'}}),
  object: () => ({type: 'object'}),
}

// A named record is defined once in its schema's document; every use refers to it.
const records = new Map<string, TSchema>()

/** The JSON Schema of a shape, in the document of `schema`. */
function shapeSchema(shape: Shape, schema: DomainSchema): TSchema {
  switch (shape.type) {
    case 'enum':
      return {enum: [...shape.values]}
    case 'array':
      return {type: 'array', items: shapeSchema(shape.items, schema)}
    case 'record': {
      const key = `${schema}#${shape.name}`
      let record = records.get(key)
      if (!record) {
        record = define(domainDocument(schema), shape.name, Type.Unsafe({description: shape.about, ...fieldsSchema(shape.fields, schema)}))
        records.set(key, record)
      }
      return record
    }
    case 'text':
    case 'string':
    case 'number':
    case 'nonnegative':
    case 'boolean':
    case 'nullable-string':
    case 'strings':
    case 'object':
      break
  }
  return primitiveSchemas[shape.type]()
}

/** A closed object of typed fields. */
function fieldsSchema(fields: Readonly<Record<string, FieldRule>>, schema: DomainSchema) {
  const required = Object.entries(fields).flatMap(([name, field]) => (field.required ? [name] : []))
  return {
    type: 'object',
    additionalProperties: false,
    ...(required.length ? {required} : {}),
    properties: Object.fromEntries(
      Object.entries(fields).map(([name, field]) => [
        name,
        annotated(shapeSchema(field as Shape, schema), {description: field.description}),
      ]),
    ),
  }
}

/** How a published schema marks a presentation field (decision 0074). */
const presentationNote = 'Presentation: a difference in it is never a change.'

/** What one rule requires of an item's `data`. */
function dataSchema(rule: DataRule) {
  const required = Object.entries(rule.fields).flatMap(([name, field]) => (field.required ? [name] : []))
  const data = {
    type: 'object',
    ...(required.length ? {required} : {}),
    properties: Object.fromEntries(
      Object.entries(rule.fields).map(([name, field]) => [
        name,
        annotated(shapeSchema(field as Shape, rule.schema), {
          description: field.presentation ? `${field.description} ${presentationNote}` : field.description,
        }),
      ]),
    ),
  }
  const item = {type: 'object', ...(required.length ? {required: ['data']} : {}), properties: {data}}
  return rule.kinds ? {if: {type: 'object', required: ['kind'], properties: {kind: {enum: [...rule.kinds]}}}, then: item} : item
}

/**
 * The label format a vocabulary declares for some kinds, as a `default` annotation on `labelFormat`: what an item of
 * those kinds without its own `labelFormat` or `labelParts` is. One per format, its kinds in declaration order.
 */
function labelFormatDefaults(formats: Readonly<Record<string, string>> | undefined): object[] {
  const kindsOf = new Map<string, string[]>()
  for (const [kind, format] of Object.entries(formats ?? {})) kindsOf.set(format, [...(kindsOf.get(format) ?? []), kind])
  return [...kindsOf].map(([format, kinds]) => ({
    if: {type: 'object', required: ['kind'], properties: {kind: {enum: kinds}}},
    then: {
      type: 'object',
      properties: {labelFormat: {default: format, description: `The vocabulary declares these kinds' labels \`${format}\`.`}},
    },
  }))
}

/** Whether `found` has a value for each of `keys`. */
const hasEvery = <K extends string, V>(found: Partial<Record<K, V>>, keys: readonly K[]): found is Record<K, V> =>
  keys.every(key => found[key] !== undefined)

/** An object with a value for each of `keys`, in their order: a key `value` misses fails here, not where it is read. */
function byKey<K extends string, V>(keys: readonly K[], value: (key: K) => V): Record<K, V> {
  const found: Partial<Record<K, V>> = {}
  for (const key of keys) found[key] = value(key)
  if (!hasEvery(found, keys)) throw new Error(`No value for ${keys.filter(key => found[key] === undefined).join(', ')}`)
  return found
}

function itemsSchema(rules: DataRule[], defaults: object[]) {
  const parts = [...rules.map(dataSchema), ...defaults]
  const [only, ...others] = parts
  return {type: 'array', items: only && !others.length ? only : {type: 'object', allOf: parts}}
}

function refinementOf(rules: DataRule[], schema: object, description: string, labelFormats?: KindLabelFormats) {
  const of = (collection: DataRule['collection']) => rules.filter(rule => rule.collection === collection)
  const properties: Record<string, object> = {schema}
  for (const collection of ['entities', 'relationships'] as const) {
    const defaults = labelFormatDefaults(labelFormats?.[collection])
    if (of(collection).length || defaults.length) properties[collection] = itemsSchema(of(collection), defaults)
  }
  return Type.Unsafe({description, type: 'object', properties})
}

const rules = dataRules as readonly DataRule[]

/** What each domain schema adds to the envelope, as its document's `refinement` definition. */
export const domainRefinements: Record<DomainSchema, TSchema> = byKey(domainSchemas, schema =>
  define(
    domainDocument(schema),
    'refinement',
    refinementOf(
      rules.filter(rule => rule.schema === schema && !rule.vocabulary),
      {const: schema},
      `What \`${schema}\` adds to the extraction envelope.`,
    ),
  ),
)

/** The label formats a vocabulary declares for its kinds (`VocabularyDefinition.labelFormats`). */
function vocabularyLabelFormats(vocabulary: Vocabulary): KindLabelFormats | undefined {
  const definition: VocabularyDefinition = vocabularies[vocabulary]
  return definition.labelFormats
}

/** What each vocabulary adds to an extraction that declares it, including the schemas it applies to. */
export const vocabularyRefinements: Record<Vocabulary, TSchema> = byKey(vocabularyNames, vocabulary =>
  define(
    vocabularyDocument(vocabulary),
    'refinement',
    refinementOf(
      rules.filter(rule => rule.vocabulary === vocabulary),
      {enum: [...vocabularies[vocabulary].schemas]},
      `What \`${vocabulary}\` adds to an extraction that declares it.`,
      vocabularyLabelFormats(vocabulary),
    ),
  ),
)

/**
 * The relationship kinds each vocabulary names (`VocabularyDefinition.relationshipKinds`), as its document's
 * `relationshipKind` definition: one `const` per kind, its `title` the label renderers draw where they must tell kinds
 * apart, and its `description` what the kind means. An annotation: it restricts no extraction.
 */
export const vocabularyRelationshipKinds = Object.fromEntries(
  vocabularyNames.flatMap(vocabulary => {
    const definition: VocabularyDefinition = vocabularies[vocabulary]
    const kinds = Object.entries(definition.relationshipKinds ?? {})
    if (!kinds.length) return []
    return [
      [
        vocabulary,
        define(
          vocabularyDocument(vocabulary),
          'relationshipKind',
          Type.Unsafe({
            description: `A relationship kind \`${vocabulary}\` names: its label (\`title\`), as renderers draw it where two cards are joined by more than one kind, and its meaning.`,
            anyOf: kinds.map(([kind, {label, description}]) => ({const: kind, title: label, description})),
          }),
        ),
      ],
    ]
  }),
) as Partial<Record<Vocabulary, TSchema>>

/** Each domain schema's document: the extraction envelope with its schema's refinement. */
export const domainSchemaDocuments = [
  ...domainSchemas.map(schema => ({
    name: domainDocument(schema),
    title: `Projections domain schema ${schema}`,
    schema: define(
      domainDocument(schema),
      undefined,
      Type.Unsafe({description: domainDescriptions[schema], allOf: [ExtractionSchema, domainRefinements[schema]]}),
    ),
  })),
  ...vocabularyNames.map(vocabulary => ({
    name: vocabularyDocument(vocabulary),
    title: `Projections vocabulary ${vocabulary}`,
    schema: define(
      vocabularyDocument(vocabulary),
      undefined,
      Type.Unsafe({
        description: `${vocabularies[vocabulary].description} Defined in ${vocabularies[vocabulary].document}.`,
        allOf: [
          ExtractionSchema,
          {type: 'object', required: ['vocabularies'], properties: {vocabularies: {contains: {const: vocabulary}}}},
          vocabularyRefinements[vocabulary],
        ],
      }),
    ),
  })),
]

// The envelope applies the refinement of the schema an extraction names, and of each vocabulary it declares,
// so validating against the extraction schema alone checks every rule the engine's table does.
Object.assign(ExtractionSchema, {
  allOf: [
    ...domainSchemas.map(schema => ({
      if: {required: ['schema'], properties: {schema: {const: schema}}},
      then: domainRefinements[schema],
    })),
    ...vocabularyNames.map(vocabulary => ({
      if: {required: ['vocabularies'], properties: {vocabularies: {contains: {const: vocabulary}}}},
      then: vocabularyRefinements[vocabulary],
    })),
  ],
})
