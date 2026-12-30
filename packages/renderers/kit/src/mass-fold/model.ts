// Mass changes (see `foldMassChanges`): what a fold is, how its card is labeled, and what shapes it.
import type {SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import type {Extraction} from '@githubnext/projections-schemas'
import type {ComparisonModel} from '../model.js'
import type {Side} from '../scope-parts.js'
import {formatKitMessage, givenMessages, kitMessages, type KitMessages} from '../messages.js'
export {massFoldMinimum} from '../constants.js'

/** The ID prefix of the cards and links `foldMassChanges` adds. */
export const massFoldPrefix = 'pk-mass:'

/** Whether an item is a card or link `foldMassChanges` adds. */
export const isMassFold = (id: string) => id.startsWith(massFoldPrefix)

/** The statuses that fold: items that only one revision has. */
export type MassStatus = 'removed' | 'added'

/** One fold of sibling items removed or added together. */
export interface MassFold {
  /**
   * The fold card's row ID: `massFoldPrefix`, the status, the kind and the container's row ID, or for items with no
   * container, its first item's (`pk-mass:removed:table:legacy`, `pk-mass:added:item:a1`).
   */
  id: string
  /** Whether its items were removed or added: the card's status, and so its style. */
  status: MassStatus
  /** The folded items' kind, which the card takes. */
  kind: string
  /** The sibling entity rows it folds, in the model's order. */
  items: readonly string[]
  /**
   * Every row the card presents while closed: the siblings, the parts they contain and the relationships among them
   * or to them, for the card's `data-entity-aliases`.
   */
  presents: readonly string[]
  /** Whether it is open: its items drawn on their own, and the card the way to fold them again. */
  open: boolean
  /** The card's label: `48 tables removed`, or open, `Hide 48 removed tables`. */
  label: string
  /**
   * The BCP 47 locale its closed label is in: the one the kit's message that says it was found in, so a message it is
   * nested in (`fold.show`) isolates it where their directions differ.
   */
  labelLocale?: string
}

/** A model with its mass changes folded (`foldMassChanges`), and what each fold stands for. */
export interface MassFolded<X extends Extraction = Extraction> {
  /** The model with each fold's card and links in place of what they stand for, steps included. */
  model: ComparisonModel<X>
  /** Each fold, by its card's ID; empty when nothing folds (and `model` is the one passed). */
  folds: ReadonlyMap<string, MassFold>
  /** Each row a closed fold hides (entity or relationship), and the card or link drawn for it. */
  folded: ReadonlyMap<string, string>
  /** Each card and link a fold adds, and the rows it stands for: their step and emphasis are its. */
  stands: ReadonlyMap<string, readonly string[]>
}

/** How `foldMassChanges` folds. */
export interface MassFoldOptions {
  /** Folds the person opened, by card ID: their items are drawn, and the card stays as the way to fold them again. */
  open?: ReadonlySet<string>
  /** The fewest siblings that fold (`massFoldMinimum` by default). */
  minimum?: number
  /** A kind's declared words (the definition's noun, else the renderer's); with none, its card counts it as written. */
  noun?: (kind: string) => SummaryNoun | undefined
  /** The kit's words a card's label says (`massFoldLabel`), as the renderer words them; their English by default. */
  messages?: KitMessages
  /**
   * BCP 47 locale for the count, before the kit's words could be replaced.
   *
   * @deprecated Give the kit's words (`messages`, `useKitMessages()`): a label says them, its numbers included.
   */
  locale?: string
  /**
   * Whether items outside any container fold together only when they share their neighbours (the default), so a
   * dependency graph's scattered removals stay apart. False where the top-level items share one namespace, as a database
   * schema's tables do: they fold by status and kind alone.
   */
  byNeighbours?: boolean
}

/** The side that has an item of this status. */
export const sideOf = (status: MassStatus): Side => (status === 'removed' ? 'before' : 'after')

/**
 * A fold's card label in the kit's `messages` (its English by default), counting its `kind` in its declared words
 * (`noun`): `48 tables removed` (`fold.changed`); open, `Hide 48 removed tables` (`fold.hide-changed`). A kind without
 * them is counted as written (`fold.changed-kind`): `table (48) removed`; open, `Hide removed table (48)`. A locale
 * string in place of `messages`, as the label took before, says the kit's English.
 */
export function massFoldLabel(
  count: number,
  status: MassStatus,
  kind: string,
  noun: SummaryNoun | undefined,
  open = false,
  messages: KitMessages | string = kitMessages,
): string {
  const words = givenMessages(messages)
  if (noun) return formatKitMessage(open ? 'fold.hide-changed' : 'fold.changed', {count, noun, status}, words)
  else return formatKitMessage(open ? 'fold.hide-changed-kind' : 'fold.changed-kind', {count, kind, status}, words)
}
