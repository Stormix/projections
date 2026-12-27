// Shapes of the schemas the model reads: what a conditional only constrains, what a union is, and how records merge.
import {pascal as pascalWords} from './contract.mjs'

/**
 * The JSON value union (`extraction/v0#/$defs/json`): null, a boolean, a string, a number, an array or an object, an
 * exact number (`$defs/exactNumber`) among the objects.
 */
const jsonTypes = ['null', 'boolean', 'string', 'number', 'array', 'object']

/** An enum of strings. */
export function enumeration(values, location, description) {
  if (!values.every(value => typeof value === 'string')) throw new Error(`${location} is an enum of values other than strings`)
  return {kind: 'enum', values, description}
}

/**
 * A record's conditionals and `anyOf`s only constrain the fields it declares (`dirty` is false for a commit), so they
 * leave its type as it is.
 */
export function constrainsOnly(node, location) {
  const declared = new Set(Object.keys(node.properties))
  const constrains = branch =>
    !branch ||
    ((!branch.properties || Object.keys(branch.properties).every(field => declared.has(field))) &&
      Object.keys(branch).every(keyword => ['properties', 'required', 'not', 'type'].includes(keyword)))
  // An extraction refined by its domain schema (`then` is `database/v0`'s refinement): domainKinds models those.
  const refines = branch => branch?.if && /#\/\$defs\/refinement$/u.test(branch.then?.$ref ?? '')
  const branches = [node.if, node.then, node.else, ...(node.anyOf ?? []), ...(node.allOf ?? []).filter(branch => !refines(branch))]
  for (const branch of branches) {
    if (!constrains(branch)) {
      throw new Error(`${location} has a conditional or combination that adds to its type, which sdkgen doesn't map`)
    }
  }
}

/** A record a schema defines once and refers to (`api/v0`'s `$defs/typeRef`): its name, after its definition. */
export function definedRecord(target, node) {
  const definition = /#\/\$defs\/([^/]+)$/u.exec(target)?.[1]
  return definition && node.type === 'object' && node.properties ? pascalWords(definition) : undefined
}

/** `type`, a record, with the fields of `more`, which the schema at `location` adds to it, that it doesn't have. */
export function merged(type, more, location) {
  if (type.kind !== 'record' || more.kind !== 'record') throw new Error(`${location} adds to a record, but isn't one`)
  type.fields.push(...more.fields.filter(field => !type.fields.some(known => known.name === field.name)))
}

/** An `anyOf` of `branches`, resolved: string constants are an enum, the JSON value union any JSON value. */
export function union(branches, location, name, description) {
  if (branches.every(branch => typeof branch.const === 'string')) {
    return enumeration(
      branches.map(branch => branch.const),
      location,
      description,
    )
  }
  const types = new Set(branches.map(branch => branch.type))
  if (types.size === jsonTypes.length && jsonTypes.every(type => types.has(type))) return {kind: 'json', description}
  throw new Error(`${location} is an anyOf sdkgen doesn't map${name ? ` (for ${name})` : ''}`)
}
