// The extractor's warnings about a workflow (its findings): each worded from the facts it states, and identified by its
// kind and subject, so a comparison pairs it across revisions and draws a changed fact as a value that changed.
import {asText, record} from './facts.js'
import {dataOf} from './sections.js'
import type {WorkflowItem} from './model.js'
import {factText, partsOf, type Facts, type FactPart, type Part} from './wording.js'

/** The facts that say what a warning is about, beside its kind: they identify it, and every other fact is a value. */
const subjectFacts = ['file', 'field'] as const

/** One of the extractor's warnings about a revision. */
export interface Warning {
  /**
   * The same in both revisions while the warning still applies: its kind and its subject (`file`, `field`), never its
   * text or its other facts, so a newer release is a value that changed. A warning not worded from its facts is
   * identified by its message. One that repeats another's identity is numbered.
   */
  key: string
  kind: string
  facts: Facts
  /** Its sentence, from its facts; none for a warning that reads as its `message`. */
  parts?: Part[]
  message: string
}

/** A warning as text with inline code: its sentence from its facts, or its message. */
export function sentence(warning: Warning): string {
  if (!warning.parts) return warning.message
  return warning.parts.map(part => (typeof part === 'string' ? part : factText(part, warning.facts))).join('')
}

/** An entity's warnings (its findings with a message), each with its identity. */
export function warningsOf(entity: WorkflowItem['entity'] | undefined): Warning[] {
  const findings = dataOf(entity).findings
  const seen = new Map<string, number>()
  const warnings: Warning[] = []
  for (const facts of (Array.isArray(findings) ? findings : []).map(record)) {
    if (typeof facts.message !== 'string') continue
    const kind = asText(facts.kind ?? '')
    const parts = partsOf(kind, facts)
    const subject = parts ? subjectFacts.map(fact => (typeof facts[fact] === 'string' ? facts[fact] : '')) : [facts.message]
    const identity = JSON.stringify([kind, ...subject])
    const count = seen.get(identity) ?? 0
    seen.set(identity, count + 1)
    warnings.push({
      key: count ? `${identity}#${String(count)}` : identity,
      kind,
      facts,
      ...(parts ? {parts} : {}),
      message: facts.message,
    })
  }
  return warnings
}

/**
 * How a warning differs from the other revision's: `added`, `unchanged`, `modified` (the same warning, a fact of it
 * changed: `was` is it there) or `removed` (resolved: `warning` is the before revision's).
 */
export interface WarningChange {
  warning: Warning
  change: 'added' | 'unchanged' | 'modified' | 'removed'
  was?: Warning
}

/** The facts of a warning's sentence that read differently in `was`: what a modified warning draws as old → new. */
export function changedFacts(warning: Warning, was: Warning): Set<string> {
  const facts = (warning.parts ?? []).filter((part): part is FactPart => typeof part !== 'string')
  return new Set(facts.filter(part => factText(part, warning.facts) !== factText(part, was.facts)).map(part => part.fact))
}

/**
 * Whether a warning read from its message alone (an extraction saved before findings stated their facts) and one worded
 * from its facts are the same warning: one of each, of one kind, saying exactly the same thing.
 */
const sameAcrossFacts = (one: Warning, other: Warning) =>
  !one.parts !== !other.parts && one.kind === other.kind && one.message === other.message

/**
 * Each of the after revision's warnings paired with the before revision's that is the same warning: by identity, or,
 * when only one of the two states its facts, by kind and identical message.
 */
function counterparts(old: readonly Warning[], now: readonly Warning[]): Map<Warning, Warning> {
  const byKey = new Map(old.map(warning => [warning.key, warning]))
  const pairs = new Map<Warning, Warning>()
  for (const warning of now) {
    const was = byKey.get(warning.key)
    if (was) pairs.set(warning, was)
  }
  const unpaired = new Set(old.filter(warning => ![...pairs.values()].includes(warning)))
  for (const warning of now.filter(each => !pairs.has(each))) {
    const was = [...unpaired].find(candidate => sameAcrossFacts(candidate, warning))
    if (!was) continue
    pairs.set(warning, was)
    unpaired.delete(was)
  }
  return pairs
}

/**
 * The after revision's warnings, each new, unchanged or modified against the before revision's, then the before
 * revision's that the change resolved. Without a before revision, each is as it is.
 */
export function warningChanges(before: WorkflowItem['entity'] | undefined, after: WorkflowItem['entity'] | undefined): WarningChange[] {
  const now = warningsOf(after)
  if (!before) return now.map(warning => ({warning, change: 'unchanged'}))
  const old = warningsOf(before)
  const pairs = counterparts(old, now)
  const kept = new Set(pairs.values())
  return [
    ...now.map((warning): WarningChange => {
      const was = pairs.get(warning)
      if (was === undefined) return {warning, change: 'added'}
      // A pair found by message (`sameAcrossFacts`) says exactly the same thing, however its facts would word it.
      if (sameAcrossFacts(was, warning) || sentence(was) === sentence(warning)) return {warning, change: 'unchanged'}
      return {warning, change: 'modified', was}
    }),
    ...old.filter(warning => !kept.has(warning)).map((warning): WarningChange => ({warning, change: 'removed'})),
  ]
}
