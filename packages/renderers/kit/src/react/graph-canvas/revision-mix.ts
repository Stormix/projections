// How far a card shows its After revision's own content (subtitle, badges) rather than Before's, at a progress.
import type {TransitionNode} from '../../graph-transition.js'
import {valueSwapAt} from '../../constants/react.js'

/**
 * How far, 0 to 1, a card shows After's subtitle and badges: through its own step, as its card changes (a renamed one
 * included, which has a step of its own though it is otherwise unchanged). A card no step
 * changes can still show content that differs (facts its presentation reads from relationships elsewhere, a source line
 * that moved): it keeps Before's until the transition is over (`progress` 1), so it never shows After's before the
 * steps that bring it, nor changes while a step is held.
 */
export const revisionMix = (node: TransitionNode, progress: number): number => {
  if (node.status !== 'unchanged' || node.renamed === true) return node.local
  return progress >= 1 ? 1 : 0
}

/**
 * How opaque each revision's value is at `local`, through the card's step, Before's then After's, where a value in
 * a card's text changes in place (a number, a detail): Before's fades out over the first half of the step and After's
 * fades in over the second (`valueSwapAt`), so the two are never drawn over each other, and the value changes once.
 */
export function valueSwap(local: number): [before: number, after: number] {
  const step = Math.min(Math.max(local, 0), 1)
  return [Math.max(0, (valueSwapAt - step) / valueSwapAt), Math.max(0, (step - valueSwapAt) / (1 - valueSwapAt))]
}
