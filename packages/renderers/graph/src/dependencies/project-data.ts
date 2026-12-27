import type {Entity} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {fieldLines, type FieldLine} from '@githubnext/projections-renderer-kit'
import {isRootEntity} from './kinds.js'
import {importNamesKey} from './import-names.js'

/**
 * A root's fields its card already says or that aren't about it: where it is, that it is a workspace member, its own
 * `version`, the card's detail line (`shownVersionOf`), and the names its dependents import it under, its subtitle
 * (`importNote`).
 */
const said = ['path', 'workspaceMember', 'version', importNamesKey]

/**
 * What changed about a workspace member or project itself, as the diff's value-change lines on its card: the
 * toolchain its manifest or lockfile pins (Bundler's `ruby` and `bundler`, Go's `go` and `toolchain`, a package's
 * `engines`, Elixir's `elixir`), its platforms, tools and the like, each the old value struck through before the new
 * one. Its own version, like a package's, is the card's detail and status, not a line.
 */
export function rootChanges(row: EntityChange<Entity>, presentation?: ReadonlySet<string>): FieldLine[] | undefined {
  const entity = row.after ?? row.before
  if (!entity || !isRootEntity(entity)) return undefined
  const lines = fieldLines(row, {exclude: said, ...(presentation ? {presentation} : {})})
  return lines.length ? lines : undefined
}
