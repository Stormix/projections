// The built-in's inputs, read once from the definition (`options`) into the typed `Options` a composition is built
// from: the only module that reads `inputs`, so each stage gets its part when it's created, never while it runs.
import type {Json} from '@githubnext/projections-sdk/extractor'
import {RoutesFailure} from './failure.ts'
import {trimmed} from './scan.ts'
import {trimSlashes} from './text.ts'

/**
 * The built-in's inputs: the files stage takes the sources, the applications stage the global prefix. The default
 * discovers the sources and reads each application's prefix from its code.
 */
export interface Options {
  /**
   * `inputs.sources` (a single selection as a list of one), as written: the files, folders and globs to read, at least
   * one; `undefined` discovers them.
   */
  readonly sources?: readonly string[] | undefined
  /**
   * `inputs.globalPrefix` as written: the global prefix every application has in place of its code's, none for `""` or
   * `/` (`globalPrefix`); `undefined` reads each application's from its code.
   */
  readonly globalPrefix?: string | undefined
}

/** A definition, as `options` reads it: its `inputs`. */
export interface Definition {
  readonly inputs?: Readonly<Record<string, Json>> | undefined
}

/** The failure of an `inputs.sources` that isn't a list of files, folders and globs, for `message`. */
function invalidSources(message: string): RoutesFailure {
  return new RoutesFailure("inputs.sources isn't a list of sources: name each file, folder or glob, relative to the project", {message})
}

/** `source`, one of `inputs.sources`, checked: a nonempty string without NULs. */
function source(value: Json): string {
  if (typeof value !== 'string') throw invalidSources('inputs.sources must be a nonempty string')
  if (!trimmed(value) || value.includes('\0')) throw invalidSources('inputs.sources must be a nonempty string without NULs')
  return value
}

/** `inputs.sources`, as written: a string or an array of strings. */
function sourcesOf(value: Json | undefined): string[] | undefined {
  if (value === undefined) return undefined
  else if (typeof value === 'string') return [value]
  else if (!Array.isArray(value)) throw invalidSources('inputs.sources must be an array')
  const items: readonly Json[] = value
  return items.map(source)
}

/**
 * The built-in's inputs, read from `definition`, failing as the built-in does on an invalid one: the sources, then the
 * global prefix.
 */
export function options(definition: Definition): Options {
  const inputs = definition.inputs ?? {}
  const sources = sourcesOf(inputs.sources)
  if (sources) checkSources(sources)
  const prefix = inputs.globalPrefix
  if (prefix !== undefined && prefix !== null && typeof prefix !== 'string') {
    throw new RoutesFailure(
      "inputs.globalPrefix isn't a string: set it to the prefix every route has, or leave it out to read it from the code",
      {message: 'inputs.globalPrefix must be a string'},
    )
  }
  return {sources, globalPrefix: prefix ?? undefined}
}

/**
 * Fails unless `sources` names at least one file, folder or glob, each a nonempty string without NULs, as
 * `inputs.sources` must (a single selection as a list of one). The files stage checks them so too.
 */
export function checkSources(sources: readonly string[]): void {
  for (const each of sources) source(each)
  if (!sources.length) {
    throw new RoutesFailure(
      'inputs.sources names nothing: name at least one file, folder or glob, or leave it out to find the controllers',
      {message: 'inputs.sources must name at least one file, folder or glob'},
    )
  }
}

/**
 * The global prefix `prefix` sets in place of the code's, as `inputs.globalPrefix` does: `undefined` without one, `null`
 * for none (`""` or slashes alone), else the prefix.
 */
export function globalPrefix(prefix: string | undefined): string | null | undefined {
  if (prefix === undefined) return undefined
  else return trimSlashes(prefix) ? prefix : null
}
