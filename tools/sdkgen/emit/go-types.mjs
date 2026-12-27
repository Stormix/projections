// The Go SDK's protocol types (packages/extractors/sdk-go/extractor/protocol.go), from the intermediate model: the
// request and an extraction's items as structs with the names the SDK has always given them, documented from the
// schemas. Their methods, the Extraction a extractor builds and its enums' constants stay hand-written in other files.
// Written as gofmt writes it, which CI's gofmt check holds it to.
import {capitalized, commented, header} from '../contract.mjs'

/** The records the Go SDK declares from the model, in the file's order. */
const records = [
  'Request',
  'Projection',
  'Repository',
  'FileList',
  'GitObjects',
  'LinkFreeCopy',
  'Revision',
  'Capabilities',
  'GenerationSnapshot',
  'ExtractorCache',
  'ResultFile',
  'Entity',
  'Relationship',
  'Evidence',
  'Location',
  'LabelPart',
  'Volatile',
  'Tolerance',
  'Presentation',
]

/** Hand-written state a record embeds, which no JSON carries: the request's listing, subject checks and warnings. */
const embedded = {Request: 'requestState'}

/** Words Go writes in capitals. */
const initialisms = new Map([
  ['id', 'ID'],
  ['ids', 'IDs'],
  ['json', 'JSON'],
  ['url', 'URL'],
  ['api', 'API'],
])

/** Descriptions that start with a verb, which a Go comment follows the name with directly (`ID identifies …`). */
const verbs = new Set(['identifies', 'scales', 'names', 'marks', 'holds', 'says'])

/** A JSON field's Go name: `previousIds` is `PreviousIDs`. */
function fieldName(name) {
  return name
    .split(/(?=[A-Z])/u)
    .map(word => initialisms.get(word.toLowerCase()) ?? capitalized(word))
    .join('')
}

/** A Go documentation comment for `name`, from a schema description, as lines. */
function documented(name, description, indent) {
  if (!description) throw new Error(`${name} has no description in the schemas, which its Go documentation comes from`)
  const [first = ''] = description.split(' ')
  const lowered = `${description.slice(0, 1).toLowerCase()}${description.slice(1)}`
  const sentence = verbs.has(first.toLowerCase()) ? `${name} ${lowered}` : `${name} is ${lowered}`
  return commented(sentence.replace(/\.?$/u, '.'), `${indent}// `)
}

/** A type's Go spelling, `optional` when its field may be absent. */
function goType(type, optional) {
  switch (type.kind) {
    case 'string':
    case 'enum':
      return 'string'
    case 'boolean':
      return 'bool'
    case 'integer':
      return 'int'
    case 'number':
      return optional ? '*float64' : 'float64'
    case 'json':
      return 'any'
    case 'opaque':
      return 'map[string]any'
    case 'array':
      return `[]${goType(type.items, false)}`
    case 'map':
      return `map[string]${goType(type.values, false)}`
    case 'named':
      return optional && type.record ? `*${type.name}` : type.name
    default:
      throw new Error(`Go has no spelling for a ${type.kind}`)
  }
}

export function goTypes(model) {
  const isRecord = name => model.types.get(name)?.kind === 'record'
  const lines = [`// ${header.replace('contract.json', 'contract.json and the published schemas')}`, '', 'package extractor', '']
  for (const name of records) {
    const type = model.types.get(name)
    if (type?.kind !== 'record') throw new Error(`The model has no record ${name}`)
    lines.push(...documented(name, type.description, ''), `type ${name} struct {`)
    for (const field of type.fields) {
      const go = fieldName(field.name)
      const fieldType = field.type.kind === 'named' ? {...field.type, record: isRecord(field.type.name)} : field.type
      const tag = field.required ? field.name : `${field.name},omitempty`
      lines.push(...documented(go, field.description, '\t'), `\t${go} ${goType(fieldType, !field.required)} \`json:"${tag}"\``)
    }
    if (embedded[name]) lines.push('', `\t${embedded[name]}`)
    lines.push('}', '')
  }
  return {'packages/extractors/sdk-go/extractor/protocol.go': lines}
}
