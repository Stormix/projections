---
id: '0097'
title: Marks keep clear of each other
status: proposed
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - overlap
  - overlaps
  - overlapping
  - collision
  - collide
  - occlude
  - occlusion
  - cover
  - covered
  - drawn over
  - on top
  - crossing
  - crosses
  - clutter
  - legibility
  - legible
  - fit
  - shrink to fit
  - shrink
  - left out
  - omit
  - mark
  - marks
  - icon
  - glyph
  - lone icon
  - label
  - text
  - dot
  - ring
  - outline
  - badge
  - halo
  - knockout
  - knocked out
  - content
  - pill
  - edge label
  - label over a line
  - label over what it labels
  - keep clear
  - at rest
  - animation
  - in transit
  - style
  - shared boundary
  - junction
  - renderer design
paths:
  - "packages/renderers/**"
  - packages/cli/templates/SKILL.md
  - docs/agents/create-projection.md
links:
  - .decisions/0025-change-hues-never-nest.md
  - packages/renderers/kit/src/react/graph-canvas/edge-labels.tsx
  - packages/renderers/kit/src/react/halo-text.tsx
  - .decisions/0050-junction-takes-majority-hue.md
  - docs/guides/renderer-kit-components.md
  - https://github.com/githubnext/projections/pull/1920
---

# Marks keep clear of each other

## Decision

A renderer keeps marks from overlapping. A mark is something drawn that carries
content: text, an icon, a dot, a badge, or a line (an edge, a ring or outline, a
rule). Text, icons, dots and badges never overlap one another: a mark that
doesn't fit where it goes shrinks, moves or is left out, and what it would have
said stays in its item's accessible name and tooltip. A label may overlap the
element it labels when a styling technique keeps both legible: today a knockout
or a pill, with others to come. A mark crossing a line it doesn't label is kept
as rare as the layout allows, and where it's unavoidable it gets the same
treatment, so both read. This governs a drawing at rest: each endpoint of a
comparison and any held state. It makes no claim about the frames in transit
during an animation.

## Why

A mark drawn over another hides part of both, so a reader can't tell what either
says, and its color is judged against whatever it happens to cross rather than
the surface it was designed for. Fitting each mark to the room it has, or
dropping it, keeps everything drawn whole and legible, and keeps contrast a
property of the renderer's design rather than of where an item lands.

## Implications

- What a mark sits on isn't a mark it overlaps: text on a card's surface, or an
  icon on a circle's fill, is placed on its ground. The same icon crossing the
  circle's ring, or a name running into a neighboring item, overlaps.
- A boundary two items share is one line, not two marks: the kit draws one line
  between adjacent rows, cards and panels, and a change region's edge over a
  neighbor's rule
  ([renderer kit components](../docs/guides/renderer-kit-components.md)), with
  the hue at a junction settled by 0050. That compositing draws one line where
  two would meet, so this rule doesn't forbid it.
- A mark sized to its room has a floor. For an icon it is the kit's smallest
  icon size; below it, the mark is left out rather than drawn smaller. File
  packing's icon alone shrinks to fit inside its change ring, down to that size,
  and is left out below it
  ([#1920](https://github.com/githubnext/projections/pull/1920)).
- A built-in measures where its marks fall in a browser test, at several widths,
  rather than trusting its layout arithmetic: a mark's drawn box, or its ink,
  against what it must stay clear of.
- A label over the element it labels conforms when a knockout or pill keeps both
  legible: the kit's edge labels on their pills, tinted from their arrow
  (`graph-canvas/edge-labels.tsx`), and file packing's folder names along their
  outlines, on a halo (`HaloText`).
- The kit's boundary headings over the arrows they cross are marks crossing
  lines they don't label: the layout keeps them as rare as it can, and each is
  drawn on a halo, so both read, and conforms.
- A circle's status icon drawn alone, a folder's as well as a file's, keeps
  clear of the circle's change ring: crossing it is never unavoidable, since the
  icon can shrink or be left out inside the ring, as a file's icon alone is.
- Change hues never stack (0025) still holds; this rule is about any two marks,
  whatever their colors.

## Rejected alternatives

- A halo or knockout between text, icons, dots and badges: over another such
  mark it hides content rather than a stretch of line, and crowds the two
  together; it patches an overlap rather than fitting the mark.
- Shrinking a mark without a floor: below a legible size it says less than
  leaving it out and keeping its words in the accessible name.
- Leaving overlaps to each renderer's judgment: a rule each renderer keeps by
  itself drifts, as change status did before the kit held it to one icon and one
  string (0076).
