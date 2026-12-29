// The kit's renderer shell: what a renderer component receives (`RendererProps`), the hooks its components reach the
// shell through, and `mountRenderer`, which connects it to its host.

import type {DomainSchema, Entity, Extraction, ExtractionOf, Relationship} from '@githubnext/projections-schemas'
import type {
  AcceptedExtraction,
  RendererAccepts,
  ColorMode,
  ComparisonMode,
  ControlValue,
  DetailsSection,
  InitPayload,
  RendererCapabilities,
  RendererFocus,
  RendererControl,
  RendererEnvironment,
  RendererLegend,
  RendererOptions,
} from '@githubnext/projections-renderer-sdk/protocol'
import type {EntityChange, SentenceSplitter, SubjectPresence, SummaryNouns} from '@githubnext/projections-renderer-sdk/presentation'
import type {SummaryFacts, SummaryNounsOf} from '../../summary.js'
import type {EmphasisOf} from '../../emphasis.js'
import type {ComparisonModel} from '../../model.js'
import type {ScopedParts, ScopeView} from '../../scope.js'
import type {ScheduledStep} from '../../timeline.js'
import type {NoRendererWords, RendererCatalog, RendererWords} from '../messages.js'

/**
 * The extraction type a renderer receives: `RendererProps<'database/v0'>` types a renderer of one domain
 * schema, `RendererProps<typeof accepts>` one that accepts several or a vocabulary, and `RendererProps` one
 * of any extraction.
 */
export type RendererExtraction<T extends DomainSchema | readonly RendererAccepts[] | undefined> = T extends DomainSchema
  ? ExtractionOf<T>
  : T extends readonly RendererAccepts[]
    ? AcceptedExtraction<T>
    : Extraction

/** Everything a kit renderer component receives for one host state. */
export interface RendererProps<T extends DomainSchema | readonly RendererAccepts[] | undefined = undefined> {
  /** The host's `init` message as received: the extraction, or both revisions and their comparison. */
  init: InitPayload<RendererExtraction<T>>
  /** `init` resolved for presentation (see `createModel`): rows keyed by identity, built once per document. */
  model: ComparisonModel<RendererExtraction<T>>
  /** Whether this is a comparison (`init.mode === 'comparison'`). */
  comparing: boolean
  /**
   * Whether the host presents this comparison in `diff` mode: one static
   * frame showing both subjects, with no progress (`progress` stays 1 and
   * `schedule` is empty). Draw the renderer's own static comparison;
   * `highlighting` is the host's change emphasis for it (1 unless the host
   * turned highlighting off).
   */
  diff: boolean
  /** The comparison mode the host announced in `init`, if any. */
  comparisonMode: ComparisonMode | undefined
  /**
   * Set while this frame is one held pane of side by side or swipe (`RendererEnvironment.pane`): it shows only that
   * revision, which the host labels, so leave out narration of the transition such as step captions. A pane is a static
   * comparison that marks only its side's changes (`paneShows`); the kit's components read it (`useHeldPane`).
   */
  pane: 'before' | 'after' | undefined
  /**
   * Where the host wants the opening view (`InitPayload.focus`); undefined when it asks for none, and the view opens
   * at its start. The shell scrolls the first focused item of a list into view itself; a renderer that places its own
   * view (`useStageZoom`) frames what it names.
   */
  focusRequest: RendererFocus | undefined
  /**
   * The Changes scope, while the host shows a comparison's changes and their context (`changesScope`): its `shown`
   * items, with the parts the person opened (`expand`). A list folds the rest (`useFolds`, `Fold`); a canvas that
   * declares `MountOptions.scope` `subset` receives a `model` of only what is shown and lays that out. Nothing is
   * faded: what is shown is drawn at full strength, and what isn't takes no room. Undefined while every item is shown.
   */
  scope: ScopeView | undefined
  /**
   * Whether the host has said what it shows (its filter, and with it the scope). Until it does, every item is drawn,
   * provisionally: a canvas that moves between layouts of the scope doesn't move from that one, so the first scope the
   * host chooses is drawn at once rather than pared down to. Undefined where no host filter is wired (treat it as said).
   */
  filtered?: boolean | undefined
  /**
   * Where what the projection describes exists: in the extraction, or on each side of the comparison and how the
   * comparison changes it (`added`, `removed`, `absent` on both sides, or `present`), with the missing inputs that say
   * so (`subjectPresence`). In a held pane or an extraction the shell draws an absent side itself (`AbsentDomain`) unless
   * `MountOptions.absent` is `renderer`; a renderer that draws its sides through a transition draws `AbsentDomain` for
   * an absent side where it would say it is empty.
   */
  presence: SubjectPresence
  /** 0 (before) to 1 (after); always 1 for an extraction. */
  progress: number
  /**
   * Host-chosen change emphasis, exactly 0 at both endpoints and for
   * extractions. Use `emphasis(row)` for a change's own emphasis: it is scoped
   * to the change's step.
   */
  highlighting: number
  /**
   * A change's emphasis now: 0 until its comparison step begins, then the
   * host's highlighting; in a held pane, the host's highlighting for a change
   * on its side and 0 for the other side's (see `stepEmphasis`). Pass the row
   * ID as the second argument when the object passed has none.
   */
  emphasis: EmphasisOf
  /**
   * How far a change's sign has grown in now, 0 to 1, for `Chip`'s `sign`: 0 at both endpoints and before its step,
   * rising on the same clock as `emphasis` but whatever the host's highlighting, so turning highlighting off never
   * resizes a chip; 1 in the diff, 0 in a held pane (see `stepSigns`).
   */
  sign: EmphasisOf
  /**
   * The host's playback direction (`ProgressPayload.direction`): 1 toward After, -1 back toward Before. Always 1 for
   * an extraction and in diff mode. `schedule` is already ordered for the direction the transition presents.
   */
  direction: 1 | -1
  /**
   * The comparison's steps on the progress axis for the direction this
   * transition presents (see `DirectionLatch`). Empty for extractions.
   */
  schedule: ScheduledStep[]
  /** Definition renderer name the host matched, for example `graph-horizontal`. */
  rendererName: string
  /** The selected item's ID (an entity row ID, or a part's `data-entity-id`), or `null` when nothing is selected. */
  selectedId: string | null
  /**
   * Increments for every host `select` message, so a renderer can tell the host selected again: the same item, or one
   * it left and came back to before the renderer drew in between. `selectedId` alone can't say so, since React draws
   * selections that arrive together once, with the last.
   */
  selectionVersion: number
  /**
   * The entity the host says is hovered, in this frame or another pane, or
   * `null`. The shell already marks its elements with
   * `data-projections-hovered`; use this only for richer hover presentation.
   */
  hoveredId: string | null
  /**
   * Selects an item, as the person activating it: activating the selected item again clears the selection, as an
   * `aria-pressed` toggle does, and `null` clears it. The shell also clears the selection when the person clicks the
   * renderer's background, and toggles an item when they click its element anywhere outside a control.
   */
  onSelect: (id: string | null) => void
  /** Ask the host to navigate to source evidence; the host decides. */
  onOpen: (path: string, line?: number) => void
  /**
   * Report step boundaries where a host may hold, for renderers with their own timing, and optionally how many step
   * slots the presentation spans (`timelineSlots`).
   */
  reportSteps: (ends: readonly number[], slots?: number) => void
  /**
   * The value of every declared control (from `MountOptions.controls` or
   * `declareControls`), defaults filled in. The host draws the controls and
   * sends their values; renderers draw no settings controls of their own.
   */
  controls: Record<string, ControlValue>
  /**
   * Replaces the declared controls, for controls that depend on the document
   * (for example a filter listing its kinds). Repeated identical declarations
   * are ignored.
   */
  declareControls: (controls: readonly RendererControl[]) => void
  /**
   * Sets a declared control from the renderer's own content, as the person changed it there (a sortable column
   * header): the host applies it as if they had set it in its settings, remembers it and sends it back in `controls`.
   * The new value shows at once.
   */
  setControl: (id: string, value: ControlValue) => void
  /** Subscribes to the host's `action` messages for declared action controls; returns an unsubscribe function. */
  onAction: (listener: (id: string) => void) => () => void
  /**
   * Reports the legend the host draws once beside every pane (an empty one
   * clears it). Renderers draw no legend of their own; repeated identical
   * legends are ignored.
   */
  reportLegend: (legend: RendererLegend) => void
  /**
   * Names the document's kinds in the host's summary bar, replacing `MountOptions.nouns` (see `useSummaryNouns`). The
   * shell counts every kind and posts the summary itself; without nouns, the host words kinds from their names.
   */
  declareNouns: (nouns: SummaryNouns | undefined) => void
  /** The host's latest `options`, such as `showRelationships`; empty until it sends any. */
  options: RendererOptions
  /** Icon overrides declared by the definition for its entry points. */
  kindIcons?: ReadonlyMap<string, string> | undefined
  /** The frame's width and the host window's height, CSS px, as the host last reported them; undefined until then. */
  viewport: {width: number; height: number} | undefined
  /** Whether the person prefers reduced motion: present each frame without decorative movement. */
  reducedMotion: boolean
  /** BCP 47 locale for formatting numbers and dates, for example `en-US`. */
  locale: string
  /** The host theme's color mode, for colors a renderer computes itself (see `categoryPalette`). */
  colorMode: ColorMode
  /** The host's current theme, motion preference, locale and pane: `init`'s, or a later `environment`'s. */
  environment: RendererEnvironment
  /**
   * Asks the host for a built-in renderer's document, to run nested (`embedRenderer`); rejects with the host's reason
   * when it supplies none (see `RendererClient.requestDocument`).
   */
  requestDocument: (name: string) => Promise<string>
}

/** What `MountOptions.details` is given besides the selected row. */
export interface DetailsContext {
  /** The selection ID the details are for: the row's, or a part's of it (`data-entity-id`). */
  id: string
  /** The whole document (`RendererProps.model`). */
  model: ComparisonModel
  /** Whether this is a comparison. */
  comparing: boolean
  /** The value of every declared control. */
  controls: Record<string, ControlValue>
  /** The definition renderer name the host matched. */
  rendererName: string
}

/**
 * A renderer's own details of a selected row (`MountOptions.details`): the sections the host shows in its details of
 * it instead of its raw `data`, or `undefined` (or none) for the host's own. `row` has the item on each side it has
 * (`sidesOf`), so a comparison's details say what changed in the kit's one vocabulary (`detailLines`, `detailPassage`,
 * `detailField`).
 */
export type DetailsOf = (row: EntityChange<Entity | Relationship>, context: DetailsContext) => readonly DetailsSection[] | undefined

/**
 * How many step slots of playback each step takes in a renderer (`MountOptions.stepSlots`), in the order given: `steps`
 * are the forward steps (`travel` 1) or an explicit reverse order's (`travel` -1), `model` the model the renderer
 * presents and `controls` the value of every declared control. An entry left out keeps the step at one slot.
 */
export type StepSlotsOf = (
  steps: readonly ComparisonModel['steps'][number][],
  context: {model: ComparisonModel; controls: Record<string, ControlValue>; travel: 1 | -1},
) => readonly (number | undefined)[]

/**
 * How `mountRenderer` connects a renderer component to its host. `W` is the renderer's own English words
 * (`defineMessages`), whose IDs `messages` and `catalogs` may word beside the kit's.
 */
export interface MountOptions<W extends RendererWords = NoRendererWords> {
  /** Bundle name, used for `data-renderer` on the root element. */
  name: string
  /**
   * What the renderer supports, declared to the host in `ready` (see `RendererCapabilities`); the shell adds the
   * interaction capabilities unless `interactions` is `false`.
   */
  capabilities: RendererCapabilities
  /**
   * The extractions the renderer presents, the same list its `vite.config.ts` passes to `rendererConfig`.
   * An extraction outside it shows a failure naming what the renderer accepts. Omit it to accept any.
   */
  accepts?: readonly RendererAccepts[]
  /**
   * `schedule` (default) reports the end of each scheduled step to the host;
   * `manual` leaves it to the component through `reportSteps`.
   */
  steps?: 'schedule' | 'manual'
  /**
   * How many step slots of playback each comparison step takes (`StepSlotsOf`, `PresentedStep.slots`): 0 for a step
   * that changes nothing the renderer draws, such as one whose rows it folds into another step's change, which then
   * takes no time (no window, hold or step end), or more than 1 for a step whose motion needs longer. The shell applies
   * it before scheduling, so the step ends and slots it reports, the emphasis and `RendererProps.schedule` all follow
   * it. Omit it for one slot per step.
   */
  stepSlots?: StepSlotsOf
  /** Controls the host draws for this renderer, declared in `ready` (see `declareControls` for document-dependent ones). */
  controls?: readonly RendererControl[]
  /**
   * The renderer's reviewed exceptions to the `unchecked-surfaces` check, in one place: each CSS selector names
   * something it draws outside the kit's marked primitives (a line, band or status of its own) and maps to why. The
   * check reports what they match as exempt, with the reason, rather than failing. Prefer the kit's primitives.
   */
  uncheckedSurfaces?: Readonly<Record<string, string>>
  /**
   * The renderer's words for extraction kinds in the host's summary bar (`SummaryNouns`), for every document; see
   * `nounsOf` for words that depend on the document, and `declareNouns` for words the picture declares.
   */
  nouns?: SummaryNouns
  /**
   * The renderer's words for the summary bar computed from the document (`SummaryNounsOf`), refining `nouns` once the
   * document is read: each kind takes its words here where these give any, else from `nouns` (`refinedNouns`). The shell computes them from the whole model whether the renderer's picture or `NoChanges` is
   * drawn, so the summary's words don't depend on either; `declareNouns` still replaces them from the picture.
   */
  nounsOf?: SummaryNounsOf
  /**
   * What the projection describes, as a noun as written mid-sentence ("workflow", "schema", "API"), for the state of a
   * revision that doesn't have it (`AbsentDomain`): "No workflow at this revision". Without it, "Not in this revision".
   * A title that starts with it uses `subjectLabel`, else the noun as written. The Changes scope of a
   * comparison without changes (`NoChanges`) doesn't read it: it says what the definition declares
   * (`presentation.noun`, else its title), as the host and the CLI do.
   */
  subjectNoun?: string
  /**
   * `subjectNoun` as it starts a title, exactly as declared ("Workflow"): "Workflow not added yet", "Workflow
   * removed". Without it, the noun as written ("workflow removed"); no casing is derived from it.
   */
  subjectLabel?: string
  /**
   * Who draws a revision without what the projection describes (`RendererProps.presence`) in a held pane or an
   * extraction: `shell` (the default) draws `AbsentDomain` in place of the component; `renderer` leaves it to the
   * component, for one whose empty state already says why.
   */
  absent?: 'shell' | 'renderer'
  /**
   * The renderer's domain facts for the host's summary bar (`SummaryFacts`), computed from the document and the
   * control values whenever either changes, and posted after the kind counts. A renderer draws no summary line of its
   * own: what it would count goes here.
   */
  facts?: SummaryFacts
  /**
   * The renderer's own details of the selected item (`DetailsOf`), for the host's details card and docked details: the
   * prose, lists and values the picture keeps out of the overview (a rule's full clauses, a prompt, a grader's setting),
   * in the renderer's words and with their changes, instead of the item's raw `data`. The shell sends them for the
   * selection whenever it, the document or the controls change (`RendererClient.details`); a part's selection is
   * described by the row it belongs to. Hosts draw them in their own design system; one before it ignores them.
   */
  details?: DetailsOf
  /**
   * How the Changes scope reaches the renderer. `fold` (the default): `model` holds every item and the renderer folds
   * what `scope` leaves out, as a list does. `subset`: `model` holds only what the scope shows (`scopedModel`), with the
   * shown entities' `parts` left out, kept whole or folded, so a canvas lays out only that; `scope.all` holds every
   * item. The kit adds, as context, each changed entity's owner when nothing else shown relates to it (the one entity
   * every relationship into it comes from, whatever relationships leave it: a changed event's publisher; and
   * whatever its kind: a changed flag's command) and the containers of everything shown (`placingContext`), so no
   * change floats without the item it belongs to, and keeps the connection rule (`connectingContext`): a card it draws
   * keeps a line whenever All draws one, through its unchanged neighbours, one step out (an endpoint whose style changed
   * keeps `IRepository → CatalogItem`). With `groups`, a canvas that draws group cards (the graph canvas) gets the
   * neighbours nothing else needs as one card per card, direction and relationship kind (`NeighbourGroup`: `3 unchanged
   * packages`), which `scope.expand` opens; without it, every neighbour is drawn. A subset renderer that needs more to
   * place a change than its relationships' endpoints, owners and containers (a
   * package's path from the workspace, a selector's probe and hook) returns those items' row IDs from `context`, given
   * every item, the changes in scope and its renderer name; they show as context. The kit tells the host what it adds
   * (`RendererClient.scope`), so the host doesn't count it among what the Changes scope hides. Passing it declares the
   * `changesScope` capability; a renderer that folds `RendererProps.scope` without it (`useFolds`, `DataTable`) declares
   * `capabilities: {changesScope: true}`. Without either, the host opens comparisons on All and offers no Changes scope.
   */
  scope?:
    | {layout: 'fold'}
    | {
        layout: 'subset'
        parts?: ScopedParts
        context?: (all: ComparisonModel, changes: ReadonlySet<string>, renderer: string) => Iterable<string>
        groups?: boolean
      }
  /**
   * The renderer's own wording of the kit's fixed words, by ID (`kitMessages`, `KitMessageId`): the table's `Change`
   * heading, the status words (`status.added`), an absent revision's titles and the rest. Each ID left out keeps its
   * English. The kit's components read them through `useKitMessage`. A message with arguments (`KitMessageArguments`:
   * a count, a noun, a name) is replaced with MessageFormat 2 that takes the same arguments; one that doesn't keeps its
   * English and logs an error (`kitMessageProblems`).
   *
   * ```tsx
   * mountRenderer(View, {name: 'catalog', capabilities, messages: {'status.added': 'Añadido', 'table.change-heading': 'Cambio'}})
   * ```
   */
  messages?: RendererCatalog<W>
  /**
   * Catalogs by BCP 47 locale, each the kit's words and the renderer's own (`words`) in one language, typed by their
   * English, so an ID neither has fails to type-check (and to mount):
   * `{fr: {'status.added': 'Ajouté', 'tools.heading': 'Outils'}}`. The frame's locale (the viewer's) chooses among them
   * one message at a time: its locale (`fr-CA`), each shorter tag (`fr`), then English. An override in `messages`
   * comes before a catalog, message by message. Catalogs are data the renderer's build imports (a `messages.fr.ts`
   * beside its English): nothing loads one at run time.
   */
  catalogs?: Readonly<Record<string, RendererCatalog<W>>>
  /** The renderer's own English words (`defineMessages`), which `useMessage` says and `messages` and `catalogs` word. */
  words?: W
  /**
   * Splits every passage the renderer draws into sentences (`PassageDiff`, and `useSentenceSplitter` for passages of
   * your own) in place of the SDK's own rules, such as `nlcstSplitter(ParseEnglish)` from `parse-english`. A
   * `SentenceSplitterProvider`, or a component's own `sentenceSplitter`, still wins where given.
   */
  sentenceSplitter?: SentenceSplitter
  /**
   * Hover, anchors, scroll mirroring, the host's filter and annotation badges through `connectInteractions` over
   * elements carrying `data-entity-id` (default on). `false` opts out and
   * declares none of the interaction capabilities.
   */
  interactions?: false
}

/**
 * What a view module may export as `options` beside its `View`, for the entry `rendererConfig({view})` generates: the
 * mount options other than the name, capabilities and accepted extractions, which `rendererConfig` declares.
 *
 * ```tsx
 * export const options: ViewOptions = {nouns: {service: {singular: 'service', plural: 'services'}}}
 * ```
 */
export type ViewOptions<W extends RendererWords = NoRendererWords> = Omit<MountOptions<W>, 'name' | 'capabilities' | 'accepts'>
