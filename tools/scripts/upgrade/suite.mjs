// The upgrade test's cases (cases.yaml) checked against the CLI's built-ins, the repository and the command line, before
// anything runs.
import {existsSync} from 'node:fs'
import {join} from 'node:path'

/** The coverage problems: a built-in that is neither a case nor uncovered, or an entry for one the CLI doesn't list. */
export function coverage(suite, ids) {
  const listed = new Set(ids)
  const entries = [...suite.cases.map(c => c.extractor), ...suite.uncovered.map(u => u.extractor)]
  const problems = []
  for (const id of ids) {
    if (!entries.includes(id)) problems.push(`cases.yaml: the built-in ${id} has no case; add one, or list it as uncovered with a reason`)
  }
  for (const id of entries) {
    if (!listed.has(id)) problems.push(`cases.yaml: ${id} isn't a built-in this CLI lists`)
  }
  for (const id of new Set(entries)) {
    if (entries.filter(entry => entry === id).length > 1) problems.push(`cases.yaml: ${id} is listed twice`)
  }
  return problems
}

/** Each `--extractor` that names neither a case nor an uncovered entry, as a problem: it would select nothing. */
export function unknownSelectors(suite, selectors = []) {
  const named = new Set([...suite.cases, ...suite.uncovered].map(entry => entry.extractor))
  return selectors.filter(id => !named.has(id)).map(id => `--extractor ${id} names no case in cases.yaml`)
}

/**
 * The known failures that apply to this run: known.json's, which belong to the release they were recorded against, when
 * the run compares that pinned release; none for another CLI (`--from`). A list recorded against another release than
 * the pin is a problem, unless this run records it again (`--record`): the pin moved.
 */
export function applicableKnown(knownFile, pinTag, {given = false, record = false} = {}) {
  if (given) return {known: [], problems: []}
  if (knownFile.from === pinTag || record) return {known: knownFile.known, problems: []}
  const problem = `known.json was recorded against ${knownFile.from}, but release.json pins ${pinTag}: run with --record`
  return {known: knownFile.known, problems: [problem]}
}

/** Each case source that doesn't exist under `root`, as a problem: a fixture moved, so the case must follow it. */
export function missingSources(suite, root) {
  return suite.cases.flatMap(testCase =>
    ['after', 'before'].flatMap(revision =>
      Object.values(testCase[revision] ?? {})
        .filter(source => !existsSync(join(root, source)))
        .map(source => `cases.yaml: ${testCase.extractor}'s ${revision} copies ${source}, which doesn't exist`),
    ),
  )
}
