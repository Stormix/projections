// A major release replaces the schema versions before it (decision 0093), so it can't ship while the removal ledger for
// that major (packages/schemas/removed-in-v<major>.json) still lists fields those schemas have yet to drop.
import {arrayOf, isString, parseJson, shape} from './guards.ts'
import {lineOf, type VersionProblem} from './release.ts'
import {readText} from './repo.ts'

/** The first release major that replaces schema versions: 1.0.0 replaces the v0 schemas. */
const firstReplacingMajor = 1

const isLedger = shape({removals: arrayOf(shape({schema: isString, pointer: isString, replacement: isString}))})

/** The removal ledger a release of `major` must have emptied. */
export const removalLedger = (major: number) => `packages/schemas/removed-in-v${major}.json`

/**
 * The major `version` starts (`1` for `1.0.0` and `1.0.0-beta.1`), or undefined when it isn't a major's first release:
 * `1.1.0`, `1.0.1` and `2.3.4` start none.
 */
function startedMajor(version: string): number | undefined {
  const major = Number(/^(\d+)\.0\.0(?:-[0-9A-Za-z.-]+)?$/u.exec(version)?.[1])
  return Number.isInteger(major) ? major : undefined
}

/** Each removal still pending in the ledger for the major `version` starts, as a problem at its entry; none otherwise. */
export function pendingRemovals(root: string, version: string): VersionProblem[] {
  const major = startedMajor(version)
  if (major === undefined || major < firstReplacingMajor) return []
  const file = removalLedger(major)
  const text = readText(root, file)
  if (text === undefined) return []
  const {removals} = parseJson(text, isLedger, file)
  // Each entry's own `"pointer":` key, in order, so entries that share a pointer each get their own line.
  const pointerKeys = [...text.matchAll(/"pointer"\s*:/gu)].map(match => match.index)
  return removals.map((entry, position) => {
    const index = pointerKeys[position] ?? -1
    return {
      file,
      ...(index < 0 ? {} : {line: lineOf(text, index)}),
      message: `${version} is a major release, but ${entry.schema} still has ${entry.pointer || 'its root'} to remove (${entry.replacement}): ship that schema's next major without it and remove the entry first`,
    }
  })
}
