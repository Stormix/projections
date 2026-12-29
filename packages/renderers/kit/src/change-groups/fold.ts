// Drawing groups of identical changes (`foldIdenticalChanges`): each group as one card that counts its members and
// opens in place.
import type {SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import type {EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {kindCountWords} from '../counts.js'
import {formatKitMessage, givenMessages, kitMessages, kitMessageWord, localeOf, type KitMessageId, type KitMessages} from '../messages.js'
import type {ChangeStatus, Entity, Extraction} from '@githubnext/projections-schemas'
import type {ComparisonModel} from '../model.js'
import {containmentOf, type Folding} from '../mass-fold/groups.js'
import {foldRelationships} from '../mass-fold/links.js'
import {foldedModel} from '../mass-fold/folded.js'
import {sameValue} from '../diff/fields.js'
import {entityPlan} from './plans.js'
import {relationshipPlan} from './relationship-plan.js'
import {sides, type Side} from '../scope-parts.js'
import {identicalGroupPrefix, type ChangeGroup} from './model.js'

/** One group of identical changes as it is drawn: a card standing for its members. */
export interface IdenticalFold {
  /** The card's row ID: the group's own. */
  id: string
  /** The group it draws. */
  group: ChangeGroup
  /**
   * What its members are: `entities`, a card standing for changed items, drawn in their change's style; or
   * `relationships`, a card standing for the unchanged items at the ends the members don't share, drawn neutral (it
   * holds changes), with one link for the members.
   */
  collection: 'entities' | 'relationships'
  /** The members' change. */
  status: Exclude<ChangeStatus, 'unchanged'>
  /** The kind of the items the card stands for, which the card takes. */
  kind: string
  /** The members' own kind: the relationships' for a group of relationships, else the card's. */
  memberKind: string
  /** The entity rows the card stands for: the members, or for a group of relationships their varying ends. */
  items: readonly string[]
  /** Every row the card presents while closed, for its `data-entity-aliases`: its items, members and their links. */
  presents: readonly string[]
  /** Whether it is open: what it stands for drawn on its own, and the card the way to fold it again. */
  open: boolean
  /** The card's label (`identicalGroupLabel`): `5 jobs modified`, `40 routes`; open, `Hide 5 modified jobs`. */
  label: string
  /**
   * The BCP 47 locale its closed label is in: the one the kit's message that says it was found in, so a message it is
   * nested in (`fold.show`) isolates it where their directions differ.
   */
  labelLocale?: string
}

/** A model with its groups of identical changes drawn as cards (`foldIdenticalChanges`), and what each stands for. */
export interface IdenticalFolded<X extends Extraction = Extraction> {
  /** The model with each group's card and links in place of what they stand for, steps included. */
  model: ComparisonModel<X>
  /** Each group drawn as a card, by its card's ID; empty when none is (and `model` is the one passed). */
  folds: ReadonlyMap<string, IdenticalFold>
  /** Each row a closed group hides (entity or relationship), and the card or link drawn for it. */
  folded: ReadonlyMap<string, string>
  /** Each card and link a group adds, and the rows it stands for: their step and emphasis are its. */
  stands: ReadonlyMap<string, readonly string[]>
}

/** How `foldIdenticalChanges` draws groups. */
export interface IdenticalFoldOptions {
  /** Groups the person opened, by card ID: what they stand for is drawn, and the card stays as the way to fold them. */
  open?: ReadonlySet<string>
  /** A kind's declared words (`declaredKindNoun`); none by default, which counts the kind as written (`kindCountText`). */
  noun?: (kind: string) => SummaryNoun | undefined
  /** The kit's words a card's label says (`identicalGroupLabel`), as the renderer words them; their English by default. */
  messages?: KitMessages
  /**
   * BCP 47 locale for the count, before the kit's words could be replaced.
   *
   * @deprecated Give the kit's words (`messages`, `useKitMessages()`): a label says them, its numbers included.
   */
  locale?: string
}

/** The revisions that have an item of a change's status. */
const sidesOf = (status: ChangeStatus): readonly Side[] => {
  if (status === 'added') return ['after']
  if (status === 'removed') return ['before']
  return sides
}

/** The kit's message an identical group's closed label is (`identicalGroupLabel`), by its collection and noun. */
function closedLabelId(collection: 'entities' | 'relationships', noun: SummaryNoun | undefined): KitMessageId {
  if (collection === 'relationships') return noun ? 'count.noun' : 'count.kind'
  else if (noun) return 'fold.changed'
  else return 'fold.changed-kind'
}

/**
 * A group's card label in the kit's `messages` (its English by default), its count in the kind's declared words
 * (`noun`, see `declaredKindNoun`) or, with none, the kind as written and the count, never a derived plural. A group of
 * entities says its change after the count: `5 jobs modified` (`fold.changed`), `job (5) modified`
 * (`fold.changed-kind`); open, `Hide 5 modified jobs`, `Hide modified job (5)`. A group of relationships counts the
 * items at their varying ends: `40 routes`, `route (40)` (`count.noun`, `count.kind`); open, `Hide 40 routes`
 * (`fold.hide`).
 */
export function identicalGroupLabel(
  fold: Pick<IdenticalFold, 'collection' | 'status' | 'kind'> & {count: number},
  noun: SummaryNoun | undefined,
  open = false,
  given: KitMessages | string = kitMessages,
): string {
  // A locale string, as the label took before the kit's words could be replaced, says the kit's English.
  const messages = givenMessages(given)
  const {count, kind, status} = fold
  if (fold.collection === 'relationships') {
    const counted = kindCountWords(count, kind, noun, messages)
    const word = kitMessageWord(counted, messages, noun ? 'count.noun' : 'count.kind')
    return open ? formatKitMessage('fold.hide', {label: word}, messages) : counted
  }
  if (noun) return formatKitMessage(open ? 'fold.hide-changed' : 'fold.changed', {count, noun, status}, messages)
  else return formatKitMessage(open ? 'fold.hide-changed-kind' : 'fold.changed-kind', {count, kind, status}, messages)
}

/** What a group of entities' card holds in a revision: the first member's kind, and its fields that changed there. */
function sharedEntity(id: string, label: string, count: number, member: EntityChange<Entity>, side: Side, open: boolean): Entity {
  const item = member[side]
  const other = member[side === 'before' ? 'after' : 'before']
  const data = Object.fromEntries(Object.entries(item?.data ?? {}).filter(([key, value]) => !other || !sameValue(value, other.data?.[key])))
  return {id, kind: item?.kind ?? '', label, data: {...data, count, ...(open ? {open: true} : {})}}
}

/**
 * Draws each group of identical changes (`identicalChangeGroups`) as one card that counts its members and opens in
 * place, as `foldMassChanges` draws mass changes. A group of entity changes becomes a card of their kind in their
 * change's style (`5 jobs modified`), holding in each revision the fields its members changed, so a renderer's field
 * lines, badges and details draw the shared change once; the relationships among them are the card's, and one to an
 * item that stays is drawn once from the card. A group of relationship changes that share one end (the same call
 * added to 40 routes) folds the items at their other ends into a neutral card (`40 routes`), with one link, in the
 * members' change, standing for them all. A group is drawn so only where nothing but it is hidden: members that hold
 * other items, or other ends that are changed or drawn for anything else, stay as they are. A card and its links take
 * the first step that changes any member. A group in `open` draws everything it stands for, and its card stays,
 * labeled `Hide 5 modified jobs`, as the way to fold it again. A model with no group drawn so is returned as it is.
 */
export function foldIdenticalChanges<X extends Extraction>(
  model: ComparisonModel<X>,
  groups: readonly ChangeGroup[],
  options: IdenticalFoldOptions = {},
): IdenticalFolded<X> {
  const none: IdenticalFolded<X> = {model, folds: new Map(), folded: new Map(), stands: new Map()}
  if (model.mode !== 'comparison' || !groups.length) return none
  const tree = containmentOf(model)
  const entities = new Map(model.entities.map(row => [row.id, row]))
  const relationships = new Map(model.relationships.map(row => [row.id, row]))
  const open = options.open ?? new Set<string>()
  const folding: Folding<X, IdenticalFold & {presents: string[]}> = {
    folds: new Map(),
    hidden: new Map(),
    rows: [],
    links: [],
    stands: new Map(),
    holders: new Map(),
  }
  for (const group of groups) {
    const entityRows = group.changes.flatMap(id => entities.get(id) ?? [])
    const relationshipRows = group.changes.flatMap(id => relationships.get(id) ?? [])
    if (entityRows.length + relationshipRows.length !== group.changes.length) continue
    const collection = relationshipRows.length ? 'relationships' : 'entities'
    if (entityRows.length && relationshipRows.length) continue
    const plan = collection === 'entities' ? entityPlan(model, entityRows, tree) : relationshipPlan(model, relationshipRows, tree)
    if (!plan || plan.items.some(id => folding.hidden.has(id))) continue
    const id = group.id.startsWith(identicalGroupPrefix) ? group.id : `${identicalGroupPrefix}${group.id}`
    const opened = open.has(id)
    const noun = options.noun?.(plan.kind)
    const count = collection === 'entities' ? entityRows.length : plan.items.length
    const label = identicalGroupLabel({collection, status: plan.status, kind: plan.kind, count}, noun, opened, options.messages)
    if (!opened) for (const item of plan.items) folding.hidden.set(item, id)
    folding.folds.set(id, {
      id,
      group,
      collection,
      status: plan.status,
      kind: plan.kind,
      memberKind: plan.memberKind,
      items: plan.items,
      presents: [...plan.items],
      open: opened,
      label,
      labelLocale: localeOf(options.messages ?? kitMessages, closedLabelId(collection, noun)),
    })
    folding.stands.set(id, [...group.changes])
    const [first] = entityRows
    const cardSides = collection === 'entities' ? sidesOf(plan.status) : sides
    const card = (side: Side): X['entities'][number] =>
      first
        ? sharedEntity(id, label, count, first, side, opened)
        : {id, kind: plan.kind, label, data: {count, ...(opened ? {open: true} : {})}}
    const cardStatus = collection === 'entities' ? plan.status : 'unchanged'
    const has = (side: Side) => cardSides.includes(side)
    folding.rows.push({
      id,
      ...(has('before') ? {before: card('before')} : {}),
      ...(has('after') ? {after: card('after')} : {}),
      status: cardStatus,
      correspondence: 'exact',
    })
    const holder = plan.parent === '' ? undefined : entities.get(plan.parent)
    if (!holder) continue
    const link = `${id}:contains`
    const contains = (side: Side): {before?: X['relationships'][number]; after?: X['relationships'][number]} => {
      const parent = holder[side]
      return has(side) && parent ? {[side]: {id: link, kind: 'contains', from: parent.id, to: id}} : {}
    }
    // A card in both revisions sits in its container throughout; a card in only one revision arrives or leaves with it.
    const linkStatus = cardSides.length === sides.length ? 'unchanged' : cardStatus
    folding.links.push({id: link, ...contains('before'), ...contains('after'), status: linkStatus, correspondence: 'exact'})
    folding.stands.set(link, [...group.changes])
    folding.holders.set(id, {parent: plan.parent, link})
  }
  if (!folding.folds.size) return none
  // A group's link keeps what its relationships share in each revision, the change they share among it.
  const kept = foldRelationships(model, folding, identicalGroupPrefix, true)
  return foldedModel(model, folding, kept)
}
