// The built-in checks, their titles and descriptions; the driver they run through is in driver.ts.
import {openingFloorPx} from '@githubnext/projections-renderer-sdk/presentation'
import type {CheckId} from '../types.js'

export type {CheckDriver, CheckOptions} from './driver.js'

/** Each built-in check's short title, as the Inspector and test reports name it. */
export const checkTitles: Record<CheckId, string> = {
  'neutral-endpoints': 'Neutral endpoints',
  'step-holds': 'No motion inside step holds',
  'highlight-scope': 'Per-step highlighting scope',
  'diff-changes': 'Every change shown in diff mode',
  'diff-neutral': 'Unchanged items neutral in diff mode',
  'diff-clipping': 'Nothing clipped in diff mode',
  affordances: 'Affordances inside their unit',
  rings: "Rings on the item's own edge",
  legend: 'Legend drawn by the host',
  summary: 'Summary counts and facts match the documents',
  'drawn-reported': 'Says what it draws with every paint',
  'phone-overflow': 'No horizontal overflow at phone width',
  'stage-overflow': 'No horizontal overflow at desktop and gallery widths',
  selection: 'Selection round trip',
  'read-only': 'Nothing to select or hover in a read-only view',
  'still-controls': 'No controls in a still image',
  identifiers: 'Identifiers in a monospace font',
  'stable-layout': 'No layout shift from change status',
  'status-text': 'Change status as text',
  'quiet-endpoints': 'No status text at the endpoints',
  'extraction-status': 'No status room in an extraction',
  'card-insets': "A card's content inset equally top and bottom",
  'header-counts': 'Header counts match the rows listed',
  'scope-hidden': 'Nothing drawn is counted hidden',
  'scope-switch': 'Switching scope moves the picture',
  'content-top': 'Content starts at the top of the frame',
  'stage-insets': 'Cards inset equally on all four sides',
  'stage-frame': 'Nothing frames the stage',
  'foot-clear': "Content scrolls clear of the stage's foot",
  'opens-fitted': 'Opens fitted, or at the readable text floor',
  'opens-at-start': 'Opens at its start, unless asked for a focus',
  relationships: 'Relationships drawn',
  palette: 'Colors from the theme',
  'stage-surface': 'Content on the stage surface',
  'type-scale': 'Text on the type scale',
  spacing: 'Spacing, radii and borders on the scale',
  'nested-accents': 'Change hues never stack',
  'dashes-removed': 'Dashes mean removed',
  'frame-edges': 'Rounded edges drawn over what fills their corners',
  'region-insets': 'Room between a change region and its lines',
  'label-centring': 'Labels centred on their capitals',
  'centred-pixels': 'Centred on whole pixels',
  'text-breaks': 'Lines break between words',
  'kind-lines': 'Kind labels cut at their end, after their note',
  'subject-icons': 'Subject icons beside their words, never in rows',
  'label-lines': "Names on their value's first line",
  'wrap-before-cut': 'Text wraps before it is cut',
  'link-routes': 'Links routed around cards',
  'link-craft': 'Links clear of boundaries, with room for their arrowheads',
  'link-shape': 'Links drawn square, with standard turns',
  'status-glyphs': 'Change status drawn with icons, never text glyphs',
  touching: 'Nothing touches',
  'repeated-headers': "Cells don't repeat their headings",
  'status-bands': 'Card status in a footer band',
  'pane-marks': "Each pane marks its own side's changes",
  'unchecked-surfaces': 'Edges, bands and labels drawn by checked primitives',
  'chip-density': 'Chips used sparingly',
  'mixed-treatments': 'One emphasis per line',
  'changes-shown': 'Every modification shows what changed',
  'change-values': 'Changed values read as values, never JSON',
  'code-font': 'Code in monospace, words in sans',
}

/** Each built-in check's contract: what a renderer must do to pass it, in a sentence or two. */
export const checkDescriptions: Record<CheckId, string> = {
  'neutral-endpoints':
    "In animated mode, at progress 0 and 1 every entity is painted exactly as in an unchanged comparison of that revision: no change emphasis, status colors or badges. Skipped without animated mode: a held pane marks its side's changes (pane-marks). Categorical colours (`data-projections-category`) may be ranked over both revisions, but each category keeps one colour from Before to After. Likewise a shared scale (`data-projections-scale`, the kit's `sharedScale`) and a list in the union's order (`data-projections-order`, `sharedOrder`) may be taken over both revisions: each scale's marks then differ from the unchanged comparison by one factor, and the list's items are compared in any order. " +
    "Text marked as describing the view around an item (`data-projections-context`, the SDK's `contextAttribute`), such as a count of what else the view shows, isn't compared. " +
    "A unit drawn in a form both revisions share (`data-projections-union-form`, the kit's `unionFormMark`, with its reason), such as a card with room for rows only the other revision has, is listed as exempt with its reason rather than failed.",
  'step-holds': 'Around every hold the renderer reports, and while progress stays at it, nothing moves, fades or repaints.',
  'highlight-scope':
    'After each step, only entities that step or an earlier one changed are emphasized; no step pre-tints later changes, and items that varied only within tolerance are never emphasized.',
  'diff-changes':
    'In diff mode every changed entity is drawn, by its own element or by a card that presents it in data-entity-aliases, and drawn differently from how an unchanged comparison of its revision draws it.',
  'diff-neutral':
    "In diff mode, entities no change touches, including those that varied only within tolerance, are painted exactly as in an unchanged comparison of the after revision. Text marked as describing the view around an item (`data-projections-context`) isn't compared.",
  'diff-clipping':
    "In diff mode, at full and phone width, no element cuts off its own content (overflow hidden or clip with more content than fits), no ancestor's overflow cuts part of a glyph (a box trimmed to its capitals and baseline that hides its overflow cuts its descenders), no line of text runs past the side of the box holding it (a line number wider than its gutter), no box that cuts its text with an ellipsis draws it before its start, where it hides it (an inherited negative text-indent), no item's text is drawn past its top or bottom over another item (a row that keeps a fixed height while its text wraps), and, at full width, nothing pinned in a scroll box (`position: sticky`) covers text (a table's Change column over a cell).",
  affordances:
    'Hover, selection and keyboard focus draw inside their unit; nested parts are tinted, never outlined; an SVG element never takes an outline, and keyboard focus always changes what is painted.',
  rings:
    "Hover, selection and keyboard focus ring each unit as styling on its own element (an outline inside an HTML unit, the stroke of an SVG unit's data-projections-edge shape), and the unit owns the item's visible edge: no wrapper around it, no edge outside its box, no positioned descendant over its ring, no second edge, no ring of the renderer's own. Each failure names the fix. Checked in the default mode and the diff.",
  legend:
    'The renderer draws no legend in its frame; the legend it sends the host describes the whole document, so it is the same at every progress.',
  'drawn-reported':
    "Before it acknowledges painting a document, the renderer says what it draws (the renderer message `drawn`): the cards, rows, groups and bands it lays out after its folds and the Changes scope, and how many of them it draws as changes. Hosts and tools judge whether a picture can be read by it, never by counting what is on the page. Whether what it reports matches its picture is the renderer's to test: a view that aggregates (a chart of line kinds over languages) can rightly draw no change for a comparison that has some. Kit renderers report the kit's cards, tables, groups and folds; a renderer reports what it lays out otherwise with the kit's `useDrawnPart`, or the SDK's `client.drawn`.",
  summary:
    "When the renderer sends a summary for the host's summary bar, each count figure's count (and, in a comparison, its added, removed and modified counts) is the documents' own for its kind: the extraction's items, or the after revision's and the comparison's changes. A fact figure's count is the renderer's, but every item ID it filters to exists, one extraction's facts have no changes, and what a fact counts as added or modified is part of its count. The summary describes the whole document, so it is the same at every progress.",
  'phone-overflow': 'At phone width the renderer document never scrolls sideways.',
  'stage-overflow':
    "At a desktop window's width (1280px) and a gallery stage's beside its list of examples (748px), the renderer document never scrolls sideways: in the diff, and at the start, middle and end of the animation (a renderer without one, in its held Before and After panes). A view wider than its frame opens fitted or pans inside its own scrolling region, as the kit's stage zoom does.",
  selection:
    "Clicking an entity reports it to the host; clicking it again, or the renderer's background, clears the selection; and the host's selection (and clearing it) is shown. An entity element that is its own action (data-projections-action, such as a fold) is passed by.",
  'read-only':
    "In a view where nothing can be selected (`RendererEnvironment.selectable: false`, a read-only embed or a picture), hovering or tapping an item changes nothing it paints (no ring, tint or underline, apart from controls in it that still act, such as a fold), and no control that selects an item stays in the tab order: nothing with `aria-pressed`, marked `data-projections-select`, or an item's own button. The kit's `useSelectControl` takes a control out of the tab order there and marks it unavailable; a control that is its own action, such as a toggle, carries `data-projections-action`. Checked in the default mode and the diff.",
  'still-controls':
    "In a still image (`RendererEnvironment.medium: 'static'`: `--png`, a pull request comment's images), nothing can be pressed, so the renderer draws no control: " +
    'nothing marked `data-projections-control` or `data-projections-action`, nothing that opens something (`aria-expanded`, `aria-haspopup`), no button, link or form field, ' +
    'and nothing that behaves as one: a pointer cursor of its own, or a click listener of its own outside an item. An item drawn as its own button passes, as does what holds items. ' +
    "A control that says something keeps it as text, such as a fold's count; one that only acts is left out (the kit's `Control`, or the SDK's `Interactive`). " +
    'Checked in the default mode and the diff, under Changes and All.',
  'stable-layout':
    "Change status appears in reserved space: at every sampled progress, and in the diff, each entity has the same box with highlighting on and off, or the same place in what scrolls around it (highlighting that scrolls a change into view moves nothing). While an animated comparison plays, a growing mark, such as a chip's sign growing in (`data-projections-grows`, its growth 0 to 1 in `--projections-grow`), may change its width and slide what shares its line along it, but the rows, lines and cards holding it keep the box they have with every mark at its widest, and nothing moves up or down.",
  'status-text':
    "While a change is emphasized, its entity states its status as text (Added, Removed, Modified, Renamed or Moved, in any case, as in `Superseded and modified`, or in a renderer's own words in a status part it marks `data-change-status`, as the kit's do), visibly or for assistive technology, never by color alone.",
  'card-insets':
    'In a single extraction and, for a comparison whose renderer draws one, in the diff, at full and phone width, every kit card (EntityCard) holds its content as far from its bottom edge as from its top, within 2px (lines of different styles sit a pixel or so off their boxes): ' +
    'from its inner top edge to the first thing it draws (a line box of text, or a box it paints), and from the last to its inner bottom edge (or, where a status footer ends the card, to the top of its band), less any room a row of cards stretched it by. ' +
    "A line's box is read from the block that lays it out, not centred on its glyphs (a monospace face's glyphs sit off their line's middle): where the block's lines are all one height, by the line the text falls in; where they aren't, a first or last line ends at the block's edge within half a line height of its text. " +
    "The room a row reserves for its change status (`ChangeStatus`, `ChangeGlyph`) is the row's, drawn or not, as the card's own band is. " +
    "Nothing blank sits at its foot, and no last line, the kit's or a renderer's own (a note under its facts), sits on its edge; the kit keeps both at --pk-card-inset-block.",
  'header-counts':
    "A header that counts what its group lists (an element marked data-projections-count, as the kit's `Group` marks one given `count`) counts exactly the items it visibly lists: " +
    "each row or card it draws that is marked data-projections-listed (`listedMark()`; the kit's `EntityCard` marks itself), and each closed fold's items (the kit's `Fold` marks itself with its count, an open one with 0, as its items follow it), " +
    'not counting what a nested counted or listed element holds; or, for an element naming what it counts (data-projections-count-of, a JSON array of IDs, as a graph tray names its cards), those of them drawn. Its label (data-projections-count-label) reads that count. ' +
    "A list cut short by a limit (data-projections-count-total, as the kit's `Group` marks one given `source`) names every item it is cut from (data-projections-count-source, a JSON array of row IDs): its total is how many it names, each one an item of the documents, its listed rows are among them, and its label reads `500 of 600`. " +
    "Checked in the extraction; in a comparison, in the diff and each held pane, or without one at each end of the animation, as the renderer's modes go, so a count taken from one revision while both are drawn, or before rows are cut, fails; a renderer that counts nothing in its first presentation is skipped there. " +
    "The kit's `Group` counts from the entries its rows are drawn from (`listedCount`), so the two can't disagree. Skipped for a renderer that draws no counted header.",
  'scope-hidden':
    'In the Changes scope, nothing the renderer draws is counted hidden: every item it visibly draws (`data-entity-id`) that the scope leaves out, such as a lone unchanged row a list keeps between two changes rather than folding, is in what the renderer reports drawing beyond the scope (its `scope` message), which the host subtracts from its hidden count. ' +
    "The kit's `DataTable`, `useFolds` and subset canvases report theirs; a list folded with `foldList` reports its `keptBeyondScope` with `useScopeKept`. " +
    "Checked with the host's Changes scope in the diff, which draws both revisions' items folded alike, or without a diff in each held pane and at each end of the animation; skipped for a renderer without the Changes scope (`changesScope`) or a comparison without changes.",
  'scope-switch':
    'Switching between the Changes scope and All moves the picture from one view to the other rather than drawing the new view at once: every item both views draw that is in view at either end (`data-entity-id`), and whose near or far corner moves, never goes from where it was to where it goes between one frame and the next (frames over 200 ms apart, on a machine painting few, are not read), and is never drawn at its new place before a later frame draws it back where it was, read in every animation frame from the switch until the new view rests; and no label (`data-projections-label`) blinks or hops along its arrow in one frame. ' +
    "Lists folded with the kit (`useFolds`, `DataTable`, `useMassFolds`) glide on their own; a picture the renderer lays out itself moves with the kit's `useScopeMorph` or `useViewMorph`, and one that draws the new scope a render after the switch holds the glide until then with `useScopeLanding`. " +
    "Checked both ways, in a fixed 1280 by 800 frame, in the diff or the renderer's first mode at After; skipped for a renderer without the Changes scope (`changesScope`), a comparison without changes, or a driver that can't send the host's scope.",
  'extraction-status':
    "A single extraction, as a host shows a projection's current state, reserves no room for change status: nothing marked as status room (data-change-footer: the kit's card footer band, status cell or glyph) takes space, at full and phone width. Nothing has a status there, so reserved room is only a blank strip at the foot of each card. The kit's EntityCard and Group reserve it only in a comparison; DataTable takes comparing.",
  'quiet-endpoints':
    "In animated mode, at both endpoints, with the host's default highlighting, no entity shows status text: no status word (Added, Removed, Modified, Renamed or Moved) in a part that states status (data-change-status, or the kit's badges, status lines and tabs), nor elsewhere in its text unless a name it draws holds the word, as a word or as a segment of an identifier (UseFileCreationTimeForDateAdded, which a code cell breaks before Added): its own ID, label or data (a route /Movies/Added), its parts', or those of the items it relates (a relationship row drawn with its target's name, \"enqueues Send Recipient Removed Email\").",
  'pane-marks':
    "In each held pane of side by side or swipe, with highlighting, the pane marks only its side's changes: Before its removals and changes, After its additions and changes, so nothing in Before is marked added and nothing in After removed (in status words shown or said to assistive technology, edge or band). " +
    'A status word counts as shown when it is a status mark\'s (data-change-status) or the whole of its run of text, so one inside a name ("Send Recipient Removed Email") is no mark.' +
    " A changed card (taller than a chip or tag) carries its status the diff's way: its edge all the way round and the band behind its status words (and its tint) in one change hue; one that holds changes has a neutral body, its edge and band neutral too, or amber when it is modified, and a modified one with no band of its own (a `DataTable` row, its status in the Change column) keeps its amber edge alone." +
    " Never a tinted band on a neutral edge, or a stripe beside the edge for one. Use the kit's `EntityCard`, `DataTable` (or a graph card), which draw a pane so. Skipped for a renderer without side-by-side or swipe mode.",
  'content-top':
    "The renderer draws no header of its own (the host shows the title, schema and counts): its first entity, canvas or marked content region (data-projections-content) starts within the stage padding of the frame top (the host's stage-inset, else 12 px, or its stage-inset-top where that is more), at full and phone width. A zoomable canvas (a scroll container marked data-zoom) counts as a whole, since it opens fitted (or at the text floor) and centres what it draws.",
  'stage-insets':
    "The cards, panels and tables a renderer stands on its stage sit evenly in the frame: the space between their union and the frame's top, left and right, and the end of the content (where a host that sizes the frame to the content ends it), is the same, within 1 px, at full and phone width, except that where the host overlays the frame's top (stage-inset-top) the top is the larger of that and the other sides' inset. " +
    "Pad the content root by the stage padding on all four sides (the kit's ContentView or class pk-stage: the host's stage-inset, else 12 px) and give the outer cards no margins. Skipped for a renderer that centres a fitted drawing (a zoomable canvas, data-zoom, or a kit renderer that fills its frame) and for one that stands no cards on its stage." +
    "A card in a CSS grid reaches the end of its column tracks, empty ones too, so a row of fewer cards than an auto-fill grid's columns (the kit's CardGrid) sits as evenly as a last row partly filled does.",
  'stage-frame':
    "The host's frame is the stage's only edge and the document its only vertical scroller. In a frame of fixed height (full width by 650px), in the diff or the extraction: " +
    'no element draws an edge (a border, an outline or a solid spread shadow, measured at its outermost) along both sides of the frame inside its stage padding, a box around the whole stage, at rest or with the tallest item selected by the host; ' +
    "no element but the document scrolls vertically (the body counts as the document only while the root's overflow is visible), apart from a zoomable canvas (data-zoom); " +
    "and an item taller than the frame, selected by the host while the document is scrolled to its end, is revealed from its start, its first element within the stage's top padding, never centred with its header and foot out of view so that only its sides show.",
  'foot-clear':
    "Content scrolls clear of what the host overlays at the stage's foot (a floating legend and summary, which it sends as stage-inset-bottom and stage-cover). In a frame of fixed height (1280 by 650px, and phone width by 700px) under such a band, in the diff (or the extraction): " +
    "a document's last content (an entity, a card, the content box of a region marked data-projections-content, or a line of text), scrolled to the end, ends at or above the frame's height less the stage-inset-bottom, within 1 px (the kit's ContentView or class pk-stage pads the content's end by the larger of the stage padding and the stage-inset-bottom); " +
    "a fitted drawing (a zoomable canvas, data-zoom, or a kit renderer that fills its frame) keeps its last entity above that line at its fitted scale, and, zoomed in through its zoom-in action until it scrolls and scrolled to its end, too (the kit's useCoveredPadding and useScrolledPadding); " +
    "and, scrolled to its start, the unit that ends nearest under the foot, selected by the host, is revealed clear of it (the SDK's reveal keeps to the scroller's scroll-padding-bottom, which the kit sets on the document and on a zoomable canvas).",
  'opens-fitted':
    `A renderer whose canvas zooms (a scroll container marked data-zoom) opens fitted in a frame of fixed size, as a tab or pane shows it: at full and phone width, in the diff and a progress mode when it declares them and for one revision, every entity it draws lies inside the visible canvas at zoom 1, so nothing needs scrolling to be seen. When fitting would draw its smallest text below ${openingFloorPx}px, it opens at that floor instead: zoomed until the smallest text is ${openingFloorPx}px, never further, with the start of its content (the top row's leftmost entity) in view, ` +
    `or, where that row lies beyond the view's width (a layout left to right), the drawing's left side and the top of what the view reaches across, and no entity cut off at the visible canvas's left or top edge. ` +
    `A diff opens the same way: only a focus the host asks for moves the opening view. Opening text below ${openingFloorPx}px fails unless all of the content fits; the smallest text is reported. Document-style renderers (lists, tables, text), with no zoomable canvas, scroll naturally and are skipped (opens-at-start checks where they open).`,
  'opens-at-start':
    'A view opens at its start unless the host asks for a focus (RendererFocus): in a frame of fixed size (full width by 650px, and phone width by 700px), in the diff and a progress mode at its start when it declares them, with no focus and again in the Changes scope, or for one revision, ' +
    'the document is scrolled to its top left and no other scroll container (but a zoomable canvas, data-zoom, which opens-fitted checks) is scrolled away from its start: a diff, the Changes scope or the frame being short never moves the view. In the Changes scope, which opens-fitted does not load, a zoomable canvas opens as opens-fitted requires. ' +
    "Asked to focus on a comparison's changes (focus on: 'changes', as --focus changes and an agent's focus ask), the diff opens with at least one changed entity (marked data-change) in view, as the viewport and every box that clips or scrolls round it shows it.",
  relationships:
    'When the extraction has relationships the presentation draws between entities the renderer draws, it draws at least one of them, marked with its ID in data-entity-id or presented by a card in data-entity-aliases, unless it declares drawsRelationships: false because it deliberately draws none. A presentation that asks for one relationship kind (the renderer option relationships) expects only that kind; one with showRelationships: false expects none.',
  identifiers:
    'Code identifiers and symbols the renderer marks with data-projections-identifier (names, paths, routes, event names, IDs) compute a monospace font; human-language labels stay sans.',
  palette:
    "Every painted color (text, backgrounds, borders, outlines, shadows, SVG fills and strokes) is a theme color token in both light and dark mode: the token itself, the token faded toward transparent, or one mix of two tokens in the same proportion in both modes. Parts marked data-projections-category follow the category palette instead. A hard-coded color can't match the theme in both modes.",
  'stage-surface':
    "The field the renderer paints behind its content, sampled just inside the frame's edges at full width in light and dark mode (beneath any entity drawn there, as a canvas opened zoomed reaches the edges), is the stage (`color-surface-canvas`, the kit's `--stage`), or left transparent so the host frame's stage shows: never a lighter page such as `color-bg`. Cards and panels stand on it in `color-surface-raised`.",
  'type-scale':
    "Text uses the theme's type: a font-size token (or the 11px floor, never smaller), the text or monospace font family, and a font-weight token.",
  spacing:
    'Padding, margins and gaps between hard edges (borders, fills, shadows, icons and images) are on the space scale (or a 1–2px hairline). Text has no hard edge, so spacing with text on one side may be any length, em included: an icon beside its words, words beside words, padding around text in a box that paints nothing. Corner radii are radius tokens (or a token less a 1–2px border, or fully rounded); border widths are border-width tokens.',
  'dashes-removed':
    'A dashed line or edge marks a removed item only: every SVG stroke whose dashes are longer than 2px, and every dashed border or outline, is drawn on or inside something marked removed (`data-change="removed"`, or a `removed` class) or in the removed hue. Dotted lines (dashes of 2px or less) may mean anything else: a grouping, a view, a fold. Focus rings are exempt. A dashed SVG edge is drawn alone: no stroke of its item painted under it along the same outline (a card\'s plain border under its removed edge) shows between its dashes, unless it fades out as they fade in. Checked in the extraction, the diff and the animation after each step.',
  'nested-accents':
    'Change hues never stack: no change color (added, removed, modified, moved) or the accent is drawn directly on a ' +
    'background of another. Every element that paints one, in its background, border, shadow, text, fill or line, sits ' +
    "on a neutral surface or on its own hue: the nearest painted background beneath it (an HTML ancestor's background or " +
    "gradient, its own or its ::before's or ::after's, or for its text its own; for SVG, the last filled shape drawn " +
    "before it that holds it) is neutral or the same hue. An edge is never a background, so a modified card's amber edge " +
    'may hold a neutral body with red and green values in it, and its amber status sits on its light amber band; but red ' +
    'or green on that band, or on an amber fill, fails. A categorical background is neutral here. Checked in the diff ' +
    "and after the animation's steps, with the host's highlighting on.",
  'frame-edges':
    "A box with rounded corners and an edge (a border, or an outline inside it) whose painted contents reach a corner draws its edge over them: as the kit's frame (`pk-frame`, or a `Group`, which draws its border again above its contents), or as an outline its contents sit under. Where a fill's curve meets the edge's, whichever is painted last dilutes the other's antialiased pixels, so an edge painted first comes out thinner around the curve than along its sides, even where the fill follows the inner radius. A kit frame's `::after` is that edge: a renderer's rule may recolor it, but one that draws there (content, a fill, a size) fails, as its drawing loses to the kit's or moves the edge." +
    "Its sides hold too: in a rounded frame its rows draw (a data table's, each row its stretch of the edge), a row across the frame that draws no edge where at least two others do breaks the edge off beside it, and a box with an edge (a border, or a sharp inset shadow) inside a frame whose edge runs against the frame's on the same side (its sides, or its bottom in a box edged all round, as a group or card is) reads with it as one thick line: set it in from the edge. A band across the frame (a fold, a row) may meet its bottom." +
    " And what a frame holds never touches it: no line of text comes within 2px of the sides of the block-level box edged on both sides nearest it (a matrix's labels in a group that holds it bare), unless it runs under the edge (a row scrolled sideways). The kit's `Group` sets in everything but its tables and folds; a renderer's own rows (`Group` `flush`) pad their cells.",
  'region-insets':
    "A change region (an element marked `data-change`, filled and edged all round, as the kit's `pk-region`) whose text runs to several lines keeps room between the edge's inside and the text's line boxes: at least 2px above and below, and 4px before its lines, so they read as set in from the tint rather than pressed against its edge. " +
    "A row or band that paints a surface and draws a line above and below it (`role=\"row\"`, `tr`, a band surface: a table's header and rows) keeps the same room above and below, so a heading wrapped onto several lines doesn't touch the header's lines. " +
    "A region drawn as one row of text, whose label is centred in its height, isn't checked, nor is the end of a line, which an ellipsis may cut, nor an inline-level region (a chip or pill wrapping in its line), nor text on a surface of its own inside the region (a status band), nor a label's words, trimmed to their capitals and centred, which label-centring measures, unless the label wraps in a row or band. " +
    'Checked in the diff (or at progress 1) at full and phone width.',
  'label-centring':
    "A chip, bar or button's text is centred on its capitals: a capital E has as much room above it as below it, within half a pixel. A line of text centred by its line height sits a little high or low, by how its font's ascent, descent and cap height compare; the kit's `pk-label` trims the text's box to its capitals and baseline and pads it back to its line height, so whatever centres the box centres the capitals. Measured from the font's metrics on every HTML element up to 48px tall that paints a background (or edges above and below) under one line of its own text, by its main text (its largest font size; in a `pk-label`, at least the label's own); text in SVG is not checked. Checked at full width in the light theme.",
  'centred-pixels':
    "A painted box centred in a bar, chip or button (an icon, a pill, a mark) sits at equal, whole-pixel gaps either side: a half pixel either side, or a pixel more on one side, is drawn unevenly once snapped to device pixels. A box centres on whole pixels in whole, even room: the kit's `pk-label` gives a label a whole line box, and icons are even squares. Measured on every painted HTML box centred in its nearest painted ancestor at most 48px across that way (at equal gaps, or a pixel apart in a table cell), with at most 16px either side; a collapsed table rule counts half to each cell. Checked at full width in the diff (or the extraction).",
  'text-breaks':
    'A line breaks only between words: after a space or one of `, . _ / - :`, before a capital starting a word in a camelCase name (`order|Service`), or before a `(`, `[` or `<` opening arguments, an index or a generic (`categorize|(transactions)`); never inside a word or just inside a bracket. A word longer than its line is cut with an ellipsis, whole in the tooltip or details.' +
    "Read on each pair of lines of an SVG value marked data-projections-wrap (as the kit's `wrapText` cards are) and on HTML identifiers, the kit's `ValueList` items, separators included, and its chips' labels, each item on its own (a list may wrap between two items with no space), as the browser wraps them (the kit's `BreakableText`). " +
    "A separator alone on a line breaks before it, and one on its value's last line sits straight after it, not more than its font size away (as one after a box as wide as the line is). Checked in the extraction or the diff at full and phone width, and at both ends of a progress mode.",
  'kind-lines':
    "A card's kind label (marked data-projections-kind, as the kit's cards mark theirs) is the more important of it and its note (data-projections-kind-note): when the two don't fit, the note gives way first (to the tooltip), and a kind still too long is cut at its end, never its start (`…dency`). Checked where `text-breaks` is.",
  'subject-icons':
    "A subject icon (a name in the SDK's `subjectIconNames`, such as `package`, `job` or `route`, drawn as an HTML or SVG `data-icon` or a graph card's `data-card-icon`) says what kind of thing a section holds or a card is, so the eye lands on it before reading: it leads a section's title or a card's kind word, hidden from assistive technology (`aria-hidden=\"true\"`), with its word on the same line, and is never drawn in a table row or cell, a fact's value, a relationship row, a list of values, a chip or a change status. Checked where `text-breaks` is.",
  'wrap-before-cut':
    "Titles and values wrap before they are cut (the wrap-before-truncating rule): text that doesn't fit its line " +
    'wraps between its words onto more lines, its box growing to hold them, up to a limit (3 lines for a graph ' +
    "card's label, the kit's `titleLines`), and only text that needs more, or a word longer than a whole line, ends " +
    "in an ellipsis, keeping the part that tells it apart (a card's label keeps its end, `cutKeepingEnd`). Fails an " +
    'HTML box that cuts its text on one line (`text-overflow: ellipsis`) where a break opportunity would put its ' +
    "first line in the box, and SVG text (a graph card's label) cut on fewer than 3 lines though it could break " +
    'before its ellipsis. Text held to one line by design is passed by: change status in its reserved band or cell, ' +
    "a graph card's kind line, its note and the detail beside them, and a graph's footer caption; so is a cut that " +
    'keeps a dense row one line, marked `data-projections-cut="density"` with its whole text in its title (the ' +
    "kit's `densityCut`). Text cut in script (a literal ellipsis) counts as text cut with CSS. Checked where " +
    '`text-breaks` is.',
  'label-lines':
    "A name in a description list (a `dt`, as the kit's `Field` and `Fact` draw theirs) drawn beside its value (the `dd` after it) is on the value's first line: where the value wraps, its name lines up with where it starts, never with a later line, which would read as the value of the row above. Compared by the middle of their first characters, within half a character's height; a value drawn under its name is passed by. Checked where `text-breaks` is.",
  'link-routes':
    'Every link a renderer routes between cards (marked data-projections-route, as the kit\'s graph canvas marks every relationship it draws) goes around the cards in its way. When no route around them exists, the renderer draws the one that overlaps them least and marks it data-projections-route="crossing", naming the cards in data-projections-route-crosses, and this check reports it. Checked at full width in the diff and at the end of the animation; skipped for a renderer that routes no links.',
  'link-shape':
    'Advice, failing for a renderer that routes square: every link a renderer routes between cards ' +
    '(data-projections-route) is drawn square, read ' +
    "from its path data: horizontal and vertical runs joined by quarter turns of 20px (the kit's `routeRadius`), " +
    "smaller only where a turn meets the next, the route's start or its straight lead-in. A sideways shift under two " +
    'turns is a brief S: two matching bends and a slant of at most 10px, no longer than two turns (`briefSpline`). ' +
    "Fails for a diagonal run, a swoop (a small shift stretched longer), a curve that isn't a quarter turn square to " +
    'the page, a turn of any other radius and a kink (a join where the tangents either side differ: a corner without ' +
    'a turn, or a turn entered or left across its tangent). A jog under a pixel across, which path data rounded to ' +
    'hundredths draws as short straight pieces, passes. Checked at full width in the diff and at the end of the ' +
    'animation, and in every frame drawn while a switch between the Changes scope and All moves the picture, both ' +
    'ways, where the renderer takes the scope; skipped for a renderer that routes no links. A renderer whose links ' +
    'are all square at rest routes square, so a link that leaves its shape while it moves (a route blended point by ' +
    "point into a diagonal) fails rather than advises: the kit's `morphRoute` and `followEndpoints` keep square " +
    'routes square, and `routesMorph` says when one must be redrawn instead (`redrawPresence`).',
  'status-glyphs':
    "Change status is drawn with the kit's change icons (`statusIcons`), never a text character. Fails for a glyph " +
    '(+, −, -, ~, ±, → or −/+) before a status word (`− Removed`) and, where a change is marked (`data-change`, `del`, ' +
    "`ins`, a status band, tab or word, a value's or chip's sign), a sign alone, a sign and a space before what " +
    'changed (`+ lodash`) or a tilde before a count (`~3`); and for a change icon drawn filled (its circled badge) ' +
    "outside a status (a status part, cell, tab, band or footer): a mark of what changed draws the icon's bare " +
    "variant, not encircled (the kit's `ChangeSign`). A quantity or a before and after (`+9 lines`) needs no icon. " +
    'Checked in the diff and the animation (or each held pane).',
  'link-craft':
    'Every link a renderer routes between cards (data-projections-route) runs straight for at least 8px into its ' +
    'arrowhead, so it never bends right behind the head, and keeps clear of the boundaries round cards ' +
    '(data-projections-surface="group", as the kit\'s graph canvas marks its modules and composed renderers mark the ' +
    'boundaries they draw): it crosses an outline only to enter or leave the boundary, at least 8px behind its ' +
    'arrowhead (so the head has room inside) and at least 12px from a corner; never runs along an outline (more than ' +
    '12px within 8px of it); never crosses text the boundary draws of its own, such as its heading; and never passes ' +
    "through a boundary that holds neither of its ends. The kit's routes keep these by construction (`arrowHeadLeadIn`, " +
    "`boundaryGutter`, `boundaryPadding` and `routeBoxEdge`'s `boundaries`). Measured in the route's drawing units, at " +
    'full width in the diff and at the end of the animation; skipped for a renderer that routes no links.',
  touching:
    "No two boxed values in a unit (chips, pills, tags: a box about a line tall around text, edged on all four sides or a rounded fill) face each other with less than 1.5px between them, or overlap, and none sits less than 1.5px inside the frame of the unit holding it (a card edged on all four sides, or filled and rounded): inset chips from a card's border. Keep the kit's spacing between chips. A pair of value-change pills and word highlights in a change's hue may abut. Checked at full width and at phone width in the diff (or the extraction).",
  'repeated-headers':
    "A table's cells say what their headings don't. Fails when more than half of a table's cells (in a table with a row of column headings and a heading cell on each row) contain both their row's and their column's heading, as a matrix cell reading `windows-latest · TransparentCompiler` under and beside those headings does. Show a mark, or only what differs, instead.",
  'status-bands':
    "A card's change status is in one of the kit's status primitives, which mark what they draw (data-projections-surface): a footer band across a card or group (`EntityCard` with `change`, `ChangeFooter`, a graph card's band, a `Group` header), a row's status cell (`ChangeStatus`, `ChangeGlyph`) or a chip's status tab. Fails for status words (`pk-status-text`, or `pk-svg-status` in SVG) anywhere in a unit that none of them holds. Checked at full width in the diff (or the extraction).",
  'unchecked-surfaces':
    "Edges, bands and labels are drawn with the kit's marked primitives (data-projections-surface, data-projections-route), so the checks that read those markers see them. Fails for an SVG line or open path with a visible stroke at least 24px long outside a marked route or card (an edge), text on a surface at most 48px tall across its unit's top or bottom outside a marked primitive (a band), and text on any other such surface outside a marked primitive and `pk-label` (a label). A renderer declares reviewed exceptions in one place, the kit's `MountOptions.uncheckedSurfaces` (CSS selectors, each with its reason): what they match passes, listed with its reason. Checked at full width in the diff (or the extraction).",
  'chip-density':
    "Advice: chips are rare. Reported for a unit with more than six boxed values that aren't change marks or a route's method pill (the kit's `HttpMethod`, part of the route), or with at least four and one for every 15 characters of its text; a selectable chip counts half. Show values, settings and versions as text (the kit's `Facts` and `ValueList`) and keep chips for a few items a reader picks out or selects.",
  'mixed-treatments':
    "Advice: one emphasis per line. Reported for a line of a unit (text on one baseline in one block) that adds a decorative color (a hue that isn't a change's or a category's, such as the accent) to code or bold, or that uses all three of code, bold and color. Muted text is plain, and change marks and status words are left out. Pick one emphasis, and keep color for changes, focus and categories.",
  'changes-shown':
    "In diff mode, every modified item the renderer draws, entity or relationship, shows what changed in it, not only that it changed: a visible part of its own (not of an item drawn inside it) shows an old and a new value, or a list member gained, lost or changed. The kit's `ValueChange`, `ValueText`, `SvgValueChange`, `ValueList`, `ChangePills`, a graph card's field lines and a relationship's change label mark theirs (`data-projections-changed-value`, the SDK's `changedValue`); `<del>` and `<ins>` count too." +
    " Only changes to what a person reads count: the label, the kind and each data field changed beyond its tolerance. Items the diff doesn't draw are passed by, as are bare marks without text, unless their status is drawn apart (the SDK's `statusOf`).",
  'change-values':
    "In diff mode, every changed value the renderer draws (an `<ins>` or `<del>`, a kit pill's side, a part marked `data-projections-changed-value`) reads as a value. " +
    'It is never serialized JSON (compact JSON of an object or of lists inside a list, `{"` or `[{`, or JSON holding a list or object inside another), and never a list or object written out (in brackets or braces) longer than 80 characters. ' +
    "Text an item's label or data holds as a string is the author's and passes as it is. " +
    'Write values as the kit\'s `formatValue` does: a scalar as itself, a short list or flat object as a literal (`["web", "api"]`, `{ cpu: 2 }`), and anything deeper or longer by the paths that changed in it (`changedDetails`: `details changed: signatures[0].returns`).',
  'code-font':
    'Advice: monospace for code, the UI font for words. Reported for text in the UI font that holds code, a token that is ' +
    'a path (`/api/embeds/{embed}`, `./src`, `src/app/main.ts`, `a/b/c`, `@scope/name`), a handler or package reference ' +
    '(`EmbedController@getPayload`, `actions/checkout@v5`), a flag (`--force`), an identifier (`snake_case`, ' +
    '`SCREAMING_CASE`, a dotted name starting with a lowercase word such as `user.currentLicenseId`, a call such as ' +
    '`getPayload()`, `Foo::bar`, `App\\Http\\Kernel`, `Order#total`), an expression (`throttle:60,1,embeds`, `node:22`, ' +
    '`env=production`), a version standing alone (`1.2.3`, `v4`) or a range (`^18.2.0`); and for text in the monospace ' +
    'font that reads as prose: a sentence of four or more plain words (letters only, capitalized at most at the start, ' +
    'and no brackets or `=`) with a word such as `the`, `of` or `for` among them, starting with a capital or ending in a ' +
    'full stop, or six or more plain words, unless they are a list of names between commas (`region, group, status`, ' +
    "`email: String!, password: String!`). A run is the text laid out in one element in one font; a document's own " +
    "text, quoted as written (`pre`, or text that keeps its spaces, as a text diff's lines do), is left out, as is text " +
    "whose font the renderer declared (a kit component's `font`, a `DataTable` column's included). Names people say are " +
    'not code: words joined by one slash (`and/or`), hyphenated words, camelCase, acronyms, `Node.js`, a product named ' +
    'for its domain (`fonio.ai`, `cal.com`) and a version mentioned among words ("introduced in v5.0"). Set code in ' +
    'monospace (`Code`, `Identifier`, `Text variant="code"`, or a component\'s `font="code"`), and labels, prose, counts ' +
    'and descriptions in the UI font. Checked at full width in the diff (or the extraction).',
}

/** The checks that advise rather than fail: what they find is a craft note to look at (`CheckResult.status` `advice`). */
export const adviceChecks: readonly CheckId[] = ['chip-density', 'mixed-treatments', 'code-font', 'link-shape']

/**
 * Checks of how a renderer sets its own text, which a definition can't change: run on a built-in renderer only in its
 * harness, or when named (`CheckOptions.builtInRenderer`). A built-in's labels in the wrong font are the built-in's to
 * fix, so a note about them in `projections check` of a definition is one nobody running it can act on.
 */
export const ownCraftChecks: readonly CheckId[] = ['code-font']

/** Every built-in check's ID, in the order `runChecks` runs them by default. */
export const allChecks = Object.keys(checkTitles) as CheckId[]
