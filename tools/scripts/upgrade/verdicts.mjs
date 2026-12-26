// What the upgrade test (tools/scripts/upgrade.mjs) reads from comparisons and extractions, and how it judges them.
// Pure functions over parsed JSON, so they are tested without a CLI.

/** The data paths listed for each differing item, at most: enough to name the fact, short enough to read. */
export const PATHS_PER_ITEM = 6

/** The characters of a value a report shows, at most. */
const VALUE_LENGTH = 60

/** A classification's findings as `level rule` strings, in a stable order. */
const findingsOf = classification => (classification.findings ?? []).map(finding => `${finding.level} ${finding.rule}`).toSorted()

/**
 * The verdict of every change in a comparison document (`projections compare --json`) but an unclassified, exactly
 * corresponding `unchanged` one, keyed `<collection> <id>`: its status and correspondence (an `unchanged` change that
 * corresponds by declaration is a rename), and, when the comparator classifies it (`api-compatibility`'s
 * `metadata.compatibility.changes`), its level and each finding's level and rule. Two comparisons with the same verdicts
 * agree on every change.
 */
export function verdicts(document) {
  const comparison = document.comparison
  const classified = comparison.metadata?.compatibility?.changes ?? {}
  const result = {}
  for (const change of comparison.changes) {
    const classification = classified[change.id]
    const same = change.status === 'unchanged' && change.correspondence === 'exact'
    if (same && classification === undefined) continue
    const verdict = {status: change.status, correspondence: change.correspondence}
    if (classification !== undefined) {
      verdict.level = classification.level
      verdict.findings = findingsOf(classification)
    }
    result[`${change.collection} ${change.id}`] = verdict
  }
  return result
}

/** Each change's before IDs, by `<collection> <id>`, to find the items a disagreement is about. */
export function beforeIds(document) {
  return new Map(document.comparison.changes.map(change => [`${change.collection} ${change.id}`, change.before]))
}

/** A verdict in words: `modified (unknown: unknown printed)`, or `no change` for none. */
export function describe(verdict) {
  if (verdict === undefined) return 'no change'
  // A correspondence other than exact or none (an addition's or removal's) is a rename, split or merge, worth naming.
  const plain = ['exact', 'none'].includes(verdict.correspondence)
  const shown = plain ? verdict.status : `${verdict.status} (${verdict.correspondence})`
  if (verdict.level === undefined) return shown
  if (!verdict.findings?.length) return `${shown} (${verdict.level})`
  return `${shown} (${verdict.level}: ${verdict.findings.join(', ')})`
}

/** The keys whose verdicts differ between `expected` and `actual`, with both verdicts, in key order. */
export function disagreements(expected, actual) {
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(actual)])].toSorted()
  return keys
    .filter(key => JSON.stringify(expected[key]) !== JSON.stringify(actual[key]))
    .map(key => ({key, expected: expected[key], actual: actual[key]}))
}

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * The paths under which `before` and `after` differ, each as `{path, before, after}` with `undefined` for a side that
 * doesn't have it: objects are walked key by key, anything else compares whole. A path present on one side only is
 * the evidence the upgrade test reports for a fact an older extractor didn't record.
 */
export function differences(before, after, path = []) {
  if (isObject(before) && isObject(after)) {
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].toSorted()
    return keys.flatMap(key => differences(before[key], after[key], [...path, key]))
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  return [{path: path.join('.'), before, after}]
}

/** A value for a one-line report: JSON, cut short, or `absent`. */
function brief(value) {
  if (value === undefined) return 'absent'
  const text = JSON.stringify(value)
  if (text.length <= VALUE_LENGTH) return text
  return `${text.slice(0, VALUE_LENGTH - 1)}…`
}

/** One line per differing path, the first PATHS_PER_ITEM: `data.contract.printed: absent → "x"`. */
export function describeDifferences(found) {
  const lines = found.slice(0, PATHS_PER_ITEM).map(({path, before, after}) => `${path}: ${brief(before)} → ${brief(after)}`)
  if (found.length > PATHS_PER_ITEM) lines.push(`… and ${found.length - PATHS_PER_ITEM} more`)
  return lines
}

/** Each differing item of the identity check, with the data paths that differ. */
export function identityDetails(found, older, newer) {
  const before = items(older)
  const after = items(newer)
  return Object.entries(found).map(([key, verdict]) => ({
    item: key,
    verdict: describe(verdict),
    paths: describeDifferences(differences(before.get(key), after.get(key))),
  }))
}

/**
 * The data paths in which the released and new extractions of the before revision differ, for the items a pair
 * disagreement is about: the change's before IDs in either comparison.
 */
export function pairPaths(key, ids, olderBefore, newerBefore) {
  const collection = key.slice(0, key.indexOf(' '))
  // Both comparisons' before IDs: an item the mixed comparison calls added has none there, but new → new may.
  const before = [...new Set(ids.flatMap(map => map.get(key) ?? []))]
  const older = items(olderBefore)
  const newer = items(newerBefore)
  return before.flatMap(id => {
    const item = `${collection} ${id}`
    return describeDifferences(differences(older.get(item), newer.get(item))).map(line => `${id}: ${line}`)
  })
}

/** A saved extraction document's items by `<collection> <id>`. */
export function items(document) {
  const extraction = document.extraction
  const result = new Map()
  for (const collection of ['entities', 'relationships']) {
    for (const item of extraction[collection] ?? []) result.set(`${collection} ${item.id}`, item)
  }
  return result
}

const failureKey = ({extractor, check}) => `${extractor} ${check}`

/** The failures whose CLI couldn't extract or compare, each a problem: never a known incompatibility. */
export function errored(failures) {
  return failures.filter(failure => failure.error !== undefined).map(failure => `${failureKey(failure)} didn't run: ${failure.error}`)
}

/**
 * The known failures' ratchet: each failure must be listed and each listed failure must still fail. `failures` and
 * `known` are `{extractor, check}` lists (`known`'s with a `reason`); `ran` holds the `<extractor> <check>` keys that
 * ran, so a known failure whose case was skipped (a missing toolchain) is neither confirmed nor stale. A failure with an
 * `error` (a CLI that couldn't extract or compare) is a problem whether or not it is listed: only a comparison that
 * completed can be a known incompatibility. Returns the problems, each a sentence.
 */
export function ratchet(failures, known, ran) {
  const key = failureKey
  const listed = new Map(known.map(entry => [key(entry), entry]))
  const failed = new Set(failures.map(key))
  const problems = errored(failures)
  for (const entry of known) {
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      problems.push(`known.json: ${key(entry)} has no reason: say why it fails`)
    }
  }
  for (const failure of failures) {
    if (failure.error !== undefined) continue
    const entry = listed.get(key(failure))
    if (entry === undefined) problems.push(`${key(failure)} fails and isn't in known.json`)
    else problems.push(...itemProblems(key(failure), itemsOf(failure), entry.items ?? {}))
  }
  for (const entry of known) {
    if (ran.has(key(entry)) && !failed.has(key(entry))) {
      problems.push(`${key(entry)} passes now: remove it from known.json (the list only shrinks)`)
    }
  }
  return problems
}

/**
 * known.json's entries after a `--record` run: each completed failure with its failing items and their verdicts, its
 * reason kept (a new one's empty, to fill in), and each listed entry this run didn't disprove: its check was skipped,
 * or couldn't run.
 */
/** A failure's disagreeing items, each with its verdict in words: what known.json records for it. */
export function itemsOf(failure) {
  return Object.fromEntries((failure.details ?? []).map(detail => [detail.item, detail.verdict]))
}

/**
 * The difference between a known failure's items and what fails now: an item it doesn't list, or lists with another
 * verdict, is a new regression the known failure mustn't hide; a listed item that no longer fails must be removed.
 */
function itemProblems(name, failing, listed) {
  const problems = []
  for (const [item, verdict] of Object.entries(failing)) {
    if (listed[item] === undefined) problems.push(`${name} also fails for ${item} (${verdict}), which known.json doesn't list`)
    else if (listed[item] !== verdict) problems.push(`${name}'s ${item} is now ${verdict}, where known.json lists ${listed[item]}`)
  }
  for (const item of Object.keys(listed)) {
    if (failing[item] === undefined) problems.push(`${name} no longer fails for ${item}: remove it from known.json (the list only shrinks)`)
  }
  return problems
}

export function recordedKnown(failures, known, ran) {
  const reasons = new Map(known.map(entry => [failureKey(entry), entry.reason]))
  const unproven = new Set(failures.filter(failure => failure.error !== undefined).map(failureKey))
  const kept = known.filter(entry => !ran.has(failureKey(entry)) || unproven.has(failureKey(entry)))
  const recorded = failures
    .filter(failure => failure.error === undefined)
    .map(failure => ({
      extractor: failure.extractor,
      check: failure.check,
      reason: reasons.get(failureKey(failure)) ?? '',
      items: itemsOf(failure),
    }))
  return [...kept, ...recorded].toSorted((a, b) => failureKey(a).localeCompare(failureKey(b)))
}
