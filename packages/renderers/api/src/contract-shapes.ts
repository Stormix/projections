// The api/v0 contract's structured values (packages/schemas/schemas/api/v0.json), and guards that tell a value is one,
// so a change to it can be read fact by fact rather than drawn as JSON.
import {isExactNumber} from '@githubnext/projections-renderer-sdk/presentation'

/** One member of a union type (api/v0 `constituent`). */
export interface Constituent {
  text: string
  primitive?: string
}

/** A type where values flow (api/v0 `typeRef`): its text, and its union constituents when the extractor resolves them. */
export interface TypeRef {
  text: string
  union?: Constituent[]
}

/** A parameter (api/v0 `parameter`). */
export interface Parameter {
  name: string
  type: TypeRef
  optional: boolean
  variadic: boolean
  passing: string
  default?: string
  attributes?: string[]
}

/** A generic parameter (api/v0 `typeParameter`). */
export interface TypeParameter {
  name: string
  constraints: string[]
  default?: string
  type?: string
}

/** One way to call or construct a declaration (api/v0 `signature`). */
export interface Signature {
  parameters: Parameter[]
  returns: TypeRef
  returnAttributes?: string[]
  typeParameters?: TypeParameter[]
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
export const isStrings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')
const optionalString = (value: unknown) => value === undefined || typeof value === 'string'
const optionalStrings = (value: unknown) => value === undefined || isStrings(value)
const isConstituent = (value: unknown) => isRecord(value) && typeof value.text === 'string' && optionalString(value.primitive)

export function isTypeRef(value: unknown): value is TypeRef {
  if (!isRecord(value) || typeof value.text !== 'string') return false
  return value.union === undefined || (Array.isArray(value.union) && value.union.every(isConstituent))
}

export function isParameter(value: unknown): value is Parameter {
  if (!isRecord(value) || typeof value.name !== 'string' || !isTypeRef(value.type)) return false
  const flags = [value.optional, value.variadic].every(flag => typeof flag === 'boolean')
  return flags && typeof value.passing === 'string' && optionalString(value.default) && optionalStrings(value.attributes)
}

export function isTypeParameter(value: unknown): value is TypeParameter {
  if (!isRecord(value) || typeof value.name !== 'string' || !isStrings(value.constraints)) return false
  return optionalString(value.default) && optionalString(value.type)
}

export function isSignature(value: unknown): value is Signature {
  if (!isRecord(value) || !Array.isArray(value.parameters) || !value.parameters.every(isParameter)) return false
  if (!isTypeRef(value.returns) || !optionalStrings(value.returnAttributes)) return false
  return listOf(value.typeParameters, isTypeParameter) !== undefined
}

/** A contract list's items, none when it is absent (api/v0 treats those alike), or nothing when an item isn't one. */
export function listOf<T>(value: unknown, is: (item: unknown) => item is T): T[] | undefined {
  if (value === undefined) return []
  return Array.isArray(value) && value.every(is) ? value : undefined
}

/** A supertype as code writes it (`extends Base`, `implements Shape`), or nothing when it isn't one. */
function supertypeText(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.relation !== 'string' || typeof value.type !== 'string') return undefined
  return `${value.relation} ${value.type}`
}

/** Supertypes as code writes them, or nothing when one isn't a supertype (api/v0 `supertype`). */
export function supertypesOf(value: unknown): string[] | undefined {
  const texts = listOf(value, (item): item is unknown => supertypeText(item) !== undefined)
  return texts?.flatMap(item => supertypeText(item) ?? [])
}

/**
 * Whether a changed value reads as itself (a scalar, an exact number among them, or a list of strings), so it can be
 * shown rather than summarized.
 */
export function readableValue(value: unknown): boolean {
  return value === undefined || value === null || typeof value !== 'object' || isExactNumber(value) || isStrings(value)
}
