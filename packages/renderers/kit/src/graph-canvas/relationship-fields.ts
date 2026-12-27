// A modified relationship's changes as field lines on the card it points to (see `GraphCanvasProps.changedRelationshipFields`).
import {presentationFields, type Entity, type Relationship} from '@githubnext/projections-schemas'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import type {ComparisonModel} from '../model.js'
import type {FieldLine} from '../diff/lines.js'
import {relationshipLines} from '../diff/relationship-lines.js'
import {lineField, picked} from './presented-lines.js'
import {declaredKindLabels, kindsAmbiguous} from './edge-labels.js'

/**
 * How many kinds of relationship join each pair of rows one way (`from`, then `to`, as `JSON.stringify([from, to])`):
 * the most in either revision, so a relationship whose kind changed doesn't count as two.
 */
export function kindsBetween(model: Pick<ComparisonModel, 'relationships' | 'entityRow'>): Map<string, number> {
  const most = new Map<string, number>()
  for (const kinds of pairKinds(model)) {
    for (const [pair, found] of kinds) most.set(pair, Math.max(most.get(pair) ?? 0, found.size))
  }
  return most
}

/** The kinds of relationship joining each pair of rows one way, in each revision (Before, then After). */
function pairKinds(model: Pick<ComparisonModel, 'relationships' | 'entityRow'>): Map<string, Set<string>>[] {
  return (['before', 'after'] as const).map(side => {
    const rows = model.entityRow[side]
    const kinds = new Map<string, Set<string>>()
    for (const row of model.relationships) {
      const relationship = row[side]
      if (!relationship) continue
      const pair = JSON.stringify([rows.get(relationship.from) ?? relationship.from, rows.get(relationship.to) ?? relationship.to])
      kinds.set(pair, (kinds.get(pair) ?? new Set()).add(relationship.kind))
    }
    return kinds
  })
}

/**
 * Whether the canvas labels any pair of cards (`edgeLabels`): one joined, in either revision, by relationships of more
 * than one kind (`kindsAmbiguous`), every one of which a declared vocabulary names (`declaredKindLabels`).
 */
export function labelledPairs(
  model: Pick<ComparisonModel, 'relationships' | 'entityRow'> & Partial<Pick<ComparisonModel, 'before' | 'after'>>,
): boolean {
  const kindLabel = declaredKindLabels(model)
  return pairKinds(model).some(kinds =>
    [...kinds.values()].some(found => kindsAmbiguous(found.size) && [...found].every(kind => kindLabel(kind) !== undefined)),
  )
}

/**
 * Each card's lines for the modified relationships into it, by the card's row: what changed in each relationship
 * (`relationshipLines`, or `pick`'s lines), marked as the relationship's (`FieldLine.of`) and led by the card it comes
 * from. A field whose relationship kind declares a phrase for it (`phrase`, the definition's
 * `presentation.kinds.<kind>.fields.<field>.phrase`) reads as that card, the phrase and the change on one line
 * (`@acme/web requires ^5.1.0 → ^5.2.0`, `FieldLine.phrase`); any other keeps its name after the card it comes from
 * (`← checkout version`). Where the edge label rule names the kinds joining two cards (`kindsAmbiguous`: an Aspire
 * resource that both references and waits for another), that name also says the kind, by its declared label
 * (`declaredKindLabels`), else its identifier as written (`← webfrontend (waits for) conditional`), so their lines
 * tell them apart; a card one kind joins needs no kind. A relationship whose ends moved to other rows is drawn as its
 * old and new routes instead (an end renamed within its row hasn't moved), and one into a card the model doesn't draw
 * has none.
 */
export function relationshipFieldLines(
  model: Pick<ComparisonModel, 'entities' | 'relationships' | 'entityRow'> & Partial<Pick<ComparisonModel, 'before' | 'after'>>,
  pick?: (row: EntityChange<Relationship>, context: {presentation?: ReadonlySet<string>}) => readonly FieldLine[] | undefined,
  phrase: (kind: string, field: string) => string | undefined = () => undefined,
): Map<string, FieldLine[]> {
  const rows = new Map<string, EntityChange<Entity>>(model.entities.map(row => [row.id, row]))
  const lines = new Map<string, FieldLine[]>()
  // Presentation fields (`presentationFields`) never show as changes, whichever lines `pick` gives.
  const presentation = model.before && model.after ? presentationFields({before: model.before, after: model.after}) : undefined
  const kinds = kindsBetween(model)
  const kindLabel = declaredKindLabels(model)
  for (const row of model.relationships) {
    const {before, after} = row
    if (row.status !== 'modified' || !before || !after) continue
    // Its ends as the model's rows: an end renamed to the same row (a declared rename) hasn't moved.
    const target = model.entityRow.after.get(after.to)
    const source = model.entityRow.after.get(after.from)
    if (model.entityRow.before.get(before.from) !== source || model.entityRow.before.get(before.to) !== target) continue
    if (target === undefined || !rows.has(target)) continue
    const skipped = presentation?.of('relationships', before, after)
    // Presentation is left out before a label repeating a field's change gives way to it: a picker is given it (to
    // pass to `relationshipLines`), and its lines are filtered after too, for one that doesn't use it.
    const context = skipped ? {presentation: skipped} : {}
    const found = pick ? picked(pick(row, context), skipped) : relationshipLines(row, context)
    if (found === undefined || found.length === 0) continue
    const from = source === undefined ? after.from : (rows.get(source)?.after?.label ?? after.from)
    const named = kindsAmbiguous(kinds.get(JSON.stringify([source ?? after.from, target])) ?? 0)
    const kind = `(${kindLabel(after.kind) ?? after.kind})`
    const lead = named ? `← ${from} ${kind}` : `← ${from}`
    const own = lines.get(target) ?? []
    for (const line of found) {
      const field = lineField(line)
      const declared = field === undefined ? undefined : phrase(after.kind, field)
      if (declared === undefined) {
        own.push({...line, key: `${lead} ${line.key}`, of: [row.id]})
        continue
      }
      // Two kinds may share a phrase (`requires`, for dependencies and peer dependencies): where more than one kind joins
      // the cards, the phrase says its kind too.
      own.push({...line, key: from, phrase: named ? `${declared} ${kind}` : declared, of: [row.id]})
    }
    lines.set(target, own)
  }
  return lines
}
