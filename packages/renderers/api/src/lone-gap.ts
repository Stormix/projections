// A gap between two kept parameters where only one revision has parameters: compared as text around them, so what
// both keep beside them stays plain.

import type {WrittenParameter} from './written.js'
import type {Side} from './signature.js'
import {separating, type Push} from './token-segments.js'
import {tokenSteps, tokenize} from './tokens.js'

/** A gap's items on one side: each parameter only that side has, and whether it moved (its key is on the other side too). */
export interface GapItem {
  written: WrittenParameter
  moved: boolean
}

/**
 * A gap where only one side has parameters, none moved or (After's) all moved: that side's text around them (`text` from
 * `from` to `to`) is compared with the other side's whole gap (`other`), token by token, each parameter pushed whole
 * where it is written, removed, added or moved. What both keep (Python's `*` beside a removed or moved parameter) stays
 * plain; a separator is quiet.
 */
export function loneGap(text: string, from: number, to: number, items: readonly GapItem[], other: string, side: Side, push: Push): void {
  const own = side === 'before' ? 'removed' : 'added'
  // The side's own tokens, each with the number of its parameters written before it.
  const tokens: {token: string; items: number}[] = []
  let at = from
  for (let index = 0; index <= items.length; index++) {
    const written = items[index]?.written
    for (const token of tokenize(text.slice(at, written?.start ?? to))) tokens.push({token, items: index})
    at = written?.end ?? to
  }
  let pushed = 0,
    next = 0
  const reach = (count: number) => {
    for (; pushed < count; pushed++) {
      const written = items[pushed]?.written
      if (written) push(text.slice(written.start, written.end), items[pushed]?.moved ? 'moved' : own, items[pushed]?.moved ? {side} : {})
    }
  }
  const [a, b] = side === 'before' ? [tokens.map(({token}) => token), tokenize(other)] : [tokenize(other), tokens.map(({token}) => token)]
  for (const step of tokenSteps(a, b)) {
    const mine = step.kind === 'same' || step.kind === own
    if (mine) reach(tokens[next++]?.items ?? items.length)
    if (step.kind === 'same') push(step.token, 'same')
    else push(step.token, step.kind, {quiet: separating(step.token)})
  }
  reach(items.length)
}
