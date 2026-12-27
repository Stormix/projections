// The kit's fixed words, one catalog: each message has a stable ID and its English default, and is a whole message,
// never a fragment put together with others. A renderer replaces any of them through `MountOptions.messages`, and the
// kit's components read them through `useKitMessage`. The IDs are the contract: renaming or removing one is a breaking
// change, and a new word the kit shows gets one here.
//
// Only messages without arguments are here so far. Those with arguments (a count, a name, a noun) still say their
// English until the kit has a message format for them; the guide to the kit's words lists each as a whole sentence
// with its arguments (docs/guides/renderer-kit-words.md). Don't compose new sentences from fragments meanwhile.
import {generatedLabel, generatedTitle, noChangesWords, variedBeyondLabel} from '@githubnext/projections-renderer-sdk/presentation'

/** The kit's fixed words by stable ID, in English: what every renderer shows unless it replaces one (`MountOptions.messages`). */
export const kitMessages = {
  /** A change's status: an added item. */
  'status.added': 'Added',
  /** A change's status: a removed item. */
  'status.removed': 'Removed',
  /** A change's status: a modified item. */
  'status.modified': 'Modified',
  /** A change's status: a renamed item whose content is unchanged. */
  'status.renamed': 'Renamed',
  /** A change's status: an unchanged item. */
  'status.unchanged': 'Unchanged',
  /** A renamed and added item's change, in titles and accessible names (`describeChange`). */
  'status.renamed-and-added': 'Renamed and added',
  /** A renamed and removed item's change, in titles and accessible names (`describeChange`). */
  'status.renamed-and-removed': 'Renamed and removed',
  /** A renamed and modified item's change, in titles and accessible names (`describeChange`). */
  'status.renamed-and-modified': 'Renamed and modified',
  /** The volatile marker's accessible name and tooltip (`VariedMarker`). */
  'status.varied-beyond-tolerance': variedBeyondLabel,
  /** The heading of a table's column of changes (`DataTable`). */
  'table.change-heading': 'Change',
  /** An absent revision's title without a noun, where the comparison neither adds nor removes it (`AbsentDomain`). */
  'absent.not-in-revision': 'Not in this revision',
  /** An absent revision's title without a noun, before a change that adds it. */
  'absent.not-added-yet': 'Not added yet',
  /** An absent revision's title without a noun, after a change that removes it. */
  'absent.removed': 'Removed',
  /** What an absent revision says when it can't name its missing inputs. */
  'absent.explanation': "What this projection describes doesn't exist at this revision.",
  /** What an absent revision says when it can't name its missing inputs, before a change that adds them. */
  'absent.explanation-adds': "What this projection describes doesn't exist at this revision. This change adds it.",
  /** What an absent revision says when it can't name its missing inputs, after a change that removes them. */
  'absent.explanation-removes': "What this projection describes doesn't exist at this revision. This change removes it.",
  /** What a comparison without changes says below its heading (`NoChanges`), as the host and the CLI say it. */
  'no-changes.explanation': noChangesWords({title: ''}).detail,
  /** A renderer's empty state's default title (`EmptyDomain`). */
  'empty.no-visible-entities': 'No visible entities',
  /** The default title of a legend of entity kinds (`KindLegend`). */
  'legend.entity-kinds': 'Entity kinds',
  /** The default accessible name of a list of relationships (`RelationshipList`). */
  'relationships.list': 'Relationships',
  /** The title shown when the renderer couldn't connect to its host. */
  'failure.not-connected': 'Renderer not connected',
  /** The title shown when the host's document couldn't be read for presentation. */
  'failure.comparison': 'This comparison could not be presented',
  /** The title shown when the renderer failed while drawing (`RendererBoundary`). */
  'failure.presentation': 'This presentation could not be rendered',
  /** What follows a drawing failure's message. */
  'failure.presentation-fallback': "The host's table and text views remain available.",
  /** The graph canvas's scrolling region's accessible name. */
  'graph.scrollable': 'Scrollable graph',
  /** What the graph canvas says while it lays out. */
  'graph.laying-out': 'Laying out the graph…',
  /** The graph canvas's title when an extraction has no entities. */
  'graph.empty': 'No entities to show',
  /** What the graph canvas says below `graph.empty`. */
  'graph.empty-explanation': 'This extraction has no entities.',
  /** The graph canvas's title when a comparison has no entities at the current point. */
  'graph.empty-at-point': 'No entities at this point',
  /** What the graph canvas says below `graph.empty-at-point`. */
  'graph.empty-at-point-explanation': 'Move the timeline to see the other state.',
  /** The accessible name of the graph canvas's list of shared dependencies. */
  'graph.shared-dependencies': 'Shared dependencies',
  /** The accessible name of the list of relationships one arrow stands for. */
  'graph.one-arrow-relationships': 'Relationships drawn as one arrow',
  /** The mark beside a generated field's name (`GeneratedMark`). */
  'generated.label': generatedLabel,
  /** The generated mark's tooltip. */
  'generated.title': generatedTitle,
  /** The heading of a changed generated passage's Before side. */
  'generated.before': 'Before',
  /** The heading of a changed generated passage's After side. */
  'generated.after': 'After',
  /** What a generated passage's side says when that side has none. */
  'generated.none': 'None',
  /** The toggle that shows a regenerated passage's Before wording. */
  'generated.before-wording': "Before's wording",
  /** The toggle that shows a regenerated passage's After wording. */
  'generated.after-wording': "After's wording",
  /** The toggle that shows a changed generated passage as a word diff. */
  'generated.word-diff': 'Word diff',
  /**
   * The mark between removed text and the added text that replaces it in an inline diff, where the two would otherwise
   * touch and read as one (`ReplacedBy`): `20 → 25`, not `2025`. A sign drawn for sighted readers only.
   */
  'inline-diff.replaced-by': '→',
  /** What assistive technology hears for an empty cell of a matrix grid, by default (`MatrixGrid`). */
  'matrix.vacant': 'None',
  /** What assistive technology hears for a filled cell of a matrix grid without an item of its own, by default. */
  'matrix.present': 'Present',
} as const

/** A stable ID of one of the kit's fixed words (`kitMessages`). */
export type KitMessageId = keyof typeof kitMessages

/** Every one of the kit's fixed words, by ID: the English defaults with a renderer's replacements applied. */
export type KitMessages = Readonly<Record<KitMessageId, string>>

/** Whether `key` is the ID of one of the kit's fixed words. */
export function isKitMessageId(key: string): key is KitMessageId {
  return Object.hasOwn(kitMessages, key)
}

/** The ID of every one of the kit's fixed words, in the catalog's order. */
export const kitMessageIds: readonly KitMessageId[] = Object.keys(kitMessages).filter(isKitMessageId)

/** The words a renderer may leave blank, because blank means something there: a legend without a title. */
const blankable: ReadonlySet<KitMessageId> = new Set(['legend.entity-kinds'])

/** Whether `override` replaces the English for `id`: a string, and not blank unless blank means something there. */
function replaces(id: KitMessageId, override: unknown): override is string {
  if (typeof override !== 'string') return false
  return override.trim() !== '' || blankable.has(id)
}

/**
 * The kit's words with `overrides` replacing the English defaults: each ID takes the override it has, and every ID
 * without one keeps its English, as does one whose override isn't a string or is blank (but `legend.entity-kinds`,
 * which blank leaves out).
 */
export function resolveKitMessages(overrides: Partial<Record<KitMessageId, string>> | undefined): KitMessages {
  if (!overrides) return kitMessages
  const resolved: Record<KitMessageId, string> = {...kitMessages}
  for (const id of kitMessageIds) {
    const override = overrides[id]
    if (replaces(id, override)) resolved[id] = override
  }
  return resolved
}
