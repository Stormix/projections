// The fields of the embedder's messages, each checked whole against its cap (parse.ts reads the messages).
import {rendererLimits} from '@githubnext/projections-renderer-sdk/protocol'
import {
  anchorMaxLength,
  requestIdMaxLength,
  themeColorKeys,
  themeTokenNameMaxLength,
  themeTokensMax,
  themeTokenValueMaxLength,
} from './constants.js'
import {
  annotationStates,
  type AnnotationState,
  type EmbeddingAnnotation,
  type EmbeddingThemeColorKey,
  type EmbeddingThemeColors,
} from './protocol.js'

/** A plain object: what a structured clone of an object literal is. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

export const isText = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max

/** Whether `record` has only `allowed` keys. */
export const only = (record: Record<string, unknown>, allowed: readonly string[]) => Object.keys(record).every(key => allowed.includes(key))

/** A request ID, when there is one: absent, or a short string. `undefined` when it is there and isn't one. */
export function requestId(value: unknown): {id?: string} | undefined {
  if (value === undefined) return {}
  return isText(value, requestIdMaxLength) ? {id: value} : undefined
}

const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= rendererLimits.annotationCount

const isState = (value: unknown): value is AnnotationState => annotationStates.some(state => state === value)

export function annotation(value: unknown): EmbeddingAnnotation | undefined {
  if (!isRecord(value) || !only(value, ['anchor', 'count', 'state', 'label'])) return undefined
  const {anchor, count, state, label} = value
  if (!isText(anchor, anchorMaxLength)) return undefined
  if (count !== undefined && !isCount(count)) return undefined
  if (state !== undefined && !isState(state)) return undefined
  if (label !== undefined && !isText(label, rendererLimits.annotationLabel)) return undefined
  return {
    anchor,
    ...(isCount(count) ? {count} : {}),
    ...(isState(state) ? {state} : {}),
    ...(label === undefined ? {} : {label}),
  }
}

/** Every item of `value` parsed by `item`, or `undefined` when it isn't a list of at most `max` that all parse. */
export function list<T>(value: unknown, max: number, item: (value: unknown) => T | undefined): T[] | undefined {
  if (!Array.isArray(value) || value.length > max) return undefined
  const parsed: T[] = []
  for (const entry of value) {
    const one = item(entry)
    if (one === undefined) return undefined
    parsed.push(one)
  }
  return parsed
}

/**
 * A `theme` message's colors: each a short string, keyed by one of the theme seed's color keys (`themeColorKeys`) and
 * nothing else.
 */
export function themeColors(value: unknown): EmbeddingThemeColors | undefined {
  if (!isRecord(value)) return undefined
  const known = (name: string): name is EmbeddingThemeColorKey => (themeColorKeys as readonly string[]).includes(name)
  const checked: [EmbeddingThemeColorKey, string][] = []
  for (const [name, color] of Object.entries(value)) {
    if (!known(name) || !isText(color, themeTokenValueMaxLength)) return undefined
    checked.push([name, color])
  }
  // As own properties, so no name reaches a prototype.
  return Object.fromEntries(checked)
}

/** A `theme` message's token map: at most `themeTokensMax` short string entries. Which names count is the theme's call. */
export function tokens(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined
  const entries = Object.entries(value)
  if (entries.length > themeTokensMax) return undefined
  const checked: [string, string][] = []
  for (const [name, token] of entries) {
    if (!isText(name, themeTokenNameMaxLength) || !isText(token, themeTokenValueMaxLength)) return undefined
    checked.push([name, token])
  }
  // As own properties, so no name (not even `__proto__`) reaches a prototype.
  return Object.fromEntries(checked)
}
