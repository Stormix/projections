// What a diff card's kind line shows as its detail (see `GraphCanvasProps.detail`).
import {transitionText} from './transition.js'

/**
 * The detail as a kind line shows it: `was → now` when it `changed`, the after revision's for a presentation field
 * (`quiet`, none where it has none), else the one revision's that has it.
 */
export function shownDetail(details: readonly (string | undefined)[], changed: boolean, quiet: boolean): string | undefined {
  const [was, now] = details
  if (changed && was !== undefined && now !== undefined) {
    return transitionText(was, now)
  } else if (quiet) {
    return now
  } else {
    return now ?? was
  }
}
