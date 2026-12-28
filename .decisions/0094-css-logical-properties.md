---
id: '0094'
title: Styles use CSS logical properties
status: accepted
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - code style
  - style
  - styles
  - css
  - stylesheet
  - inline style
  - logical properties
  - flow-relative
  - physical properties
  - margin-inline-start
  - inset-inline-start
  - text-align start
  - rtl
  - right to left
  - writing mode
  - stylelint
  - property-layout-mappings
  - logical/inline-styles
  - lint
paths:
  - "**/*.css"
  - "**/*.tsx"
  - "**/*.ts"
  - tools/scripts/check-styles.mjs
  - tools/scripts/logical-rule.mjs
  - tools/scripts/logical-properties.mjs
  - tools/scripts/logical-contexts.mjs
  - eslint.config.js
links:
  - "docs/maintainers/linting.md#rules-of-our-own"
  - "docs/guides/renderer-kit-type.md#sides-and-writing-direction"
---

# Styles use CSS logical properties

## Decision

Every style, in a stylesheet or written in code, uses CSS logical properties for
sides, insets, corners, alignment and viewport units: `margin-inline-start`, not
`margin-left`; `inset-block-start`, not `top`; `padding-block` and
`padding-inline`, not a two-value `padding`; `text-align: start`; `vb` and `vi`,
not `vh` and `vw`. Box sizes may stay `width` and `height` (a size that bounds a
line of text reads best as `max-inline-size`), and `overflow-x` and `overflow-y`
stay until the VS Code the extension supports has `overflow-inline` and
`overflow-block`.

A layout engine's coordinates are exempt: an element a layout or the pointer
places at computed or measured pixel positions (a graph card on its canvas, a
tooltip, an overlay at its button, the swipe divider) keeps `left` and `top`,
marked by a disable comment that gives the reason, for the line or for the file.
SVG `x`, `y` and `text-anchor` aren't CSS properties and aren't affected.

## Why

One rule with nothing to remember is the only kind contributors follow without
being told. Logical properties are that rule: they lay out the same as physical
ones in English and follow the writing direction in any other, so a style
written today doesn't become debt the day a right-to-left language matters.
Coordinates are different: they're positions on a drawing, not page flow, and
whether a diagram mirrors is a design question of its own.

## Implications

- `npm run check:styles` runs Stylelint's `property-layout-mappings`,
  `value-keyword-layout-mappings` and `unit-layout-mappings` over every tracked
  stylesheet; `node tools/scripts/check-styles.mjs --fix` rewrites most of what
  it reports.
- ESLint's `logical/inline-styles` (`tools/scripts/logical-rule.mjs`) holds
  inline styles to the same standard: JSX `style`, objects TypeScript reads as
  `CSSProperties`, `Object.assign(element.style, …)`, `element.style.<property>`
  and `element.animate()` keyframes. Tests and their fixtures are exempt: they
  place things where they check them.
- CSS written inside strings (a webview's boot page, the PR artifact page)
  follows the rule too, though neither linter reads it.

## Rejected alternatives

- Converting only horizontal properties: two rules to remember, and the vertical
  ones are the same work to write either way.
- Converting box sizes to `inline-size` and `block-size` everywhere: an icon's
  or a card's size reads better as `width` and `height`, and neither direction
  changes it.
- Converting coordinates: it would flip a diagram's positions in a right-to-left
  page without deciding whether the diagram should flip.
