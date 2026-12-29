# Change emphasis and the checks

How a renderer shows each item's change so that the renderer checks agree with
it. It assumes the [renderer kit](renderer-kit.md).

The renderer checks read how an item shows its change, and they pull in
different directions until you see the one rule behind them: **each item has one
emphasis, between 0 and 1, and everything that shows its change (color, status
words, a status tab) follows it.**

- **Neutral endpoints** (`neutral-endpoints`): in animated mode, at progress 0
  and 1 every item is painted exactly as in an unchanged comparison of that
  revision. The check compares every painted part of the item, so an extra empty
  element counts too. Only the animated transition has endpoints: a renderer
  without animated mode skips it.
- **Change status as text** (`status-text`): with highlighting on, every change
  is named in words: in the diff; after each step when animated; and, for a
  renderer with side by side but no animation, in each pane (Before names its
  removals and changes, After its additions and changes).
- **Each pane marks its own side** (`pane-marks`): in side by side and swipe,
  each pane marks only its side's changes, and a changed card's border, band and
  tint share one hue (see [Comparison modes](#comparison-modes)).
- **No layout shift** (`stable-layout`): turning highlighting on or off moves or
  resizes nothing, in the diff and through the transition. Scrolling a change
  into view moves nothing: an item that keeps its place in what scrolls around
  it passes. While a comparison plays, a growing mark (a chip's sign growing in,
  `data-projections-grows`) may change its width and slide what shares its line,
  but the rows, lines and cards holding it keep the size they have with every
  mark at its widest.

The recipe:

1. **Take the emphasis from the shell.** `props.emphasis(row, id)` is the
   step-scoped emphasis: the host's highlighting once a change's step begins,
   and in a held side-by-side or swipe pane the host's highlighting for the
   changes on its side (`paneShows`) and 0 for the other side's. With automatic
   highlighting, the default and what `neutral-endpoints` loads, the host's
   highlighting is 0 at both endpoints of the animation, so the emphasis is too;
   a person who turns highlighting on sees changes there, as they asked. A held
   pane gets the host's highlighting, 1 unless the person turned it off. Use it
   everywhere: in the diff, the transition and the panes.
2. **Don't special-case panes.** Pass the kit's components the same `change`,
   `sign` and `emphasis` in every mode: in a held pane they mark only the pane's
   side, and draw values without signs or strikethrough (see
   [Comparison modes](#comparison-modes)). A renderer that draws its own marks
   reads the pane from `props.pane` and filters with `paneChange`.
3. **Show status only above 0.01, in room that is always there.** Draw status
   words and tabs only when the emphasis is above 0.01 (the kit's components
   already do). Reserve their room for every item alike, changed or not, so
   showing them moves nothing. Mount a `StatusTab` in every pill, as the
   `database` renderer's tags do, and let it draw nothing at 0, never only in
   changed pills: its room (`.pk-status-tab-room`) is part of what the pill
   paints, so mounting it only where something changed makes an endpoint differ
   from an unchanged comparison. The tab hangs below the pill, so the pill is
   positioned (`position: relative`) and every pill has room below it as tall as
   `--pk-tab-height`, and is at least as wide as its tab (`StatusTab`'s
   `measure` draws it at full width for measuring). The `database` renderer's
   tags (`packages/renderers/database/src/tags.tsx`) measure and lay them out
   this way. The tab is hidden from assistive technology, so the pill's
   accessible name says its status too, at the same emphasis.
4. **Let emphasis change paint, never boxes.** Fade color and words with it (the
   kit's `--emphasis` custom property on the item, `edgePaint` for lines); keep
   borders, padding and sizes the same at every emphasis.

```tsx
import type {EntityChange} from '@githubnext/projections-sdk/renderer'
import {describeChange, isChanged, presentedEmphasis, type Entity} from '@githubnext/projections-sdk/kit'
import {StatusTab, type RendererProps} from '@githubnext/projections-sdk/kit/react'

type Row = EntityChange<Entity> & {label: string}

// This renderer declares comparisonModes: ['diff', 'side-by-side'], no animated.
function emphasisOf(props: RendererProps, row: Row): number {
  if (!props.comparing || !isChanged(row)) return 0
  return props.diff ? props.emphasis(row, row.id) : presentedEmphasis(row, props.highlighting)
}

function Pill({props, row}: {props: RendererProps; row: Row}) {
  const emphasis = emphasisOf(props, row)
  return (
    <div className="my-pill-slot">
      <button
        data-entity-id={row.id}
        className="my-pill"
        aria-label={emphasis > 0.01 ? `${row.label}, ${describeChange(row)}` : row.label}
        style={{'--emphasis': emphasis} as React.CSSProperties}
      >
        {row.label}
        {/* In every pill: it draws nothing for an unchanged row, or at 0. */}
        <StatusTab change={row} emphasis={emphasis} />
      </button>
    </div>
  )
}
```

```css
/* Each pill keeps room for its tab below it, changed or not, so nothing moves when status appears. */
.my-pill-slot {
  display: flex;
  flex-direction: column;
}
.my-pill-slot::after {
  content: '';
  height: calc(var(--pk-tab-height) - var(--projections-border-width));
}
/* The tab hangs off the pill. */
.my-pill {
  position: relative;
}
```

## Comparison modes

One vocabulary of change serves every mode: a changed card has its status
border, status band and tint in its change's hue (`EntityCard` and the graph
cards are change regions, `pk-region`, in every mode), and a changed value is in
its change's hue (`ValueMark`, `ValueList`, `Fact`, `ValueChange`, `Chip`). A
green card means added everywhere. The modes differ in what they mark and how a
value reads:

- **Diff**: every change. A changed value reads `old → new`, with signs (the
  change's icon, never a text `+`, `−` or `~`) and the old value struck through.
- **Side by side** and **swipe**: each pane marks only its side's changes.
  Before marks removed and modified items, After added and modified ones, and
  unchanged items are neutral in both, so a removed item is marked only in
  Before and an added one only in After. A changed value shows only its side's
  value, highlighted in the change's hue, with no sign and nothing struck
  through. A pane is a static comparison, so the neutral endpoints don't apply
  to it.
- **Animated**: each change while its step plays, as the diff draws it, fading
  with the step's emphasis to neutral at progress 0 and 1.

The kit does this from the held pane the shell provides (`HeldPane`, read with
`useHeldPane`): `stepEmphasis` gives the other side's changes no emphasis, and
the value components show the pane's own value in its hue. Containers that hold
changes never have a hue under them in any mode (the `nested-accents` rule): no
fill, so what changed inside sits on a neutral body. A modified item keeps its
amber edge and light amber status band (a `DataTable` row, which says its status
in the Change column, has no band, only its amber edge); other containers
holding changes have a neutral edge and band. Status words keep their change's
hue, as every status word does but one on its own item's categorical fill
(`categoryOf`), which takes its label's ink. No sign is drawn in a held pane, a
chip's included, whatever `sign` says.

## Growing signs

A chip's sign (its change's icon) is change emphasis too, so it can't be drawn
at Before or After. `sign={true}` draws it whole, for the diff. On a timeline,
pass `sign={props.sign(row)}` (`stepSigns`): the sign grows in place from
nothing at Before while the change's step plays, and shrinks back to nothing by
After, on the same progress clock as everything else and whatever the host's
highlighting. At both endpoints the chip is drawn exactly as an unchanged one,
with no sign and no room for one.

The chip changes width as its sign grows; nothing around it does. `Chips` keeps
the layout of its widest state, measured once for each width and set of chips:
it wraps where it would with every sign whole, and each line ends in the room
its signs haven't taken yet, so a growing chip slides its neighbours along its
line while the lines, the list and the card holding it keep their size. The
chips stay where they are in the list, so one with focus keeps it when the list
wraps anew. A growing chip outside `Chips` (in a row or a table cell) keeps that
room after it instead, so its row, card or column never resizes. A chip measures
how much it can grow, so one as wide as its status tab keeps only the room it
will actually take. `stable-layout` checks it: at each progress it samples while
an animated comparison plays, it draws every growing mark
(`data-projections-grows`) at its widest (`--projections-grow: 1`) and fails
when anything holding one moves or resizes, or anything moves up or down.

When `neutral-endpoints` fails, its message names the property that changed, or
the part one side draws and the other doesn't. Run just that check while you fix
it: `projections check -p <id> --scenario <id> --only neutral-endpoints`.

A unit whose whole form is taken over both revisions, so it never changes while
scrubbing, can't look at an endpoint as that revision alone draws it: the
dependency-injection renderer's card for a service registered more than once in
either revision lists its registrations in both, as tall as the taller
revision's rows. The graph renderer's card whose number changes by less than its
rounding is another: it writes both values as precisely as it takes to tell them
apart (`2.893K`, then `2.89K`), endpoints included, because a number that read
`2.9K` at each endpoint and more digits between them would change form three
times in one play (`GraphCanvasProps.unionForm`). Mark such a unit with the
kit's `unionFormMark(reason)` (`data-projections-union-form`), and
`neutral-endpoints` lists how it differs as exempt, with the reason, rather than
failing. It exempts the whole unit, so prefer a form each revision alone draws
alike, and mark only what the transition must share.
