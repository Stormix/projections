// The mark between an inline diff's removed text and the added text that replaces it, where the two would touch.
import {useKitMessage} from './messages.js'

/**
 * Drawn between removed text and the added text straight after it that replaces it, where the two would touch and read
 * as one (`touchingReplacement`): the kit's replacement arrow (`inline-diff.replaced-by`, `→`), muted, so `20` replaced
 * by `25` reads `20 → 25`, not `2025`, at a glance and without color. Put it between the two marks (`del`, `ins`),
 * outside both, so neither's strike or underline runs under it. It is text, so a line never breaks beside it where it
 * wouldn't between the two values. Hidden from assistive technology, which hears the two marks, and left out of a copy
 * of the text.
 */
export function ReplacedBy() {
  return (
    <span className="pk-replaced-by" aria-hidden="true">
      {useKitMessage('inline-diff.replaced-by')}
    </span>
  )
}
