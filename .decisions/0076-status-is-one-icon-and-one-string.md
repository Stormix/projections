---
id: '0076'
title: A change's status is one icon and one string
status: accepted
date: 2026-12-26
kind: decision
supersedes: []
superseded_by: []
keywords:
  - change status
  - status
  - status line
  - status footer
  - footer
  - status bar
  - status word
  - status words
  - StatusPart
  - statusLine
  - joinStatusLabels
  - two icons
  - multiple icons
  - icon
  - renamed and modified
  - mixed change
  - describeStatus
  - ChangeFooter
  - SvgChangeStatus
paths:
  - packages/renderers/kit/src/emphasis.ts
  - packages/renderers/kit/src/svg-status.ts
  - packages/renderers/kit/src/react/components.tsx
  - packages/renderers/kit/src/react/status-tab.tsx
links:
  - .decisions/0044-status-icons-never-text-glyphs.md
  - .decisions/0025-change-hues-never-nest.md
---

# A change's status is one icon and one string

## Decision

A change's status, wherever it is drawn (a card's footer, an SVG status line, a
pill's tab, a glyph cell), is exactly one icon followed by one string. A change
worded in several parts (renamed and modified, or a domain's own words such as a
decision record's `Superseded` beside `Modified`) is joined into one string in
sentence case, `Superseded and modified`, drawn with the last part's icon and
hue. The kit enforces it: its status components draw every change through
`statusLine`, so none can draw two icons.

## Why

The owner reviewed a footer that read "◉ Superseded ◉ Modified" and ruled that a
status bar has one icon and then a text string. Two icons read as two changes
and as a list to scan, where one change is being described. A rule each renderer
keeps by itself drifts, so the kit, which every status passes through, holds it.

## Implications

- `StatusPart[]` stays the way a domain words a change (`describeStatus`,
  `SvgChangeStatus`'s `parts`); the kit joins the parts (`statusLine`,
  `joinStatusLabels`) before drawing. `EntityCard`'s `status` and
  `ChangeFooter`'s `status` take one part.
- The joined string keeps its first word's capital and lowers the rest, an
  acronym's capitals kept (`Added and MCP tool`); a repeated word is said once.
- The last part's icon and hue are the line's: for a renamed and modified item,
  the modified icon in amber, its words `Renamed and modified`. The card itself
  stays neutral (0025), as before.
- A domain whose first part matters more words its one part itself: the
  dependencies graph leads a source change with its warning icon
  (`New source host and patch upgrade`), and infrastructure joins a move as an
  action (`Move and replace`).
- Where the string goes when it is long depends on its holder:
  - A table's Change column widens for the longest string rather than wrapping
    it.
  - A status in a holder that grows (a relationship row) wraps between its words
    beside its icon.
  - An HTML card's footer strip (`ChangeFooter`, as `EntityCard` draws it) keeps
    one line, its string ending in an ellipsis with the whole status as its
    tooltip.
  - A graph card whose status fits (`statusFit: 'fit'`, as the dependencies
    graph's does) widens up to the widest card, then wraps its string between
    words beside its icon, its footer growing for the second line, rather than
    cutting it.
- The renderer checks read a status word in any case, since a joined string
  continues in lower case.

## Rejected alternatives

- An icon per part, each in its own hue: the footer the owner rejected.
- The first part's icon: the last part says what happened to the item's content,
  which a glyph cell (`ChangeGlyph`) already showed alone.
