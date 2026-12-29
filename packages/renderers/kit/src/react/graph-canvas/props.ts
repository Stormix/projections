// The graph canvas's props, controls, pace and entity limit.
import type {Entity, Relationship} from '@githubnext/projections-schemas'
import type {EntityChange, LabelRun} from '@githubnext/projections-renderer-sdk/presentation'
import type {StatusFit, StatusPart} from '../../emphasis.js'
import type {TransitionNode} from '../../graph-transition.js'
import type {KindLineText} from '../../card-text.js'
import type {CardMetrics} from '../../card-metrics.js'
import type {RendererProps} from '../shell/props.js'
import type {FieldLine} from '../../diff/lines.js'
import {zoomControls} from '../../zoom.js'
import type {CardAccent, CardBadge} from '../../graph-canvas/badges.js'
import type {CardBand} from '../../graph-canvas/band.js'
export {graphCanvasPace, graphEntityLimit} from '../../constants/react.js'

/**
 * Zoom actions the host draws for a `GraphCanvas` (the kit's `zoomControls`);
 * pass them as `mountRenderer(…, {controls: graphCanvasControls})`. The canvas
 * opens fitted, everything in view, unless that draws text below the kit's
 * `openingFloorPx`: then it opens at that floor on its top row and scrolls.
 * Pinch and Ctrl/⌘-wheel zoom stay in the frame, and a zoomed canvas scrolls
 * to pan.
 */
export const graphCanvasControls = zoomControls

/**
 * Props of `GraphCanvas`: the renderer's own props, passed through, and how the graph lays out and labels its cards.
 * Everything but the renderer props is optional; the defaults draw every entity as a card of its kind. The callbacks
 * may be new functions on every render, written inline: the canvas compares what they return for the model's items,
 * and lays out again only when that changes.
 */
export interface GraphCanvasProps extends RendererProps {
  /** The layers' direction: `vertical` (the default) runs top to bottom, `horizontal` left to right. */
  orientation?: 'vertical' | 'horizontal'
  /**
   * Group containment-only entities into boundaries: `true` for modules
   * (architecture), or the kinds that may become boundaries.
   */
  compound?: boolean | readonly string[]
  /** Entity rows to present, for example after a search; defaults to every row. */
  visibleIds?: ReadonlySet<string> | undefined
  /**
   * A short code identifier drawn in monospace at the right of a card's kind
   * line, such as a package version. When it differs between revisions, a
   * version rolls with the card's own step, only the parts that changed
   * (`versionColumns`), and anything else crossfades; in the diff, a modified card shows
   * `was → now`, or, when only one revision has a detail, strikes it where it
   * went away and marks it new where it appeared.
   */
  detail?: ((entity: Entity) => string | undefined) | undefined
  /**
   * The data field `detail` shows, if it shows one. Where it is a presentation field of a card's pair
   * (`presentationFields`), whose differences are never a change, the diff shows the after revision's detail, unmarked;
   * while scrubbing each revision still shows its own.
   */
  detailField?: string | undefined
  /**
   * Muted, right-aligned values with units and optional card icons, after the kind and any detail.
   * The diff shows changed values as `was → now unit`; during playback each slot keeps its wider value's width.
   */
  metrics?: CardMetrics | undefined
  /**
   * Most lines a card's label takes (`titleLines`, 3, by default), by the wrap-before-truncating rule. A label longer
   * than its card holds on one line wraps between its words, after its dots, slashes and other separators, onto a
   * balanced block of up to this many lines (see `cardLabelWrapRoom`, `cardLabelLines`), and only a label that needs more is cut, keeping its end
   * (`cutKeepingEnd`); the card grows a line (`cardTextMetrics.labelLine`) for each line beyond the first either
   * revision needs, and the layout places it at that height. The graph's shared card width holds only its labels'
   * widest wrapped line, so a graph of long dotted names (`Microsoft.Extensions.Logging.Abstractions`) is narrower and
   * shows them whole. A file card's path stays on one line; a diff card's label wraps whole, however many lines it
   * takes, but its width likewise holds only the widest line of the block it wraps onto in this many lines. Pass 1
   * only where a card has no room to grow.
   */
  labelLines?: number | undefined
  /**
   * Other items a row's card presents besides its own, by their IDs, such as a project drawn on its one target
   * framework's card: the card carries them in `data-entity-aliases` (the SDK's `entityAliasesAttribute`), so the
   * host's hover, selection, filter and annotations of them find it. The card still reports its own row's ID.
   */
  aliases?: ((id: string) => readonly string[] | undefined) | undefined
  /**
   * Why a row's card is drawn in a form both of its revisions share, if it is (the kit's `unionFormMark`): a number
   * written as precisely as it takes to tell its two values apart, say, which each endpoint of an animated comparison
   * shows too, so the change never reads `2.9K → 2.9K`. The card carries the reason, and the `neutral-endpoints` check
   * lists how its endpoints differ from an unchanged comparison as exempt rather than failing them. Mark only the cards
   * that need it.
   */
  unionForm?: ((row: EntityChange<Entity>) => string | undefined) | undefined
  /**
   * Cards whose label is the renderer's own words rather than an extracted label (for example a summary card), drawn
   * in sans whole. It takes precedence over `labelRuns`.
   */
  prose?: ((entity: Entity) => boolean) | undefined
  /**
   * Each card's label as runs of code and text, each drawn, measured, wrapped and cut short in its own font. By default
   * as the extraction declares them (`labelFormat`, `labelParts`, a vocabulary's kind default, else code), one font
   * per run across a row's revisions (`rowLabelRuns`). The label's words are never read to choose a font.
   */
  labelRuns?: ((entity: Entity) => readonly LabelRun[]) | undefined
  /**
   * The request method a card's label leads with (`GET` of `GET /api/orders/{id}`), drawn as the kit's pill
   * (`SvgHttpMethod`) before the rest of the label; undefined for a card that isn't a route. Its label is measured with
   * the pill's room (`methodLabel`), so its card is sized and its label wraps and cuts as it is drawn.
   */
  method?: ((entity: Entity) => string | undefined) | undefined
  /**
   * Cards drawn compact (see `compactCard`): one quiet line, the card's icon, its label in the text font and its
   * expander, without a kind line or a status footer. For a card that stands for items with no change of their own,
   * such as a group of unchanged neighbours (`ScopeView.groups`), which can have no status to show. Asked of the row a
   * card is drawn from, so a card fading out of a view that no longer has it is drawn as it was in the view it leaves.
   */
  compact?: ((row: EntityChange<Entity>) => boolean) | undefined
  /**
   * Presentation-only cards and links that stand for no extracted entity or
   * relationship, such as a summary of collapsed items: drawn and activated
   * (through `onSelect`) like the others, but carrying no selection ID
   * (`data-graph-synthetic` instead of `data-entity-id`), so hosts never see them.
   */
  synthetic?: ((id: string) => boolean) | undefined
  /**
   * What `model` is a view of, when a renderer derives it (for example with
   * groups expanded or collapsed): while a new model of the same document is
   * laid out, the current layout stays on screen, and keyboard focus with it,
   * instead of the loading state.
   */
  source?: unknown
  /**
   * A synthetic card's accessible name and, for one that opens or closes a
   * group of cards, whether that group is open (`aria-expanded`). Defaults to
   * `Show` and the card's label.
   */
  syntheticAction?: ((entity: Entity) => {label: string; expanded?: boolean} | undefined) | undefined
  /**
   * A card's kind line (and a boundary's heading) instead of the entity's
   * kind, for example a resource type. `identifier` draws it in the monospace
   * font. `note` follows it in the text font (`aws_db_instance · Replace`).
   * The kind is the more important label: where the two don't fit, the note
   * gives way first (to the tooltip), and a kind still too long is cut at its
   * end.
   */
  kindLine?: ((entity: Entity) => KindLineText | undefined) | undefined
  /**
   * A kind's word on its cards' kind line where `kindLine` gives none, exactly as declared ("Workspace", "Data
   * source"): the renderer's own literal, since no casing is derived from a kind. The definition's declared singular
   * for the kind (`presentation.kinds.<kind>.noun`) comes first, and without either the kind line is the kind as
   * written (`entityKindLine`): the order counts and folds take (`useKindLabel`).
   */
  kindLabel?: ((kind: string) => string | undefined) | undefined
  /**
   * Cards that hold changes drawn on them rather than changing themselves, such as an unchanged card presenting
   * changed items folded into it (`aliases`): drawn neutral (`pk-holds-changes`), as a boundary holding changed cards
   * is, so change colors never nest. Its status words still say what it holds (`describeStatus`).
   */
  holdsChanges?: ((id: string) => boolean) | undefined
  /** The domain's wording of a row's change in its status footer and accessible name (see `StatusPart`). */
  describeStatus?: ((node: TransitionNode) => StatusPart[] | undefined) | undefined
  /**
   * How a card's status footer holds an explanation (`describeStatus`) wider than the card (`StatusFit`): cut short by
   * default; `fit` widens the card for it, then breaks it between words onto two lines on a diff card.
   */
  statusFit?: StatusFit | undefined
  /**
   * Entity rows to bring forward, for example what depends on the selection:
   * other cards and relationships recede. `label` says what is highlighted,
   * for people who don't see the graph, in a strip that floats over the
   * stage's foot. Passing `focus`, as `undefined` while nothing is focused,
   * keeps room for that strip from the start, so a focus never refits the
   * graph.
   */
  focus?: {ids: ReadonlySet<string>; label: string} | undefined
  /**
   * Diff mode's field changes of a modified entity, drawn inline on its card
   * (the name, then the old value struck through and the new one), which
   * grows to hold them: at most three, then a count of the rest. Values are
   * shown verbatim and whole (see `diffCardText`). `context.presentation` names the row's presentation fields
   * (`presentationFields`), to pass to `fieldLines`: a line showing one is never drawn, as its differences are never a
   * change.
   */
  changedFields?:
    | ((row: EntityChange<Entity>, context: {presentation?: ReadonlySet<string>}) => readonly FieldLine[] | undefined)
    | undefined
  /**
   * Diff mode's field changes of a modified relationship (a dependency's version range, a call's weight), drawn on the
   * card it points to after that card's own, each led by the card it comes from: in the phrase the definition declares
   * for the field (`presentation.kinds.<kind>.fields.<field>.phrase`, `@acme/web requires ^5.1.0 → ^5.2.0`), else by
   * the field's name (`← checkout version`), and by its kind when relationships of more than one kind join the two
   * cards (`← web (waits for) conditional`). By default every data field that changed (`relationshipLines`). A relationship whose ends changed is drawn as its old and new
   * routes instead. `false` draws none, for a renderer that shows them another way. It is given the row's presentation
   * fields (`presentationFields`), to pass to `relationshipLines` so a label repeating one gives way to nothing.
   */
  changedRelationshipFields?:
    | ((row: EntityChange<Relationship>, context: {presentation?: ReadonlySet<string>}) => readonly FieldLine[] | undefined)
    | false
    | undefined
  /**
   * Short facts drawn as badges in rows under a card's text, such as a data field's values: the card grows a row for
   * each row of badges either revision needs. They crossfade with the card's own step when they change; in the diff,
   * badges a modified card gained or lost are marked added or removed. A badge is code, in monospace (`network`), or
   * `{text, prose: true}` for human words, in sans (`property tests`).
   */
  badges?: ((entity: Entity) => readonly CardBadge[] | undefined) | undefined
  /** A recessed section after badges and before the footer. Return full rows for each revision, not just visible items. */
  band?: CardBand | undefined
  /** Whether the subtitle is a source location, set in monospace. */
  sourceSubtitle?: ((entity: Entity, subtitle: string) => boolean) | undefined
  /**
   * A few words under a card's label, such as what the entity is for: human text in sans, wrapped to the card on at
   * most `subtitleMetrics.lines` lines and ending in an ellipsis when longer (the tooltip has it whole). The card grows
   * a line for each line either revision needs; a changed one crossfades with the card's own step.
   */
  subtitle?: ((entity: Entity) => string | undefined) | undefined
  /**
   * A small icon before a card's kind line, and before a boundary's heading, that says at a glance what the entity
   * is: a name in `cardIconNames` (a subject of the SDK's icon vocabulary, such as `package`, `job` or `schema`, which
   * draws the host's icon for it, or a Lucide name such as `terminal`), drawn 14 units square in the muted text color,
   * always beside the kind line's word. Any other name draws nothing, so a renderer may pass a data field's value as it is; the kind line
   * keeps room for the icon wherever either revision has one. A changed icon crossfades with the card's own step;
   * the diff shows the After revision's.
   */
  icon?: ((entity: Entity) => string | undefined) | undefined
  /** A card's accent: a band in its paint along the card's leading edge, its meaning in the card's accessible name. */
  accent?: ((entity: Entity) => CardAccent | undefined) | undefined
  /** A relationship's paint while its change isn't emphasized, such as a color per relationship kind. */
  relationshipColor?: ((relationship: Relationship) => string | undefined) | undefined
  /**
   * What the next view of the same document (`source`) keeps in place, when the person changed the view by activating
   * a card, such as a summary card that expands its group: see `GraphAnchor`. Pass a new object for each activation.
   */
  anchor?: GraphAnchor | undefined
  /**
   * Whether the Changes scope draws each group of identical changes as one card that counts them and opens in place
   * (`identicalChangeGroups`, drawn by `foldIdenticalChanges`): the same change to items of one kind, such as one
   * middleware call added to 40 routes. Every member is still a change of its own: the card presents them all to the
   * host (`aliases`), and opening it draws each one. `true` by default; `false` draws every change on its own card.
   */
  groupIdenticalChanges?: boolean | undefined
}

/**
 * The card a person activated to change the view, and what stands in its place in the next view: the same card, or
 * the one that replaces it (the boundary a summary card expands into). When the next view is laid out, the canvas keeps
 * the zoom, keeps `to`'s top left corner where `from`'s was on screen, and moves the cards from where they were to
 * where they go while the cards the view reveals fade in.
 */
export interface GraphAnchor {
  /** The activated card's ID, in the view drawn when it was activated. */
  from: string
  /** The ID of what stands in its place in the next view. */
  to: string
}
