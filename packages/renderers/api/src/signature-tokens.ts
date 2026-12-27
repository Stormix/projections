// One revision's runs of a merged signature, and which runs the merged line draws.

import type {Segment, Side, Token} from './signature.js'

/** Whether a run is drawn on the merged line: all but a moved parameter's Before place (and its separator). */
export const drawnInline = (segment: Segment) => !(segment.kind === 'moved' && segment.side === 'before')

/** Whether a run is part of one revision's text. */
function inRevision(segment: Segment, side: Side): boolean {
  if (segment.kind === 'same') return true
  if (segment.kind === 'moved') return segment.side === side
  return segment.kind === (side === 'before' ? 'removed' : 'added')
}

/** One revision's signature as runs, marking what the other revision lacks and what moved; separators stay plain. */
export function signatureTokens(segments: readonly Segment[], side: Side): Token[] {
  return segments
    .filter(segment => inRevision(segment, side))
    .map(segment => {
      const changed = segment.kind !== 'same' && !segment.quiet
      return segment.kind === 'moved' && changed ? {text: segment.text, changed, moved: true} : {text: segment.text, changed}
    })
}
