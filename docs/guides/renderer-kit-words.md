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

So far only words without arguments can be replaced. These kit messages take
arguments, so they stay English until the kit has a message format for them;
each is listed as a whole sentence with its arguments:

- An absent revision with a noun or named inputs (`AbsentDomain`):
  `{label} not added yet`, `{label} removed`, `No {noun} at this revision`,
  `{names} doesn't exist at this revision.` and
  `{names} don't exist at this revision.`, each followed by
  `This change adds it.`, `This change adds them.`, `This change removes it.` or
  `This change removes them.`, and `{count} more` past the names it shows.
- Folds (`Fold`, `useFolds`): `{count} unchanged {noun}`,
  `Hide {count} unchanged {noun}`, `Show {label}` and `Hide {label}`, and a fold
  of mass changes such as `{count} {noun} removed`.
- A comparison without changes (`NoChanges`): `No {noun} changes` and
  `No changes tracked by “{title}”`.
- The graph canvas: `Graph, {count} entities`,
  `Inspect {count} shared dependencies`,
  `{count} edge labels had no room: hover an edge for its kinds.`,
  `{status} · {count}` and `{count} {status}` for identical changes, and its
  cards' and relationships' accessible names, such as
  `Inspect {kind} {label}, {change}, was {before}` and
  `Inspect relationship {name}, {change}, old endpoints`.
- Changed values, for assistive technology: `was {before}, now {after}`,
  `added {value}` and `removed {value}`, and `HttpRoute`'s
  `{status}: method {before} to {after}`.
- A regenerated passage (`GeneratedText`): `{why}; the wording is the same`.
- A status of a domain's own words, drawn as one line (`statusLine`):
  `{first} and {second}`, and `{first}, {second} and {last}` for more. The kit's
  own renamed and changed status is a whole message
  (`status.renamed-and-modified`), never two words joined.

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
