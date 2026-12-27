import {SEGMENTS} from './constants.js'
import {lines, segmentLines, type Breakdown} from './data.js'

/** The segments a bar stacks: product, by how far it is verified, then test. Other lines are counted, not drawn. */
const DRAWN = SEGMENTS.filter(segment => segment.key !== 'other')

/**
 * One stacked bar, as wide as its card: an area's product lines (by verification, strongest first) then its test
 * lines, each segment its share of the two, so every bar reads as the area's split whatever its size. Other lines
 * (fixtures, docs, generated…) are left out, so the test data a parser's fixtures hold doesn't drown its code. Each
 * segment carries its category, so the checks read its color as a category, not a change; `role="img"` says the
 * counts in words, after its `label` (Before, After) where a card draws two. A segment grows by its lines from a
 * minimum width (`.cb-segment`), so a sliver (0.4% proved) still reads as a segment, its hatch whole, rather than as a
 * mark on the bar's rounded end.
 */
export function StackedBar({breakdown, quiet = false, label}: {breakdown: Breakdown; quiet?: boolean; label?: string}) {
  const parts = DRAWN.map(segment => ({segment, count: segmentLines(breakdown, segment)})).filter(part => part.count > 0)
  const counts = parts.map(({segment, count}) => `${segment.label} ${lines(count)}`).join(', ') || 'No product or test lines'
  const words = label === undefined ? counts : `${label}: ${counts}`
  return (
    <span className="cb-bar" data-quiet={quiet ? '' : undefined} role="img" aria-label={words}>
      {parts.map(({segment, count}) => (
        <span
          key={segment.key}
          className="cb-segment"
          data-hatched={segment.hatched ? '' : undefined}
          data-projections-category={segment.key}
          style={{flexGrow: count, backgroundColor: `var(--projections-${segment.token})`}}
        />
      ))}
    </span>
  )
}
