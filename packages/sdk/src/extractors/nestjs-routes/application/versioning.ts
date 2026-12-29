// How an application versions its routes: what an `enableVersioning` call turns on.
import {versionsOf, type Versions} from '../controllers.ts'
import type {Call} from '../scan.ts'
import {asStr, type Expr, property, written} from '../syntax.ts'

/** How an application versions its routes. */
export interface Versioning {
  /** `URI`, `HEADER`, `MEDIA_TYPE` or `CUSTOM`, as `VersioningType` names them. */
  readonly kind: string
  /** A URI version's prefix: `v` unless `prefix` sets another, empty for `prefix: false`. */
  readonly prefix: string
  /** The `defaultVersion` a controller without a version of its own has. */
  readonly default: Versions | undefined
  /** The header (`HEADER`) or media type key (`MEDIA_TYPE`) that carries a request's version. */
  readonly carrier: string | undefined
}

/** Whether a route's version is a segment of its path. */
export function inPath(of: Versioning): boolean {
  return of.kind === 'URI'
}

/** The last name of a member written as `VersioningType.URI` or `RequestMethod.GET`. */
export function memberName(text: string): string {
  return text.slice(text.lastIndexOf('.') + 1)
}

/** The versioning types `VersioningType` names. */
const VERSIONING_TYPES: ReadonlySet<string> = new Set(['URI', 'HEADER', 'MEDIA_TYPE', 'CUSTOM'])

/** The versioning an `enableVersioning` call turns on (URI versioning without options), or why it can't be read. */
export function versioning(call: Call): {readonly read: Versioning} | {readonly unread: string} {
  const options = call.arguments[0]
  if (options === undefined) return {read: {kind: 'URI', prefix: 'v', default: undefined, carrier: undefined}}
  const type = property(options, 'type')
  const kind = 'found' in type && type.found?.kind === 'other' ? memberName(type.found.text) : undefined
  if (kind === undefined || !VERSIONING_TYPES.has(kind)) return {unread: 'the versioning type is computed'}
  const prefixed = property(options, 'prefix')
  let prefix: string
  if ('unknown' in prefixed) return {unread: 'the version prefix is computed'}
  else if (prefixed.found === undefined) prefix = 'v'
  else if (prefixed.found.kind === 'bool' && !prefixed.found.value) prefix = ''
  else if (prefixed.found.kind === 'str') prefix = prefixed.found.value
  else return {unread: 'the version prefix is computed'}
  const defaultVersion = property(options, 'defaultVersion')
  if ('unknown' in defaultVersion) return {unread: 'the default version is computed'}
  const versions = defaultVersion.found === undefined ? undefined : versionsOf(defaultVersion.found)
  return {read: {kind, prefix, default: versions, carrier: carrier(options)}}
}

/** The header or media type key that carries a request's version, as written when it isn't a string. */
function carrier(options: Expr): string | undefined {
  const text = (expr: Expr) => asStr(expr) ?? written(expr)
  const [header, key] = [property(options, 'header'), property(options, 'key')]
  if ('found' in header && header.found !== undefined) return text(header.found)
  else if ('found' in key && key.found !== undefined) return text(key.found)
  else if ('unknown' in header) return header.unknown
  else if ('unknown' in key) return key.unknown
  else return undefined
}
