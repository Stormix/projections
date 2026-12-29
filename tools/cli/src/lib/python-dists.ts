// The Python distributions in the repository's tools: the `python-dists` gate builds the extractor SDK's and the
// built-ins' libraries' wheels and sdists twice and proves them as the release does
// (packages/extractors/sdk-python/scripts/check-dists.mjs, docs/maintainers/pypi-publishing.md).
import type {GateContext, Plan} from './gates.ts'
import {onPath} from './repo.ts'

/** The proof, from the repository's root. */
export const distsCheck = 'packages/extractors/sdk-python/scripts/check-dists.mjs'

/** What the distributions are built from: their directories and the scripts that build and prove them. */
const sources = /^(?:packages\/cli\/python\/|packages\/extractors\/sdk-python\/(?:django|python|scripts)\/)/u

/**
 * The distributions built and proved when anything they're built from changed, deletions included, or always without a
 * change to compare; without Python 3, a problem in CI and a skip elsewhere.
 */
export function pythonDistsPlan(context: GateContext): Plan {
  const touched = [...(context.files ?? []), ...(context.deleted ?? [])]
  if (context.affected && !touched.some(path => sources.test(path))) return {skip: 'no Python distribution changed'}
  if (!onPath('python3')) {
    if (!process.env.CI) return {skip: 'needs Python 3.9 or newer, as python3 (https://www.python.org/downloads/)'}
    return {
      internal: () => [{file: undefined, line: undefined, message: 'No python3 is installed, so the Python distributions went unproved'}],
    }
  }
  return {commands: [{argv: ['node', distsCheck]}]}
}
