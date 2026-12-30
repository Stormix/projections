import type {Extraction, Relationship} from '@githubnext/projections-schemas'
export {openingFloorPx} from './constants.js'
export * from './generated.js'
export * from './text-diff/index.js'
export * from './exact-numbers.js'
export * from './quantities.js'
export * from './steps.js'
export * from './schedule.js'
export * from './summary.js'

export * from './presentation/viewer.js'
export * from './presentation/varied.js'
export * from './presentation/changes.js'
export * from './presentation/progress.js'
export * from './presentation/frame.js'
export * from './presentation/filter.js'
export * from './presentation/context.js'
export * from './presentation/keys.js'
export * from './presentation/review.js'
export * from './presentation/no-changes.js'
export * from './presentation/messages.js'
export {
  catalogNounData,
  definitionNoun,
  definitionPointer,
  frameMessages,
  localizedProjection,
  type LocalizedKind,
  type LocalizedProjection,
} from './presentation/definition-words.js'
export * from './presentation/presence.js'
export {presentationFields, type PresentationFields} from '@githubnext/projections-schemas'
export * from './presentation/code-text.js'
export * from './presentation/label-runs.js'
export * from './presentation/view-change.js'

/**
 * Marks an element whose text is a code identifier or symbol (a function,
 * type or package name, a path, route, event name, resource address or ID),
 * which renderers draw in the theme's monospace font
 * (`--projections-font-family-mono`) while human-language labels stay in the
 * sans font. The built-in `identifiers` check verifies that every marked
 * element computes a monospace font.
 */
export const identifierAttribute = 'data-projections-identifier'
/** Spread onto an element (HTML or SVG) to mark it as an identifier: `<span {...identifier}>`. */
export const identifier = {[identifierAttribute]: ''} as const

/**
 * Marks each line of one value a renderer wraps itself (SVG text, which doesn't wrap on its own), its lines in document
 * order sharing a key unique within their entity: `<text data-projections-wrap="label">`. The built-in `text-breaks`
 * check reads each pair of lines and fails a break inside a word: a line may end only at a space, after one of
 * `, . _ / - :`, before a capital inside a camelCase name or before a bracket opening arguments, an index or a
 * generic (the kit's `textBreaks` and `wrapText`), or in an ellipsis where the text is cut. HTML text needs no mark:
 * the check finds its line breaks.
 */
export const wrapAttribute = 'data-projections-wrap'
/** Spread onto each line of a wrapped value: `<text {...wrapped('label')}>`. */
export const wrapped = (key: string) => ({[wrapAttribute]: key}) as const

/**
 * Marks a part of an item that shows what changed in it, in diff mode: a value's old and new text (the kit's
 * `ValueChange`, `ValueText` and `SvgValueChange`, a graph card's field lines), or a list member it gained or lost
 * (`ValueList`, `ChangePills`, `MatrixGrid`). The built-in `changes-shown` check fails a modified item that the diff
 * marks without showing any: `<del>` and `<ins>` count too, so a renderer's own old and new values need no mark. Empty,
 * the part shows the change of the item it is drawn in; a JSON array of IDs (`changedValueOf`) names the items whose
 * change it shows, for a part drawn outside their elements, such as a card's line about one of its parts or a
 * relationship's label drawn over the cards.
 */
export const changedValueAttribute = 'data-projections-changed-value'
/** Spread onto an element (HTML or SVG) that shows a changed value or member: `<span {...changedValue}>`. */
export const changedValue = {[changedValueAttribute]: ''} as const
/** Marks an element that shows the change of the items `ids` names, wherever it is drawn (see `changedValueAttribute`). */
export const changedValueOf = (ids: readonly string[]) => ({[changedValueAttribute]: JSON.stringify(ids)}) as const

/**
 * Marks a change's status words (`~ Modified`) drawn apart from the elements of the items they state it for, such as a
 * circle's status line in a label layer above every circle: a JSON array of their IDs. The built-in `changes-shown`
 * check counts an item whose own element has no text (a bare mark) as drawn once a status naming it is visible, and so
 * holds it to showing what changed: a renderer with room to say an item changed has room to say what.
 */
export const statusOfAttribute = 'data-projections-status-of'
/** Marks status words drawn apart from the items `ids` names (see `statusOfAttribute`). */
export const statusOf = (ids: readonly string[]) => ({[statusOfAttribute]: JSON.stringify(ids)}) as const

/**
 * Names the entity a part painted in a category's color belongs to when it is drawn apart from that entity's element,
 * such as a circle's name in a label layer above every circle; the part also carries `data-projections-category`. A
 * status line marked with it that lies on its entity's own element of that category (the circle's categorical fill)
 * may take its label's ink rather than its change's hue; elsewhere, status words keep their change's hue.
 */
export const categoryOfAttribute = 'data-projections-category-of'
/** Marks text painted in category `key`'s color for entity `id`, drawn apart from it (see `categoryOfAttribute`). */
export const categoryOf = (id: string, key: string) => ({'data-projections-category': key, [categoryOfAttribute]: id}) as const

/**
 * Marks a card's kind label (the small line above its name: `Service`, `aws_db_instance`) and the note after it
 * (`kindNoteAttribute`, in the same parent element). The built-in `kind-lines` check fails a kind cut at its start
 * (`…dency`) or cut while its note still shows: the kind is the more important label, so a note gives way first and a
 * kind is cut at its end.
 */
export const kindAttribute = 'data-projections-kind'
/** Marks the note after a card's kind label (`Inferred`, `Replace`), in the kind's parent element (see `kindAttribute`). */
export const kindNoteAttribute = 'data-projections-kind-note'
/**
 * Marks text that describes the view around an item rather than the item: a count of what else the view shows or
 * leaves out (`+3 dependents`), which differs between views of one revision as what they show differs. It is not the
 * item's change, so the renderer checks that compare an item's text across views (neutral endpoints, unchanged items
 * neutral in the diff) leave it out.
 */
export const contextAttribute = 'data-projections-context'
/**
 * Marks an item whose surface alternates with its place in a list: a striped table's row, drawn on one surface or
 * another as every other row is. Its place differs between views of one revision as what they show differs, so the
 * renderer checks that compare an item across views (neutral endpoints, unchanged items neutral in the diff) read its
 * surface, wherever it or its parts paint it, as the stripe it is rather than as emphasis. Its other paint still counts.
 */
export const stripeAttribute = 'data-projections-stripe'
/**
 * Marks an element whose font its renderer declared (`font="text"` or `font="code"` on a kit component), with that
 * font: the renderer says what the text is, words or code, so the `code-font` check doesn't second-guess it there (a
 * message set in words that quotes `v0.32.0` is still words).
 */
export const declaredFontAttribute = 'data-projections-font'

/** The attribute a declared font marks its element with (`declaredFontAttribute`), or none when it isn't declared. */
export const declaredFont = (font: 'text' | 'code' | undefined): Record<string, string> =>
  font === undefined ? {} : {[declaredFontAttribute]: font}

/**
 * Marks the element that draws one run of an item's label (`labelRuns`), with the run's declared format, `code` or
 * `text`. The `code-font` check judges each run on its own, never joined with its neighbours: a run declared text that
 * holds code, or one set as code that reads as words, is a mistake in the declaration or the drawing.
 */
export const labelRunAttribute = 'data-projections-label-run'

/** The attribute a label run's element carries (`labelRunAttribute`), with its format. */
export const labelRun = (format: 'text' | 'code'): Record<string, string> => ({[labelRunAttribute]: format})

/**
 * Marks an element that draws text cut short (ending in an ellipsis) with its whole text, which its renderer read to
 * choose its font: the `code-font` check judges the whole text, not the part that shows, so a label of words that ends
 * in code (`Refresh upcoming and missing episodes (The MovieDb)`), set in monospace, isn't read as words from its start.
 */
export const wholeTextAttribute = 'data-projections-whole-text'

/** The attribute that marks text drawn as `shown` with its `whole` text (`wholeTextAttribute`), or none when it shows whole. */
export const wholeText = (shown: string, whole: string): Record<string, string> => (shown === whole ? {} : {[wholeTextAttribute]: whole})

/** Relationship kinds too generic to add anything to a label. */
const genericKinds = new Set(['', 'relationship', 'relation', 'edge', 'link', 'reference'])

/**
 * A readable name for a relationship: its own `label` when it has one, else
 * its endpoints' labels joined by an arrow, with the kind when it says
 * something, for example "api → queue (publishes)". `entityLabel` looks up an
 * entity's label in the extraction the relationship comes from; endpoints it
 * doesn't know show their IDs.
 */
export function relationshipLabel(
  relationship: Pick<Relationship, 'from' | 'to' | 'kind' | 'label'>,
  entityLabel?: (id: string) => string | undefined,
): string {
  if (relationship.label) return relationship.label
  return relationshipEnds(relationship, entityLabel)
}

/**
 * A relationship's accessible name: always its endpoints and kind, as `relationshipLabel` writes them without a
 * label, then its own `label` when it has one, for example "api → serde (depends), ^1.0". A relationship's own label
 * (a version range such as `*`, a port) rarely says what it connects, so a control named by it alone reads
 * "Inspect relationship *".
 */
export function relationshipName(
  relationship: Pick<Relationship, 'from' | 'to' | 'kind' | 'label'>,
  entityLabel?: (id: string) => string | undefined,
): string {
  const ends = relationshipEnds(relationship, entityLabel)
  return relationship.label ? `${ends}, ${relationship.label}` : ends
}

/** A relationship's endpoints' labels joined by an arrow, with its kind when the kind says something. */
function relationshipEnds(
  relationship: Pick<Relationship, 'from' | 'to' | 'kind'>,
  entityLabel?: (id: string) => string | undefined,
): string {
  const endpoint = (id: string) => entityLabel?.(id) ?? id
  // Callers outside an extraction the engine checked may leave out the kind or a label.
  const kind = (relationship as {kind?: string}).kind?.trim() ?? ''
  return `${endpoint(relationship.from)} → ${endpoint(relationship.to)}${genericKinds.has(kind.toLowerCase()) ? '' : ` (${kind})`}`
}

/** Looks up entity labels in extractions, the first that has the entity winning (for example after, then before). */
export function entityLabels(...extractions: readonly (Pick<Extraction, 'entities'> | undefined)[]): (id: string) => string | undefined {
  const labels = new Map<string, string>()
  for (const extraction of [...extractions].toReversed()) {
    for (const entity of extraction?.entities ?? []) labels.set(entity.id, (entity as {label?: string}).label ?? entity.id)
  }
  return id => labels.get(id)
}
