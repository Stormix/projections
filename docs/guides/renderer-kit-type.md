# Renderer kit: type and values

Readers scan a projection in seconds, so its text hierarchy needs to be clear at
a glance. The kit's type roles and quiet text pieces keep that hierarchy
consistent across renderers; the authoring guide's
[visual craft](../agents/create-projection.md#visual-craft) rules cover when to
use each one.

## Type roles

A type role describes what a piece of text is and sets its size, weight, font,
and tone from the theme so cards read consistently across views. Use a role
instead of a raw size:

<!-- prettier-ignore -->
| Role | Use | Style |
|---|---|---|
| `title` | Card name | Body size, semibold |
| `heading` | Section inside a card or group header band | One step smaller, semibold |
| `kind` | Category word above a title ("Job", "Service") | Smallest step, medium, muted |
| `label` | Key beside a value ("Runs on") | Muted, matching the value's size |
| `value` | Body text | Matches surrounding text |
| `code` | Identifier, path, version, or expression | Monospace, one pixel smaller |
| `meta` | Secondary detail ("40 min") | Smallest step, muted |
| `figure` | Count or number in a column | Tabular figures |

Pass `Text variant="title"` (or any other role) in React, or add the
`pk-type-<role>` class (`typeRoleClass(role)`, from the kit's main entry) to any
element without React. Kit components apply these roles themselves: an
`EntityCard` name uses `title`, `Facts` labels use `label`, and a `Group` header
band uses `heading`. Unmuted roles inherit the surrounding text color, so
removed items stay muted.

## Wrap before truncating

Titles and values wrap before they are cut. Text that doesn't fit its line
breaks between its words onto more lines, and the box that holds it grows to
fit: a card's label, a group's title, a fact, a field, a list item. Cut text
short with an ellipsis only as a last resort, and keep the part that tells the
item apart.

- **Break between words.** Lines break after a space or one of `, . _ / - :`,
  before a capital inside a camelCase name, or before a `(`, `[` or `<` that
  opens an argument list (`wrapText` and `cardLabelLines` in SVG,
  `BreakableText` in HTML, which kit components use for their text already).
  Between tokens first: a token (`WithInfoValidatorFunction`) moves to the next
  line whole, and breaks at a separator or hump only where it alone is longer
  than a line (`betweenTokens`; `pk-token` in HTML). A token that long breaks
  inline with the text around it, so what follows it shares its last line and
  its further lines keep the text's indent. A hash (`isOpaqueHash`) is never
  broken; one longer than a line shows its first 12 digits.
- **Grow, then wrap.** A graph's cards first grow wider, up to the widest card
  (`cardWidthRange.max`, 216 units), and a label that still doesn't fit wraps
  there onto a balanced block, the card growing a line
  (`cardTextMetrics.labelLine`) for each. A card the graph's shared width makes
  wider still (another card's header metrics, say) keeps a label that fits it on
  one line, and balances a longer one on its own width (`cardLabelWrapRoom`), in
  Diff and at every progress alike. The layout places every card at its height,
  so nothing overlaps.
- **Up to a limit.** A title takes at most `titleLines` (3) lines; a card's
  subtitle takes `subtitleMetrics.lines` (3). HTML text in a fact, field or list
  item wraps as far as it needs.
- **Cut last, keeping what differs.** Only text that needs more lines, or a word
  longer than a whole line, is cut, with the whole text in a tooltip or the
  details. A graph card's title is read whole, so it breaks such a word inside
  where its line ends and goes on wrapping (`wrapTitle`:
  `tracingpoliciesnamespace` then `d.cilium.io`). A name cut past its lines
  keeps its end (`cutKeepingEnd`: `Microsoft.…Abstractions`,
  `Refresh…missing episodes`), where names sharing a namespace or verb differ; a
  changed value starts where its two sides differ (`cutChange`).
- **One line by design.** A few pieces are held to one line because their band
  never changes height: change status in its footer band or status cell, a
  card's kind line, its note and the detail beside them, and a graph's footer
  caption. The one exception a renderer may take is a dense row: a compact list
  of many one-line rows may cut a name on its line rather than grow the row,
  marked with `densityCut(whole)` (its whole text in the title). Anywhere else,
  a `NameLine` name or `<Identifier truncate>` cut where its row could take
  another line breaks the rule.

The `wrap-before-cut` check reports text cut with an ellipsis where it could
have wrapped: HTML text cut on one line, with CSS or in script, and SVG text cut
on fewer than three lines, unless it is a density cut with its title
([renderer checks](../../packages/renderers/testing/README.md#check-every-scenario)).

## Subject icons

A projection is mostly text, so a little iconography lets the eye land on what
kind of thing changed before reading. Use it sparingly, and only to say what
kind of thing something is: a subject icon from the SDK's vocabulary
(`subjectIconNames`, such as `route`, `command`, `package`, `table`, `schema`,
`event`, `job`, `host` or `setting`) goes in one of two places:

- **Before a section's title**, for the subject the section holds:
  `Group icon="table"`. When every card in a view is one kind, this is the only
  icon it needs.
- **Before a card's kind word**, small and muted in the kind line's own color:
  `EntityCard kind="Job" icon="job"`. The icon always sits beside the word,
  never in its place; a card without a `kind` draws no icon, and a card has at
  most one. The graph canvas does the same with its `icon` prop.

Rows, values, chips, table cells and statuses get no subject icons. Icons are
hidden from assistive technology (the word says what they mean), and a renderer
asks for a name, never a glyph: each is the host's `icon-<name>` theme token, so
a host can draw its own icon set. Choose a subject only for a kind the renderer
knows; never guess one from an arbitrary data field. The built-in
`subject-icons` check fails an icon in a row, cell, chip, value or status, one
without its word beside it, and one exposed to assistive technology.

## Code and words

Text is sans by default, and monospace only for what a person would type or
search for: identifiers, paths, versions, expressions and commands. Labels,
prose, counts and descriptions stay sans, even beside code. The kit never
guesses from what text looks like, so each component that draws a value says
which font it takes:

<!-- prettier-ignore -->
| Component | Prop | Default |
|---|---|---|
| `ValueChange`, `ValueList`, `RelationshipItem`, `Tag`, `Chip` | `font` | `text` (`code` for `Chip`) |
| `Facts` | `labelFont`, `valueFont` | `text` |
| `Fact`, `Field` | `font`, for the value | The list's `valueFont` |
| `Fields` | `valueFont` | `code`: raw data keys and values |
| `EntityCard` | `titleFont`, `subtitleFont` | `text` |
| `Group` | `titleFont` | `text` |
| `MatrixGrid` axis | `font` | `text` |
| `DataTable` column | `font` | `text` |

`font="code"` sets a value in monospace and marks it as an identifier. For code
inside words ("Runs `npm test` on push"), keep the line sans and wrap the code
in `Code` (or `Identifier` for a name). The older `code` prop of `ValueChange`,
`ValueList`, `Tag` and a `MatrixGrid` axis still works, but `font` replaces it.

The `code-font` check reports code set in sans and prose set in monospace
([renderer checks](../../packages/renderers/testing/README.md#craft-notes)). A
font you give for a value or a name is declared, marked `data-projections-font`
on the text it sets: a `font` (or the older `code`), a list's `valueFont`, and
`titleFont` and `subtitleFont`. The check takes it at its word, so a `Field` set
to `font="text"` for a message that quotes a version or a module path isn't
flagged. A font left to its default is not declared, so the check still reads
that text.

### Labels in their declared format

An item's label says what it is: the extractor declares it code or text, whole
(`labelFormat`) or run by run (`labelParts`), or its vocabulary declares it for
the item's kind ([label formats](../contracts/extractions.md#label-formats)). A
label nothing declares is code. Draw a label from its runs rather than choosing
one font for it: `labelRuns(item, extraction)` from the SDK resolves them, and
`LabelText` draws them in HTML, each code run in monospace and marked as an
identifier and each text run in the UI font. With `truncate="end"` (a name) or
`truncate="start"` (a path), `LabelText` stays on one line and the browser cuts
it with an ellipsis, with each run keeping its font. In a comparison,
`rowLabelRuns(model)` keeps one font per run across a row's two revisions, so a
crossfade never switches font mid-animation. `GraphCanvas` draws card labels
this way by default. Pass `labelRuns` to change the runs, or `prose` for cards
whose label is the renderer's own words. `labelRunsWidth` and `cutRuns` measure
and cut runs on an SVG card.

## Facts and value lists

`Facts` and `Fact` render a key-value list with muted UI-font labels ("Runs on")
in an aligned column. `meta` adds a muted note after a value ("and 8 run steps")
instead of a separate row, and `change` marks an added or removed row. `Fields`
and `Field` are the same list with `labelFont="code"` for raw data keys. While
every key fits on one line in a column half the list's width, and leaves its
values a column at least 12 characters wide, keys and values sit side by side;
once one doesn't (`InstanceModerationNote#destroy?` in a narrow card, or chips
beside `callbacks` in a card 220 px wide), the whole list stacks, each key on
its own line and its value indented under it, so neither wraps into a sliver.
The decision reads only the keys and the list's width, never a value, so a
comparison never moves a key.

`ValueList` renders a list of values as text, separated by commas (or
`separator="dot"`) and wrapping between items, or stacked one per line
(`layout="stack"`). Added items appear in the added hue after `+`, removed items
are struck through in the removed hue after `−`, and changed items show the old
value (`was`) struck through, an arrow, and the new value. The hue and
strikethrough fade with `emphasis`, which inherits from the surrounding item
when omitted. At zero emphasis, the sign stays visible in a muted color, as it
does on a chip. Marks are announced in words to assistive technology. Items are
unboxed by default; `display="chips"` renders them as chips (`ChangePills`) for
small or selectable sets. `ValueMark` marks one value the same way, and
`ValueChange variant="text"` renders a single value change without pills, as a
replacement in text (`Replacement`): `old → new` where both fit, else the new
value under the old after the arrow turned down (`↳`). Either variant shows both
values whole by default; pass `limit` to cut a long value in a dense row held to
one line (`valueChangeLimit`, 48 characters). An item that arrives or leaves
with an item already marked around it (the graders of an added stimulus, in its
Added card) takes `paint: false`, as a `Chip` can. It keeps its sign, strike and
words but takes no hue and marks no change of its own, so the card keeps its
fill and change colors never nest.

## Exact numbers

An extraction writes a number past JavaScript's safe-integer range, such as an
`int64` bound or a `1e308` sentinel, as an
[exact number](../contracts/extractions.md#exact-numbers):
`{"exactNumber": "9223372036854775807"}`. Pass it to the kit as it comes from
the data. Every kit component that takes a value draws it as its exact text,
never rounded to a double and never as an object, just as the built-in renderers
do:

- `ValueChange`, `ValueText` and `SvgValueChange` (`before`, `after`), `Fact`
  and `Field` (`children`), `ValueList` items (`label`, `was`), `Chip` and
  `ChangePills` items (`label`). `ValueChange` also takes exact numbers inside a
  list of scalars.
- A change between an exact number and the same digits as a string still reads
  as a change: `9223372036854775807 → "9223372036854775807"`.
- A `DataTable` column's `value` can return one. It shows as its exact text,
  sorts as a number, and changes only when its text does.

```tsx
import {Field, Fields, ValueChange} from '@githubnext/projections-sdk/kit/react'

// data.max is 50 in Before and {"exactNumber": "9223372036854775807"} in After.
<Fields>
  <Field name="max">{after.data.max}</Field>
</Fields>
<ValueChange before={before.data.max} after={after.data.max} />
```

For your own drawing, `shownValue(value)` and `shownChange(before, after)`
(`/kit/react`) give what those components draw. The kit's `formatValue`,
`formatChange` and `fieldLines` (`/kit`) write an exact number as its bare
number, and treat it as a leaf rather than an object to walk into. The renderer
SDK (`/renderer`) reads the form:

- `isExactNumber(value)`: whether a value is an exact number. A real object that
  looks like one, which its writer escaped as `{"~exactNumber": …}`, is not.
- `valueText(value)`: a number's exact text, from a JSON number or an exact
  number.
- `numberValue(value)`: its nearest double, for sorting and scales only. Two
  different exact numbers can round to the same double, so never use it to show
  or compare values.
- `unescapeReserved(value)`: an escaped object as its document wrote it.

## Prose that changed

A passage that changed (a description, an instruction, a note) is one piece of
prose with a few words changed, not an old value and a new one. `ProseDiff`
draws it as a word diff: `<ProseDiff before={was} after={now} />`.

- **Words.** Words both revisions have are drawn as they are. Words only Before
  has are struck through in the removed hue, and words only After has are in the
  added hue. Each stretch of changes is gathered into one removed run and one
  added run, so `the old way` → `a new path` reads as one change.
- **Inline code.** Backtick spans are code on each side, as `Prose` sets them,
  even where a change splits a span.
- **Spacing.** An added run is spaced from the removed run it replaces, and a
  removed run's trailing space falls outside its strike.
- **Rewrites.** When the diff keeps less than about half of the shorter wording,
  the old passage is struck through whole, followed by the new one, because
  interleaved fragments are unreadable. A passage that only grew or shrank keeps
  its old wording whole and reads as runs.
- **Panes and nesting.** A held pane draws its own revision, marking only its
  side's changed words. No run is signed or boxed, so whatever holds the passage
  stays neutral.

`proseDiff(before, after)` (the framework-free entry) returns the runs (each
with a stable `key`, its `op`, its balanced `text` and whether it is `spaced`)
or a rewrite, for drawing in SVG or elsewhere.

A diff of runs that a renderer draws itself (a signature's tokens, struck where
removed and marked where added) never lets a removed run touch the added run
that replaces it: `20` replaced by `25` would read as `2025`, and `u32` by `u8`
as `u32u8`, whatever their hues. Where `touchingReplacement(removed, added)`
says the two meet with no white space between them, draw the kit's `ReplacedBy`
between the two marks, outside both: a muted arrow, `20 → 25`, that reads at a
glance without color. Its sign is the kit's message `inline-diff.replaced-by`,
so a renderer can replace it, and it is hidden from assistive technology, which
hears the two marks. A generated passage's word diff (`GeneratedText`) and the
API renderer's signatures draw it.

A long passage (a page of instructions, a policy) that changed in a place or two
is a `PassageDiff`: `<PassageDiff before={was} after={now} />`. It compares the
passages sentence by sentence and draws only where they changed, as one
paragraph:

- **Changed sentences whole.** Each run of changed sentences is drawn whole,
  with one unchanged sentence of context on each side (`context` sets how many).
- **One paragraph.** Context, light edits and rewrites run inline in one text
  flow, one space apart, with no line break the passage doesn't have. The held
  Before and After panes read the same way, each with its own side's sentences.
- **Counts in the flow.** The unchanged sentences left out are counted where
  they would be, as a muted marker in the paragraph: "… 4 sentences unchanged
  …", "… 1 sentence unchanged …". A sentence never ends inside inline code.
- **Light edits and rewrites.** A light edit reads with its context word by word
  (`ProseDiff`). A rewrite, where under half of the words survive, reads as the
  old sentences struck through, followed inline by the new ones.

`passageDiff(before, after)` returns the same as structured hunks (context,
changes, a `rewrite` flag and the unchanged counts) for drawing elsewhere.

To split prose into sentences, use `sentenceTokens(text)`, not a regular
expression of your own. It ends a sentence at a line break, or at `.`, `!` or
`?` followed by a space, and never inside a backtick code span, so `` `a.b c` ``
or `` `.config/` `` stays whole. A period after a dotted acronym or initialism
("e.g.", "i.e.", "the U.S. team"), a single capital's initial ("J. Smith") or a
known abbreviation ("etc.", "vs.", "Dr.", "Mr.", "Mrs.") doesn't end one. Its
pieces rejoin into the text exactly. A splitter that cuts inside a code span
leaves an odd backtick, and `Prose` then sets the rest of the passage as code.

These rules are simple and fast, not a language model. For better sentence
boundaries, pass the library you use, wrapped by the SDK, with no code of your
own. For an nlcst parser (the parsers behind unified's retext, such as
`parse-english`, `parse-latin` or `parse-dutch`), use `nlcstSplitter`:

```tsx
import {ParseEnglish} from 'parse-english'
import {nlcstSplitter} from '@githubnext/projections-sdk/kit'

<PassageDiff before={was} after={now} sentenceSplitter={nlcstSplitter(ParseEnglish)} />
```

Pass the parser's class for its defaults, or a parser you configured (such as a
`ParseLatin` with its `tokenize*Plugins` changed). For `Intl.Segmenter`, use
`segmenterSplitter(new Intl.Segmenter('en', {granularity: 'sentence'}))` with
the passage's locale. The library is your renderer's dependency, not the kit's.
Each wrapper returns the same splitter for the same library, so writing it
inline doesn't make `PassageDiff` compare its passages again on every render. A
wrapper throws a `TypeError` for anything but its library: a parser that doesn't
return an nlcst tree, or a segmenter of words.

To split every passage the renderer draws the same way, pass the splitter once,
to `mountRenderer` (or in the `options` a view module exports beside its
`View`):

```tsx
export const options: ViewOptions = {sentenceSplitter: nlcstSplitter(ParseEnglish)}
```

`SentenceSplitterProvider` sets one for part of the renderer. A component's own
`sentenceSplitter` wins, then the nearest provider's, then `mountRenderer`'s,
then the SDK's rules; `useSentenceSplitter()` reads the same order for passages
you split yourself with `sentenceTokens(text, splitter)` or `passageDiff`. A
renderer without the kit binds its splitter once with
`passageText({sentenceSplitter})`, which returns `sentenceTokens` and
`passageDiff` that use it.

For any other library, write a `SentenceSplitter`: a function that returns the
offsets where one sentence ends and the next starts, so the pieces always rejoin
exactly. Whatever splits the passage, the SDK still drops a boundary inside a
code span and keeps each sentence's trailing space with it, and throws a
`RangeError` for an offset outside the passage. The
[renderer SDK reference](../reference/renderer-sdk.md#sentencesplitter) has the
contract.

Don't write a diff of your own. The kit's main entry (and the renderer SDK's
`presentation` entry) has one alignment that every text diff here uses,
`alignSequences(before, after, key)` (Myers' algorithm, with work limits), its
tokenizers (`splitLines`, `wordTokens`, `sentenceTokens`), `keptShare` (how much
of a wording survives), and the diffs built on them: `lineDiff`, `wordDiff`,
`proseWordDiff` and `passageDiff`. A refinement to any of them reaches every
renderer that uses it.

A list of prose items (the cases a rule covers, a checklist) is
`ValueList layout="lines"`. Each item is a passage that wraps across the list's
whole width, with its backtick spans set as code. An added or removed line is
marked like any `ValueList` item. A reworded line (`change: 'modified'`, with
its old wording in `was` and both as text) is a `ProseDiff` of the two after the
modified icon, and only the icon takes the modified hue.
`listDiff(before, after)` builds those items from two lists of strings, in
order:

```tsx
const items = listDiff(clause.before.covers, clause.after.covers).map(item => ({
  key: item.key,
  label: item.text,
  ...(item.op === 'same' ? {} : {change: item.op}),
  ...(item.was === undefined ? {} : {was: item.was}),
}))
// A held pane lists its own revision's items: no added one in Before, no removed one in After.
const shown = pane ? items.filter(item => item.change !== (pane === 'before' ? 'added' : 'removed')) : items
return <ValueList label="Covers" layout="lines" items={shown} />
```

`listDiff` aligns the lists item by item. In each stretch of changes, it pairs a
removed item with the added item that rewords it (one whose words mostly
survive, measured against the shorter of the two) as one `modified` item, so a
two-word edit isn't a struck paragraph followed by a new one. A removed item
nothing rewords comes before the added items of its stretch. Keys are stable for
the same lists.

## Details of a selection

The host's detail card and docked details show an item's raw `data` unless the
renderer describes it. Give `details(row, context)` in the mount options (or the
view's `options`) to describe the selected row in your own words: return
sections of passages, lines and fields (`DetailsSection`), or nothing for the
host's own. Build them from both sides of the row with `sidesOf(row, pick)` and
`detailLines` (a list of prose lines, with added, removed and reworded lines
paired as `listDiff` pairs them), `detailPassage` (a passage, reworded as a word
diff) and `detailField` (a named value, old → new). An item added or removed
whole lists its details unmarked: the item already says its change. The shell
sends them for the selection whenever the selection, the document or the
controls change (a part's selection is described by its row), so keep clause
text, prompts and settings out of the overview and in the details. See the
[frame protocol](../contracts/renderer-frames.md) for the `details` message.

## Quiet text pieces

`Code` renders inline code in prose or a value (an expression, path, or version)
in monospace, inheriting the surrounding text color with no fill or border.
`Slot` renders a named placeholder in a template (`Build on os`) as muted
monospace without brackets. `Tag` renders a quiet category label (such as a
lifetime or mode) with a recessed fill and no border.

## Text on a halo

SVG text that sits over fills or crosses lines (a name along a circle's outline,
a status over a file's color) stands on a halo of the ground around it: a stroke
in that ground's color, set by your styles. Draw it with `HaloText`, which takes
the props and children of a `<text>`, `tspan`s and a `textPath` included. Don't
use `paint-order: stroke`: browsers paint stroke then fill one run at a time,
and along a `textPath`, or across `tspan`s, each glyph or span is its own run,
so its halo covers the edge of the letter before it. `HaloText` draws the text
twice instead: the halo alone (`pk-text-halo`, hidden from assistive technology
and never selected), then the letters alone (`pk-text-ink`), with any `opacity`
on a group round both so they fade as one.

## Grids over two axes

`MatrixGrid` renders a two-axis table (such as matrix runs by OS and compiler,
or flags by environment). The corner names both axes (`os × compiler`), the
edges list row and column values once, and each cell shows only what its
headings don't already say. `cell(row, column)` returns a cell, or `null` for an
empty hatched cell. A cell without `content` shows a small mark, using its full
name (`title`) as a tooltip and for screen readers (or `present`, "Present" by
default, when it has no title). Added or removed values and cells render as
change regions. Pass a `caption` to place several grids side by side, one per
extra dimension. With one axis (no `columns`), cells run down the side by
default. Pass `across` to place them in one row under their values instead,
keeping a few short values (such as versions) to two rows.

Headings across the top wrap, as a `DataTable`'s do, so a long one such as
`global.rel.tunnels.api.visualstudio.com` never widens the grid past its frame.
A heading wraps onto at most three lines (`headingLines`, `tableHeadingLines`),
then ends in an ellipsis with its whole text as its tooltip; its accessible name
is always the whole heading. A `code` axis breaks only where the kit's
line-break rule does (`BreakableText`), and a `text` axis between its words.
Pass `headingLines={null}` for no limit, or set a value's own `headingLines` to
override the grid's. Where the frame has room, every heading stays on one line.

## Sides and writing direction

Write sides, insets, corners and alignment as CSS logical properties, in
stylesheets and inline styles alike: `margin-inline-start`, `inset-block-start`,
`padding-block` and `padding-inline`, `border-start-start-radius`,
`text-align: start`, and `vb`/`vi` for viewport units. In English they lay out
exactly as `margin-left` and `top` do, and they follow the writing direction in
any other. Box sizes may stay `width` and `height` (a measure of text reads best
as `max-inline-size`). A layout's coordinates, an element placed at computed
pixel positions on a canvas, keep `left` and `top` with a disable comment that
says so
([Styles use CSS logical properties](../../.decisions/0094-css-logical-properties.md)).
`npm run check:styles` and lint (`logical/inline-styles`) hold the kit and the
built-in renderers to it.
