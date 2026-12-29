# Renderer kit: the kit's words

The kit's components show a few fixed words of their own: the status words
(Added, Removed, Modified, Renamed), a table's Change heading, an absent
revision's titles, the graph canvas's empty states and the like, and one sign:
the arrow an inline diff draws between a removed value and the added value that
replaces it (`inline-diff.replaced-by`, `→`), which a right-to-left renderer may
turn around. Each is one whole message in one catalog, `kitMessages`, with a
stable ID (`status.added`, `table.change-heading`, `absent.not-in-revision`) and
its English default; `KitMessageId` names every ID. A kit renderer words any of
them its own way with `MountOptions.messages`, and every ID it leaves out stays
English:

```tsx
import type {ViewOptions} from '@githubnext/projections-sdk/kit/react'

export const options: ViewOptions = {
  messages: {'status.added': 'Añadido', 'status.removed': 'Eliminado', 'table.change-heading': 'Cambio'},
}
```

A renderer with its own entry passes the same `messages` to `mountRenderer`. A
blank word keeps its English, except `legend.entity-kinds`, which a blank word
leaves out of the legend.

The kit's components read them with `useKitMessage(id)`, which a renderer's own
components can call too, for example `useKitMessage(statusMessageIds[status])`
for a change's word. `statusLabels` is still the English.

The kit's words with arguments (a count, a noun, a name) are Unicode
MessageFormat 2 messages in the same catalog, each a whole sentence:
`fold.unchanged`, `absent.missing`, `graph.label` and the rest
(`KitMessageArguments` lists each one's arguments). A renderer replaces one with
MessageFormat 2 that takes the same arguments, and the kit formats it, its
plurals and numbers in English, the language of the kit's catalog and of a
renderer's replacements:

```tsx
export const options: ViewOptions = {
  messages: {
    'fold.unchanged': `.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
{{{$count} {$things} sin cambios}}`,
  },
}
```

`:kit:noun` says a noun's form for a count (`1 workflow`, `2 workflows`),
`:kit:list` joins a list as the language does and `:kit:case` sets the case a
word starts with; the
[functions](../design/proposals/internationalization.md#functions) lists them
all. A replacement that isn't MessageFormat 2, or takes other arguments than the
English, keeps the English and logs an error; `kitMessageProblems` lists them
for a renderer's own tests. A renderer's own components format one of them with
`useKitMessage(id, args)`, whose arguments are typed by the ID, or
`formatKitMessage(id, args, messages)` outside React. An argument that is data
(a label, a path) is wrapped in Unicode's first-strong isolates (U+2068 and
U+2069), so a right-to-left label can't reorder the sentence around it; nouns,
lists and numbers aren't, so a fold's label keeps its length.

Words only assistive technology hears (a graph card's or relationship's
accessible name, the `was`/`now` around a changed value, `HttpRoute`'s method
change) are messages too (`graph.card`, `graph.clauses`, `value.was-now`,
`route.method-changed` and the rest), formatted without isolates, since spoken
words have no bidirectional reordering to guard against: `formatKitMessage`
takes `{isolate: false}` for them. Where the values are drawn on their own, the
kit puts the message's words around them in visually hidden text, in the
message's order (`spokenGaps`), so a replacement keeps `$before` before
`$after`.

These kit words with arguments still say their English, until the kit words them
as messages too:

- What a summary line of a card says changed inside a value
  (`details changed: {paths} and {count} more`), and a field's declared phrase
  after its name (`@acme/web requires`), which definitions will word (step 3 of
  the [proposal](../design/proposals/internationalization.md)).
- A diff card's `and {count} more changes`.

Until the kit has that message format
([#1903](https://github.com/githubnext/projections/issues/1903)), translating
`nouns` or the no-changes words gives sentences in two languages. `NoChanges`
draws a translated `no-changes.explanation` under the English heading
`No {noun} changes`, and the host's summary bar and PNG footer put translated
nouns inside English sentences, such as `1 servicio added`.

Words a renderer declares to the host and words the kit measures for layout
can't be replaced yet either: the zoom and sort controls' labels (`Zoom in`,
`Sort by`, `Changes first`), legend labels (`No extension`, `{count} more`), a
card's `Inferred` note and an outside system's group (`Data`, `Cache`). The kit
sizes its status cells and graph cards for the renderer's words, up to a third
of the frame's width for a status cell, but it counts their characters rather
than measuring their font, and a width a renderer measures itself from
`statusParts(change)` is measured in English. So a much wider word may end in an
ellipsis there, whole in its tooltip.
