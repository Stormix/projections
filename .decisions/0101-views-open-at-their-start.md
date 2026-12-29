---
id: '0101'
title: A view opens at its start; only an explicit focus moves it
status: accepted
date: 2026-12-28
kind: decision
supersedes: []
superseded_by: []
keywords:
  - opening view
  - opens at its start
  - opens on its changes
  - opening reveal
  - useOpeningReveal
  - focus
  - focusedIds
  - focus request
  - RendererFocus
  - --focus
  - --focus changes
  - --entity
  - --fit
  - open_projection
  - scroll
  - scrolled
  - opens scrolled
  - scroll position
  - first change
  - diff
  - Changes scope
  - changesOnly
  - focusArea
  - opens-at-start
  - opens-fitted
  - snapshot
  - png
  - PR artifact
paths:
  - packages/renderers/kit/src/focus.ts
  - packages/renderers/kit/src/react/shell/**
  - packages/renderers/kit/src/graph-canvas/focus.ts
  - packages/renderers/kit/src/react/graph-canvas/framing.ts
  - packages/renderers/kit/src/content-start.ts
  - packages/renderers/database/src/diff-start.ts
  - packages/renderers/github-actions/src/view.tsx
  - packages/renderers/testing/src/checks/frame/opening.ts
  - packages/renderers/testing/src/checks/frame/opens-at-start.ts
  - packages/renderers/sdk/src/protocol/messages.ts
  - packages/cli/src/snapshot/**
links:
  - packages/renderers/kit/src/focus.ts
  - packages/renderers/kit/src/react/shell/opening-reveal.ts
  - packages/renderers/testing/src/checks/frame/opens-at-start.ts
---

# A view opens at its start; only an explicit focus moves it

## Decision

Every renderer opens its view at its start: a list at its top, a zoomable canvas
fitted or at the readable text floor from the start of its content. A diff, the
Changes scope and the frame's size never move the opening view on their own.

Only an explicit focus moves it: the host's `RendererFocus` naming one item
(`--entity ID`, an agent's `open_projection` focus on an item, a host revealing
a selection), or asking for a comparison's changes (`--focus changes`, an
agent's focus on the changes). `--fit` alone asks to fit everything, not for the
changes.

## Why

- **The start is where the reader expects to be.** A page that opens partway
  down hides its summary and its headings, and reads as broken: the first thing
  a reader does is scroll back up to find where they are.
- **Showing the changes is the Changes scope's job.** It narrows the view to the
  changes and their context, so they fit without scrolling. A scroll on top of
  it adds nothing a reader asked for.
- **An automatic scroll keeps meeting new situations.** Moving the view on open
  competes with the frame settling to its size, the host's own scrolling and
  selections, scope glides and the page's own structure. Each of those needed
  its own fix, and the page still opened cut mid-card in frames shorter than the
  first change.
- **An explicit focus is a request the reader or an agent made.** It can afford
  the machinery to land well, because something asked for it.

## Implications

- The kit's `focusedIds` returns nothing without a request that names an item or
  the changes, so `useOpeningReveal` runs only for an explicit focus. The graph
  canvas's `focusArea` frames only a request; github-actions and the database
  renderer open on changes only when the focus asks for them.
- Images (`--png`, the screenshot tool, pull request snapshots and pages) open
  at the start unless they pass `--focus changes` or `--entity`; one that must
  show a far-down change asks for it, or relies on the Changes scope.
- The `opens-at-start` renderer check fails a view that opens away from its
  start without a focus, in the Changes scope too, and one whose explicit focus
  on the changes leaves every change out of view. `opens-fitted` holds a diff's
  canvas to the same start as any other view.

## Rejected alternatives

- Opening on the first change only when it is below the fold of the final frame
  size: every frame shorter than the page is such a frame, so most views still
  opened partway down.
- Landing the automatic reveal on a row or section boundary: nothing is cut, but
  the page still opens past its summary.
- Turning the reveal off only in embedded frames whose height the host controls:
  every other host still jumps, and it is one more context-specific exception.
