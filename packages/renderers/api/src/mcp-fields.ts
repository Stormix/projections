// What a modified MCP declaration changed besides its parameters and description, each as a line of prose with its old
// and new value: its title, size, annotations and output, its parameters' descriptions (nested ones by path), and what
// its schemas say beyond their types (their residue).
import type {Entity} from '@githubnext/projections-schemas'
import {isExactNumber, unescapeReserved} from '@githubnext/projections-renderer-sdk/presentation'
import {maxSchemaDepth} from './constants.js'
import {isRecord, parametersOf, text, type ChangedItem} from './mcp.js'

/** A field a declaration's definition has besides its name, parameters, description and tokens, which the view says. */
interface Field {
  name: string
  read: (entity: Entity) => string | undefined
}

const attributesOf = (entity: Entity): string[] => {
  const contract = entity.data?.contract
  return isRecord(contract) && Array.isArray(contract.attributes)
    ? contract.attributes.filter((item): item is string => typeof item === 'string')
    : []
}

const returnsOf = (entity: Entity): string | undefined => {
  const contract = entity.data?.contract
  const signature = isRecord(contract) && Array.isArray(contract.signatures) ? contract.signatures[0] : undefined
  return isRecord(signature) && isRecord(signature.returns) ? text(signature.returns.text) : undefined
}

/** What a tool returns, when it declares structured output: content blocks are what every tool returns. */
const outputOf = (entity: Entity): string | undefined => {
  const returns = returnsOf(entity)
  return entity.kind === 'tool' && returns !== 'content' ? returns : undefined
}

const code = (value: string | undefined): string | undefined => (value === undefined ? undefined : `\`${value}\``)

/**
 * A value as stable JSON: object keys sorted, so a reordering isn't a change; an exact number as its number
 * (`9223372036854775807`), and a real object escaped because it looks like one as its document wrote it.
 */
function stable(value: unknown): string {
  if (isExactNumber(value)) return value.exactNumber
  const plain = unescapeReserved(value)
  if (Array.isArray(plain)) return `[${plain.map(stable).join(',')}]`
  if (isRecord(plain)) {
    const keys = Object.keys(plain).toSorted()
    return `{${keys.map(key => `${JSON.stringify(key)}:${stable(plain[key])}`).join(',')}}`
  }
  return plain === undefined ? 'null' : JSON.stringify(plain)
}

/**
 * A declaration's annotations, each `name: value`: a tool's, as its contract's attributes, and a resource's or
 * template's (`audience`, `priority`, `lastModified`), as listed.
 */
function annotationsOf(entity: Entity): string[] {
  if (entity.kind === 'tool') return attributesOf(entity)
  const annotations = entity.data?.annotations
  if (!isRecord(annotations)) return []
  return Object.keys(annotations)
    .toSorted()
    .map(name => `${name}: ${stable(annotations[name])}`)
}

/** The fields a definition change states beside its parameters and description, each a line of prose. */
const fields: Field[] = [
  {name: 'Title', read: entity => code(text(entity.data?.title))},
  {name: 'Name', read: entity => (entity.kind === 'resource' || entity.kind === 'resource-template' ? code(entity.label) : undefined)},
  {name: 'Output', read: entity => code(outputOf(entity))},
  {name: 'Size', read: entity => (typeof entity.data?.size === 'number' ? `${entity.data.size} bytes` : undefined)},
  {
    name: 'Annotations',
    read: entity => {
      const annotations = annotationsOf(entity)
      return annotations.length ? annotations.map(annotation => `\`${annotation}\``).join(', ') : undefined
    },
  },
]

/** The words for a field that a revision doesn't have. */
const none = 'none'

/** A line of prose saying a field's old and new value, when they differ. */
function changedLine(key: string, name: string, was: string | undefined, now: string | undefined): ChangedItem[] {
  if (was === now) return []
  return [{key, label: `${name}: ${now ?? none}`, was: `${name}: ${was ?? none}`, change: 'modified'}]
}

/**
 * Each field a change moved, as a line of prose (`Title: \`Note index\``) with what it said before: the fields the
 * view has no column for, so a modified declaration states every change it made.
 */
export function fieldChanges(before: Entity, after: Entity): ChangedItem[] {
  return fields.flatMap(field => changedLine(field.name, field.name, field.read(before), field.read(after)))
}

/**
 * Each description in a property's schema, by its path (`filter`, `filter.tags`, `filter.tags[]`, `filter.anyOf[0]`):
 * the property's own and its nested properties', items' and alternatives', so a description changed deep inside an
 * input is said where it is.
 */
function schemaDescriptions(schema: unknown, path: string, described: Map<string, string>, depth = 0): void {
  if (!isRecord(schema) || depth > maxSchemaDepth) return
  const description = text(schema.description)
  if (description) described.set(path, description)
  if (isRecord(schema.properties)) {
    for (const [name, property] of Object.entries(schema.properties)) {
      schemaDescriptions(property, `${path}.${name}`, described, depth + 1)
    }
  }
  const items = Array.isArray(schema.items) ? schema.items : [schema.items]
  for (const item of items) schemaDescriptions(item, `${path}[]`, described, depth + 1)
  for (const keyword of ['anyOf', 'oneOf', 'allOf']) {
    const branches = schema[keyword]
    if (!Array.isArray(branches)) continue
    for (const [index, branch] of branches.entries()) {
      schemaDescriptions(branch, `${path}.${keyword}[${index}]`, described, depth + 1)
    }
  }
}

/** Each description in a tool's output schema, by its path from `output` (`output.result`). */
function outputDescriptions(entity: Entity): Map<string, string> {
  const described = new Map<string, string>()
  if (entity.kind === 'tool') schemaDescriptions(entity.data?.outputSchema, 'output', described)
  return described
}

/** Each parameter's description, by path: a tool's input schema properties' (nested ones too), or a prompt's arguments'. */
function parameterDescriptions(entity: Entity): Map<string, string> {
  const described = new Map<string, string>()
  const properties = isRecord(entity.data?.inputSchema) ? entity.data.inputSchema.properties : undefined
  if (isRecord(properties)) {
    for (const [name, schema] of Object.entries(properties)) schemaDescriptions(schema, name, described)
  }
  if (Array.isArray(entity.data?.arguments)) {
    for (const argument of entity.data.arguments) {
      const description = isRecord(argument) ? text(argument.description) : undefined
      if (isRecord(argument) && typeof argument.name === 'string' && description) described.set(argument.name, description)
    }
  }
  return described
}

/** A tool's schema residue (`contract.native.inputResidue`, `outputResidue`): what no parameter or type shows. */
function residueOf(entity: Entity, field: 'inputResidue' | 'outputResidue'): unknown {
  const contract = entity.data?.contract
  return isRecord(contract) && isRecord(contract.native) ? contract.native[field] : undefined
}

/** A residue's JSON as code, or none when it says nothing. */
const residueText = (value: unknown): string | undefined => (typeof value === 'string' && value !== '{}' ? `\`${value}\`` : undefined)

/**
 * What else a change moved that neither its parameters nor its fields show, each old and new: a kept parameter's
 * description, and what its schemas say beyond their types (`additionalProperties`, a nested constraint), so a modified
 * declaration never reads as changed without saying how.
 */
export function detailChanges(before: Entity, after: Entity): ChangedItem[] {
  const was = parameterDescriptions(before)
  const now = parameterDescriptions(after)
  const kept = parametersOf(after).filter(parameter => parametersOf(before).some(old => old.name === parameter.name))
  const within = (path: string) => kept.some(({name}) => path === name || path.startsWith(`${name}.`) || path.startsWith(`${name}[]`))
  const paths = [...new Set([...was.keys(), ...now.keys()])].filter(within)
  const descriptions = paths.flatMap(path => changedLine(`description:${path}`, `\`${path}\``, was.get(path), now.get(path)))
  const [oldOutput, newOutput] = [outputDescriptions(before), outputDescriptions(after)]
  const outputs = [...new Set([...oldOutput.keys(), ...newOutput.keys()])].flatMap(path =>
    changedLine(`description:${path}`, `\`${path}\``, oldOutput.get(path), newOutput.get(path)),
  )
  const oldInput = residueOf(before, 'inputResidue')
  const newInput = residueOf(after, 'inputResidue')
  const schema = changedLine(
    'input-schema',
    'Input schema',
    residueText(isRecord(oldInput) ? oldInput.schema : undefined),
    residueText(isRecord(newInput) ? newInput.schema : undefined),
  )
  const properties = kept.flatMap(({name}) => {
    const old = isRecord(oldInput) && isRecord(oldInput.properties) ? oldInput.properties[name] : undefined
    const current = isRecord(newInput) && isRecord(newInput.properties) ? newInput.properties[name] : undefined
    return changedLine(`input-schema:${name}`, `\`${name}\` schema`, residueText(old), residueText(current))
  })
  const output = changedLine(
    'output-schema',
    'Output schema',
    residueText(residueOf(before, 'outputResidue')),
    residueText(residueOf(after, 'outputResidue')),
  )
  return [...descriptions, ...outputs, ...schema, ...properties, ...output]
}
