// The paths and versions a controller's or handler's decorators give.
import {asStr, type Expr, written} from '../syntax.ts'

/** A path argument: the paths it lists, or, when it isn't a string or an array of strings, the argument as written. */
export type Paths = {readonly listed: readonly string[]} | {readonly computed: string}

/** The paths a decorator's first argument gives: none (`@Get()`) or an empty array is the empty path. */
export function pathsOf(argument: Expr | undefined): Paths {
  if (argument === undefined) return {listed: ['']}
  else if (argument.kind === 'str') return {listed: [argument.value]}
  else if (argument.kind === 'array' && !argument.items.length) return {listed: ['']}
  else if (argument.kind === 'array' && argument.items.every(item => item.kind === 'str')) {
    return {listed: argument.items.map(item => asStr(item) ?? '')}
  } else return {computed: written(argument)}
}

/** One version a controller or handler declares: `VERSION_NEUTRAL` (served whatever version a request asks for), or a named one. */
export type Version = {readonly neutral: true} | {readonly named: string}

/** How `version` is recorded: its name, or `VERSION_NEUTRAL`. */
export function versionName(version: Version): string {
  return 'named' in version ? version.named : 'VERSION_NEUTRAL'
}

/**
 * The versions a `version` option or `@Version` gives, or, when they aren't strings and `VERSION_NEUTRAL`, the argument
 * as written.
 */
export type Versions = {readonly listed: readonly Version[]} | {readonly computed: string}

const neutral = (text: string) => text === 'VERSION_NEUTRAL' || text.endsWith('.VERSION_NEUTRAL')

/** The version `item` is, when it is a string or `VERSION_NEUTRAL`. */
function versionOf(item: Expr): Version | undefined {
  if (item.kind === 'str') return {named: item.value}
  else if (item.kind === 'other' && neutral(item.text)) return {neutral: true}
  else return undefined
}

/** The versions `argument` gives. */
export function versionsOf(argument: Expr): Versions {
  const items = argument.kind === 'array' ? argument.items : [argument]
  const listed = items.map(versionOf)
  if (listed.every(version => version !== undefined)) return {listed}
  else return {computed: written(argument)}
}
