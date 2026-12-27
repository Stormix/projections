import type {Entity} from '@githubnext/projections-schemas'
import {drawnInline} from './signature-tokens.js'
import {mergeOverloads} from './overload-merge.js'
import {overloadsOf} from './overloads.js'
import {parameterSegments} from './parameter-diff.js'
import {tokenSegments, type Push} from './token-segments.js'
import type {WrittenOverload, WrittenParameters} from './written.js'

export type Side = 'before' | 'after'

/**
 * A run of signature text: in both revisions, only in the before or after one, or a parameter that moved (`side` says
 * which revision's text holds it there).
 */
export interface Segment {
  text: string
  kind: 'same' | 'removed' | 'added' | 'moved'
  /**
   * A separator only one revision has (a `,` or `;` and the white space beside it), drawn plain: it is there only because
   * what it separates was added, removed or moved, which is marked instead.
   */
  quiet?: true
  /** The revision whose text holds a moved run here: the merged line draws it at its After place only. */
  side?: Side
}

/** A run of one revision's signature, marked when the other revision lacks it, or as moved. */
export interface Token {
  text: string
  changed: boolean
  moved?: true
}

/** Each revision's overloads as its written form gives them (`writtenOverloads`), when it has one. */
export interface WrittenForms {
  before?: WrittenOverload[] | undefined
  after?: WrittenOverload[] | undefined
}

/**
 * Two signatures merged into one sequence of shared, removed, added and moved runs. A signature of overloads is merged
 * overload by overload, each matched to its most alike (see `mergeOverloads`), so a change to one of many marks only that
 * one. Where both revisions have a written form (`forms`), its overloads are the ones it writes, and where both of a
 * pair write their parameter lists, the parameters decide what changed (`parameterSegments`): parameters added, removed
 * or moved whole, and within a changed one only what changed. Elsewhere the texts are merged by their longest common
 * token subsequence (`tokenSegments`). Either way a separator never carries a mark of its own.
 */
export function signatureSegments(before: string, after: string, forms: WrittenForms = {}): Segment[] {
  const segments: Segment[] = []
  const push: Push = (text, kind, {quiet = false, side} = {}) => {
    if (!text) return
    const last = segments.at(-1)
    if (last?.kind === kind && Boolean(last.quiet) === quiet && last.side === side) last.text += text
    else segments.push({text, kind, ...(quiet ? {quiet: true as const} : {}), ...(side ? {side} : {})})
  }
  // The written forms' overloads when both revisions have one; otherwise both texts' own.
  const written = forms.before && forms.after ? {a: forms.before, b: forms.after} : undefined
  const a: WrittenOverload[] = written?.a ?? overloadsOf(before),
    b: WrittenOverload[] = written?.b ?? overloadsOf(after)
  const merge = (was: string, now: string, wasList: WrittenParameters | undefined, nowList: WrittenParameters | undefined) => {
    if (was === now) push(was, 'same')
    else if (!wasList || !nowList || !parameterSegments(was, wasList, now, nowList, push)) tokenSegments(was, now, push)
  }
  if (a.length === 1 && b.length === 1) {
    merge(a[0]?.text ?? before, b[0]?.text ?? after, a[0]?.list, b[0]?.list)
    return segments
  }
  let anyBefore = false,
    anyAfter = false
  for (const step of mergeOverloads(a, b)) {
    // Each revision's separator before its overload, when an overload came before it in that revision.
    const was = step.before && anyBefore ? step.before.separator : undefined,
      now = step.after && anyAfter ? step.after.separator : undefined
    // Between two overloads both revisions have, the separator changed only if its text did; beside an overload added
    // or removed, it is there only because that overload is, so it is quiet.
    if (was !== undefined && now !== undefined) tokenSegments(was, now, push)
    else {
      if (was !== undefined) push(was, 'removed', {quiet: true})
      if (now !== undefined) push(now, 'added', {quiet: true})
    }
    if (step.before && step.after) merge(step.before.text, step.after.text, step.before.list, step.after.list)
    else if (step.before) push(step.before.text, 'removed')
    else push(step.after.text, 'added')
    anyBefore ||= step.before !== undefined
    anyAfter ||= step.after !== undefined
  }
  return segments
}

export {drawnInline, signatureTokens} from './signature-tokens.js'

/**
 * How a changed signature reads best: `inline`, one line with removed and added runs in place, when it mostly survives
 * (or only gains or loses one run); `split`, a removed line above an added line, when most of it is rewritten. A moved
 * parameter survives; a quiet separator is no change of its own, and doesn't split the run of changes around it.
 */
export function signatureLayout(segments: readonly Segment[]): 'inline' | 'split' {
  const length = (kind: Segment['kind']) => segments.reduce((sum, segment) => (segment.kind === kind ? sum + segment.text.length : sum), 0)
  const moved = segments.reduce(
    (sum, segment) => (segment.kind === 'moved' && segment.side === 'after' ? sum + segment.text.length : sum),
    0,
  )
  const same = length('same') + moved
  if (!same) return 'split'
  // Runs of one kind of change count once, whatever quiet separators split them (`a, b` added is one run).
  let changes = 0
  let previous: Segment['kind'] | undefined
  for (const segment of segments.filter(drawnInline)) {
    if (segment.quiet) continue
    if (segment.kind !== 'same' && segment.kind !== previous) changes++
    previous = segment.kind
  }
  return changes <= 1 || same >= Math.max(same + length('removed'), same + length('added')) / 2 ? 'inline' : 'split'
}

export function signatureOf(entity: Entity): string {
  return typeof entity.data?.signature === 'string' ? entity.data.signature : entity.kind
}
