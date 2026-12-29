// Which group each built-in check belongs to: the design system's look, or the renderer's behavior. A subtree marked
// `data-projections-off-system="<reason>"` is passed by the look checks and held to the behavior checks. This is the one
// list: the runner, the shared presentations and the docs (scripts/check-groups.mjs) read it.
import type {CheckId} from '../types/check-id.js'

/**
 * A check's group.
 * - `look`: the check holds what is painted to the design system: the theme's colors, type and spacing, the change hues
 *   and marks, and the shapes the kit draws (its cards, labels, bands and routes). A subtree marked
 *   `data-projections-off-system` deliberately styles itself, so these checks pass it by and list it with its reason.
 * - `behavior`: the check holds what the renderer does and says: what it shows of a comparison, how it answers
 *   selection, hover and focus, what it tells assistive technology and the host, how its frame scrolls and fits, and that
 *   its text, marks and links read as meant (a link across cards, a sign that reads as part of a word). These apply
 *   inside a marked subtree too.
 */
export type CheckGroup = 'look' | 'behavior'

/** Each built-in check's group (see `CheckGroup`). Every check has one, so a new check must choose. */
export const checkGroups = {
  'neutral-endpoints': 'behavior',
  'step-holds': 'behavior',
  'highlight-scope': 'behavior',
  'diff-changes': 'behavior',
  'diff-neutral': 'behavior',
  'diff-clipping': 'behavior',
  affordances: 'behavior',
  rings: 'behavior',
  legend: 'behavior',
  summary: 'behavior',
  'drawn-reported': 'behavior',
  'phone-overflow': 'behavior',
  'stage-overflow': 'behavior',
  selection: 'behavior',
  'read-only': 'behavior',
  'still-controls': 'behavior',
  identifiers: 'look',
  'stable-layout': 'behavior',
  'status-text': 'behavior',
  'quiet-endpoints': 'behavior',
  'extraction-status': 'behavior',
  'card-insets': 'look',
  'header-counts': 'behavior',
  'scope-hidden': 'behavior',
  'scope-switch': 'behavior',
  'content-top': 'behavior',
  'stage-insets': 'behavior',
  'stage-frame': 'behavior',
  'foot-clear': 'behavior',
  'opens-fitted': 'behavior',
  'opens-at-start': 'behavior',
  relationships: 'behavior',
  palette: 'look',
  'stage-surface': 'look',
  'type-scale': 'look',
  spacing: 'look',
  'nested-accents': 'look',
  'dashes-removed': 'look',
  'frame-edges': 'look',
  'region-insets': 'look',
  'label-centring': 'look',
  'centred-pixels': 'look',
  'text-breaks': 'behavior',
  'kind-lines': 'behavior',
  'subject-icons': 'behavior',
  'label-lines': 'behavior',
  'wrap-before-cut': 'behavior',
  'link-routes': 'behavior',
  'link-craft': 'look',
  'link-shape': 'look',
  touching: 'look',
  'repeated-headers': 'behavior',
  'status-bands': 'look',
  'status-glyphs': 'behavior',
  'pane-marks': 'behavior',
  'unchecked-surfaces': 'look',
  'chip-density': 'look',
  'mixed-treatments': 'look',
  'changes-shown': 'behavior',
  'change-values': 'behavior',
  'code-font': 'look',
} as const satisfies Record<CheckId, CheckGroup>

/** The checks of one group. */
export type GroupCheck<Group extends CheckGroup> = {[Id in CheckId]: (typeof checkGroups)[Id] extends Group ? Id : never}[CheckId]

function inGroup<Group extends CheckGroup>(group: Group): GroupCheck<Group>[] {
  const groups: Partial<Record<string, CheckGroup>> = checkGroups
  return Object.keys(groups).filter((id): id is GroupCheck<Group> => groups[id] === group)
}

/** The checks of the design system's look, which pass a `data-projections-off-system` subtree by. */
export const lookChecks: readonly GroupCheck<'look'>[] = inGroup('look')

/** The checks of the renderer's behavior, which hold a `data-projections-off-system` subtree too. */
export const behaviorChecks: readonly GroupCheck<'behavior'>[] = inGroup('behavior')
