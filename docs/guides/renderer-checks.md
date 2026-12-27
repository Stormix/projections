# Renderer checks

The checks every built-in renderer must pass, which run on yours too: the
fixtures workbench runs them when you press **Run checks**
([develop a renderer](develop-a-renderer.md#3-run-the-checks)), and so do
`projections check` and `@githubnext/projections-sdk/testing`. Each check
reports as passed, failed (with what broke and where), or skipped.
[Renderer testing](../../packages/renderers/testing/README.md#check-every-scenario)
lists them by ID.

- **Says what it draws with every paint** — Before acknowledging a document's
  first paint, the renderer sends `drawn`: what it lays out after its folds and
  the Changes scope, and how much of that is a change. Every renderer must; kit
  renderers do it for the kit's components, and report anything they lay out
  otherwise with `useDrawnItem` or `useDrawnPart`. A renderer on the SDK alone
  calls `client.drawn({items, changes})` (see the
  [minimal template](../../examples/renderers/minimal/README.md)).
- **Switching scope moves the picture** — When the host switches between the
  Changes scope and All, what both draw moves to its new place rather than
  jumping. Lists folded with the kit glide on their own; a picture the renderer
  lays out itself moves with `useScopeMorph` (see
  [scope switches](renderer-kit-scope-switches.md)).
- **Every change shown in diff mode**, **unchanged items neutral in diff mode**,
  and **nothing clipped in diff mode** — Every changed entity must look
  distinctly different from an unchanged comparison, unchanged items must look
  identical to an unchanged comparison of After, and nothing may be clipped at
  either full or phone width. Affordances, selection, status text, and layout
  stability are verified in diff mode as well.
- **Neutral endpoints** — In animated mode, at progress 0 and 1, nothing should
  be emphasized. Every entity should look the same as it would in an unchanged
  comparison of that revision. A renderer without animated mode skips it: its
  panes are static comparisons. Text that describes the view around an item
  rather than the item, such as a count of what else the view shows, differs
  between views of one revision: mark it `data-projections-context` (the SDK's
  `contextAttribute`, or the kit's `KindLineText.context` for a card's kind-line
  note) and the checks that compare an item across views leave it out. An item
  whose surface alternates with its place in a list (a striped table's row) is
  marked `data-projections-stripe` (the SDK's `stripeAttribute`; `DataTable`
  marks its rows): those checks read that surface as the stripe, wherever the
  item or its parts paint it, and compare the rest of its paint.
- **Each pane marks its own side's changes** — In side by side (and swipe),
  Before marks only its removals and changes and After only its additions and
  changes, and a changed card's border, band and tint share its change's hue, as
  in the diff: never a tinted band on a neutral border.
- **No motion inside step holds** — Around every hold you report via
  `client.steps(ends)`, nothing should move or fade while progress remains in
  that hold.
- **Per-step highlighting scope** — After any given step, only entities changed
  in that step or an earlier one may be emphasized.
- **Affordances inside their unit** — Hover and selection rings must stay within
  their card or row. Nested parts should be tinted rather than outlined.
- **Change hues never stack** — Green, red, amber and violet are never drawn
  directly on one another: what one change hue paints sits on a neutral surface
  or a tint of its own hue. A modified item that displays changes inside it
  keeps its amber edge and status band and a neutral body; other containers that
  display changes stay neutral.
- **Every modification shows what changed** — In diff mode, an item that is
  modified shows its old and new value (the kit's `ValueChange`), or the members
  its list gained and lost, rather than only being marked modified. This holds
  for each field a person reads that changed, not only those the renderer
  usually lists: list any other changed `data` field by name (`fieldChanges`)
  rather than draw a `Modified` item with nothing changed on it. The kit's value
  components mark what they draw (`data-projections-changed-value`), as `<del>`
  and `<ins>` do; a part drawn apart from the item it is about names it with the
  SDK's `changedValueOf(ids)`, and status words with `statusOf(ids)`.
- **Dashes mean removed** — A dashed line or border marks something removed, and
  nothing else. For any other meaning (a grouping boundary, a view, a fold, an
  optional link) draw it dotted: dashes no longer than 2 px, or CSS `dotted`.
  Focus rings are exempt.
- **Change hues only through the kit** — A renderer built on the kit never names
  a change hue (`--green`, `--red-soft`, `--projections-color-added`, …). It
  marks the item with its change (`changeMark`: `data-change`, or `pk-region`),
  or a part of one (a value's old and new text, an inserted word) with
  `data-change-hue`, and reads `--pk-change-ink`, `--pk-change-strong`,
  `--pk-change-highlight`, `--pk-region-fill` or `--pk-region-edge`, which
  follow the kit's nesting rule. `npm run check:change-hues` holds this
  repository's renderers to it; a hue that is categorical rather than a change
  is a reasoned entry in `.change-hues.yaml`.
- **Rounded edges drawn over their contents** — A rounded, bordered box whose
  fills reach its corners draws its border again over them (the kit's
  `pk-frame`, or a `Group`), so its corners are never thinner than its sides.
  That border is drawn in the frame's `::after`, so a kit frame's `::after` is
  reserved: a rule may recolor it (its border color and opacity), but anything
  drawn there instead loses to the kit's or moves the edge, and the check fails
  it. Draw a badge or label in an element of its own.
- **Labels centred on their capitals** — A chip, bar or button's text has as
  much room above its capitals as below its baseline. Centring a line box leaves
  it a little high or low, by how the font's ascent, descent and cap height
  compare, and differently in each engine. Put the text in an element of its own
  with the kit's `pk-label` class: a block or flex item, in the text's own font.
  It trims the text's box to its capitals and baseline and pads it back to its
  line height, so whatever centres it centres the capitals. Extra room goes in
  `--pk-label-inset`.
- **Centred on whole pixels** — An icon, pill or mark centred in a bar, chip or
  button has whole, equal gaps either side, never a half pixel (a 28px control
  in a 32px row, not a 31px one). A `pk-label`'s line box is rounded up to a
  whole pixel and icons are even squares, so a bar sized by them centres them on
  whole pixels; size any other bar so its room around a centred box is whole and
  even.
- **Lines break between words** — A line of text breaks only after a space or
  one of `, . _ / - :`, or before a capital that starts a word inside a
  camelCase name (`order|Service`) or a bracket that opens an argument list,
  index or generic (`categorize|(transactions)`), never inside a word or
  bracket; a word longer than its line is cut with an ellipsis, and the tooltip
  or details have it whole. SVG text you wrap yourself: lay it out with the
  kit's `wrapText` and mark each line of one value with the same `wrapped(key)`
  (`data-projections-wrap`), as the kit's cards do. HTML identifiers: put them
  in the kit's `Identifier` or `BreakableText`, which adds a break opportunity
  where a line may break. The kit's `ValueList` items are checked too, their
  separators with them: a comma alone on a line breaks before it. So are its
  chips' labels, each on its own: a list of chips may wrap between two pills.
- **Kind labels cut at their end, after their note** — A card's kind label
  (`data-projections-kind`) outranks its note (`data-projections-kind-note`):
  the note gives way first, and a kind still too long is cut at its end, never
  at its start (`…dency`). The kit's graph cards draw them so.
- **Legend shown once** — Render at most one legend, and omit it altogether when
  the host already draws one.
- **No horizontal overflow at phone width** — The page must never scroll
  horizontally at 390 px.
- **Colors from the theme**, **text on the type scale**, and **spacing, radii
  and borders on the scale** — Every painted color must come from a theme color
  token in both light and dark modes. Text must use a font-size token (never
  smaller than 11 px) along with the theme's font families and weights. Padding,
  margins, and gaps between hard edges (borders, fills, shadows, icons and
  images) must sit on the spacing scale (or be a 1–2 px hairline), and radii and
  border widths must use tokens. Text has no hard edge, so spacing with text on
  one side, such as an icon beside its words, may be any length, `em` included.
  The kit's components satisfy these rules automatically, and any failure points
  to the offending element, its computed value, and the nearest token. If a
  subtree genuinely needs custom styling—such as a data-driven heat map—mark it
  with `data-projections-off-system="<reason>"`. The checks of the design
  system's look (colors, type, spacing, change hues, label centering and drawn
  surfaces) skip it and list your reason; the behavior checks (selection, hover,
  accessibility and the rest) still apply inside it.
  [Subtrees off the design system](../../packages/renderers/testing/off-system.md)
  lists which check is which; [data-driven content](data-driven-content.md)
  shows how to draw it.
- **Selection round trip** — Clicking an entity must report it to the host,
  clicking it again or clicking the background must clear the selection, and
  selections pushed from the host must display and clear cleanly. Renderers
  built with the kit get both clear behaviors out of the box.
- **No selection or hover in a read-only view** — When the host disables
  selection (`selectable: false`), hovering or tapping an item must not change
  how it looks (no ring, tint, or underline), and selection controls must stay
  out of the keyboard tab order. Scope hover styles under
  `:where(:root:not([data-selectable='false']))`, spread the kit's
  `useSelectControl` attributes onto each selection control, and mark other
  controls like toggles with `data-projections-action` so the check skips them.
- **No controls in a still image** — A still image (the CLI's `--png`, a pull
  request's comment images) can't be pressed, so it draws no control that only
  acts: no expand, fold or sort glyph, no Show or Hide, no standalone `…`
  button, nothing with a click handler or pointer cursor of its own. Draw each
  with the kit's `Control`, or wrap one of your own in the SDK's `Interactive`,
  as [Still images](still-images.md) shows.
- **Edges, bands and labels drawn by checked primitives** — The checks find
  routes, cards, status bands, chips and labels by the markers the kit's
  primitives carry (`data-projections-surface`, `data-projections-route`,
  `pk-label`), so a renderer built on them is checked without doing anything. A
  stroked line, a band of text across a card or text on a chip that a renderer
  draws outside them fails. Draw them with the kit, or spread its `routeMark`
  (with `crossedCards`) onto links you route yourself. Where a renderer has
  reviewed reason to draw its own, declare it once in `mountRenderer`'s
  `uncheckedSurfaces`, a CSS selector mapped to the reason, and the check lists
  it as exempt.

These checks work on any renderer that marks entities with `data-entity-id` and
units with `data-projections-unit`, which the SDK's interaction helpers add for
you.

Neutral endpoints, change status as text and no layout shift all read how an
item shows its change; [Change emphasis and the checks](change-emphasis.md) is
the recipe that passes all three.

Back to [Develop a renderer](develop-a-renderer.md).
