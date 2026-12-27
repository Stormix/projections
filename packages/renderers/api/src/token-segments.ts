// Two texts merged token by token, a separator never marked on its own.

import type {Segment, Side} from './signature.js'
import {quotedCharacters} from './single-quotes.js'
import {tokenSteps, tokenize} from './tokens.js'

/** How a merged signature's runs are added: in order, a run joined to the one before it when they are alike. */
export type Push = (text: string, kind: Segment['kind'], options?: {quiet?: boolean; side?: Side}) => void

/**
 * A token that only separates: a `,` or `;` between parameters, type members or list items, or a `|` between a union's
 * members or a GraphQL directive's locations.
 */
const separator = /^[,;|]$/u
const space = /^\s+$/u

/** A changed token, and whether it is in a single-quoted string or a backticked literal (`quotedCharacters`), where a `,` separates nothing. */
interface Changed {
  token: string
  kind: 'removed' | 'added'
  quoted: boolean
}

/**
 * A changed run's tokens, each quiet when it is a separator (`,`, `;`, `|`) outside a string or the white space beside
 * one. A run of nothing but separators and white space keeps its marks, or its change would not show at all, unless
 * `joint`: the separators beside a parameter added or removed, which change only because it did.
 */
function quietTokens(tokens: readonly Changed[], joint: boolean): boolean[] {
  const separates = (index: number) => {
    const changed = tokens[index]
    return changed !== undefined && !changed.quoted && separator.test(changed.token)
  }
  const quiet = tokens.map(({token}, index) => separates(index) || (space.test(token) && (separates(index - 1) || separates(index + 1))))
  const content = tokens.some(({token}, index) => !quiet[index] && !space.test(token))
  return content || joint ? quiet : tokens.map(() => false)
}

/**
 * Two texts merged by their longest common token subsequence, or, when long, member by member (`tokenSteps`). Within
 * each run of changes, a separator is quiet (`quietTokens`): `, signal?: AbortSignal` added marks `signal?: AbortSignal`.
 * `joint` texts are the separators beside a parameter added or removed (`parameterSegments`): any separator in them is
 * quiet, and only what else changed (Python's `*` marker) is marked.
 */
export function tokenSegments(before: string, after: string, push: Push, joint = false): void {
  // The same text is the same, however long.
  if (before === after) {
    push(before, 'same')
    return
  }
  const quotedBefore = quotedCharacters(before),
    quotedAfter = quotedCharacters(after)
  let was = 0,
    now = 0
  let run: Changed[] = []
  const flush = () => {
    for (const kind of ['removed', 'added'] as const) {
      const tokens = run.filter(step => step.kind === kind)
      const quiet = quietTokens(tokens, joint)
      for (const [index, {token}] of tokens.entries()) push(token, kind, {quiet: quiet[index] === true})
    }
    run = []
  }
  for (const step of tokenSteps(tokenize(before), tokenize(after))) {
    if (step.kind === 'same') {
      flush()
      push(step.token, 'same')
    } else run.push({token: step.token, kind: step.kind, quoted: (step.kind === 'removed' ? quotedBefore[was] : quotedAfter[now]) === true})
    if (step.kind !== 'added') was += step.token.length
    if (step.kind !== 'removed') now += step.token.length
  }
  flush()
}

/** Whether a token only separates or spaces: a `,`, `;`, `|` or white space. */
export const separating = (token: string) => separator.test(token) || space.test(token)

/**
 * The separator a parameter added, removed or moved brings with it (`, `), quiet; anything else in it is no separator
 * and keeps its mark (`kind`), so Python's `*` or `/` marker added with a parameter (`, *, `) still shows.
 */
export function pushSeparator(text: string, kind: 'removed' | 'added', push: Push): void {
  for (const token of tokenize(text)) push(token, kind, {quiet: separating(token)})
}

/**
 * The separator a moved parameter brings from its Before place, which the merged line leaves out with it. A marker in it
 * (`, *, `) is no part of the move: it is removed, and shown struck with the separator that joins it to the line (the
 * one before it at the list's end, `leading`, else the one after), so the keyword-only marker's loss still shows.
 */
export function pushMovedSeparator(text: string, leading: boolean, push: Push): void {
  const tokens = tokenize(text)
  const markers = tokens.flatMap((token, index) => (separating(token) ? [] : [index]))
  const first = markers[0] ?? tokens.length,
    last = markers.at(-1) ?? -1
  for (const [index, token] of tokens.entries()) {
    const shown = leading ? index <= last : index >= first
    if (shown) push(token, 'removed', {quiet: separating(token)})
    else push(token, 'moved', {quiet: true, side: 'before'})
  }
}
