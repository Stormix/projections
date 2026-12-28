---
id: '0079'
title: 'A color mode is light or dark, a theme is what Projections looks like in each, and a theme seed describes one'
status: accepted
date: 2026-12-27
kind: decision
supersedes: []
superseded_by: []
keywords:
  - theme
  - themes
  - theming
  - color mode
  - colour mode
  - colorMode
  - light
  - dark
  - light,dark
  - dark mode
  - light mode
  - "--theme"
  - "--color-mode"
  - "?theme="
  - "?color-mode="
  - theme seed
  - seed
  - preset
  - presets
  - built-in theme
  - built-in seed
  - look
  - GitHub's look
  - github look
  - projector
  - Projector theme
  - claude
  - chatgpt
  - t3code
  - host theme
  - app theme
  - VS Code color theme
  - Copilot app theme
  - embedding bridge theme
  - theme tokens
  - token overrides
  - palette
  - category palette
  - change colors
  - change colours
  - kind color
  - skin
  - appearance
  - style
  - high contrast
  - density
  - matte
paths:
  - packages/cli/src/commands/image.rs
  - packages/cli/src/commands/image/**
  - packages/cli/src/commands/view.rs
  - packages/cli/src/view/theme.rs
  - packages/cli/src/snapshot.rs
  - packages/cli/src/snapshot/settings.rs
  - packages/cli/src/tools/screenshot.rs
  - packages/cli/src/service/sweeps.rs
  - packages/schemas/src/typebox/cli-viewer.ts
  - packages/host/core/src/theme.ts
  - packages/host/core/src/theme-seed.ts
  - packages/host/core/src/app-theme.ts
  - packages/host/core/src/github-theme.ts
  - packages/host/core/src/embedding/**
  - packages/host/inspector/src/shell/theme.ts
  - packages/host/inspector/src/viewer/theme.ts
  - packages/host/inspector/src/export/**
  - packages/host/inspector/src/snapshot/settings.ts
  - packages/integrations/github-action/src/lib.mjs
  - packages/integrations/vscode/package.json
  - packages/integrations/copilot-canvas/extension.mjs
  - docs/contracts/embedding-bridge.md
  - docs/runner/agent-tools.md
  - docs/runner/commands.md
links:
  - docs/design/proposals/color-mode-and-theme.md
  - "https://github.com/githubnext/projections/pull/1693"
  - .decisions/0041-ci-flag-becomes-remote.md
  - .decisions/0048-deprecation-optional-before-1-0.md
---

# A color mode is light or dark, a theme is what Projections looks like in each, and a theme seed describes one

## Decision

`--color-mode` chooses light or dark, and `--theme` chooses a theme (a built-in
theme's name or a theme seed) on every command and page. Each appearance concept
has one name, which every flag, URL parameter, protocol field, API and doc uses:

- A **color mode** is `light` or `dark`, and nothing else. `--color-mode`, the
  URL's `?color-mode=` and the `colorMode` field set it.
- A **theme** is what Projections looks like in both color modes: its colors,
  font families and corner radii, which it resolves to **theme tokens** for
  renderers. Built-in themes have names (`projector`, the default; `github`;
  `claude`; `chatgpt`; `t3code`). `--theme` and the URL's `?theme=` take a
  theme, either a built-in theme's name or a theme seed.
- A **theme seed** is the JSON that describes a theme by a few colors and font
  families for each color mode, from which Projections derives the rest.
- A **host theme** is a theme the host supplies while it runs (VS Code's color
  theme, the Copilot app's, a framing page's `theme` message), rather than one a
  link or file carries.

"Look" and "preset" are retired. "Palette" alone is retired: say category
palette or command palette. Image framing (`--frame`, `--matte`), sizes, reduced
motion and locale aren't part of a theme.

The [design document](../docs/design/proposals/color-mode-and-theme.md) has the
inventory, the decision tests, the surface and the breaking changes.

## Why

Projections added the word "theme" before it had its theme-like concepts in
view. `--theme` took color modes (`light,dark`) on `show` and `compare`, and a
theme seed on `view`. GitHub's appearance was a "look" in the CLI
(`snapshot::Look`) and the snapshot URL (`look=github`), but a `theme` in
exported pages (`ExportFile.theme`), although it is a theme seed plus GitHub's
corner radii (`githubThemeSeed`). The Inspector's "Theme: Dark" command picked a
color mode. If one name covers two concepts, a reader can't tell from a flag
which one it sets. If one concept has two names, a reader can't tell that two
flags set the same thing.

## Implications

- `show` and `compare` take `--color-mode light|dark|light,dark` for images, and
  `view screenshot` takes `--color-mode light|dark`. The old
  `--theme light|dark|light,dark` stays for one minor version as a hidden,
  deprecated alias that warns, with a removal issue, as `--ci` did
  ([0041](0041-ci-flag-becomes-remote.md),
  [0048](0048-deprecation-optional-before-1-0.md)). No theme may be named
  `light`, `dark` or `system`.
- `--theme` takes a built-in theme's name, inline JSON or a JSON file, on every
  command that draws: `view`, and `show` and `compare` for images and `--html`
  pages alike. `--pr-artifact` defaults to `github`.
- Whatever a theme is given by, it resolves per color mode, from the highest
  source down: a live host theme, the link's `?theme=`, a theme written into the
  file, a host theme the page detects, then `projector`. The color mode resolves
  the same way, with the reader's explicit choice on top and their system
  preference at the bottom.
- The renderer protocol doesn't change: `RendererEnvironment.theme` is the theme
  resolved in one color mode (`colorMode` and its `tokens`).
- `projections.screenshot` JSON gains an optional `colorMode`. Its required
  `theme` stays a color mode until that schema's next major version
  ([0012](0012-additive-schemas.md)).
- Agent tools' `theme: light|dark` arguments become `colorMode`. The embedding
  bridge's `theme` message takes `colors` with a seed's keys, which an artifact
  announces with a `theme-colors` capability so that published pages keep
  working. Its `tokens` field (GitHub design token names) is deprecated.
- An `InspectorHost.theme` still decides both color modes whole, and a framing
  page's `theme` message decides the one it names.
- One registry of built-in themes serves the CLI and the pages, in place of the
  CLI's `PRESETS` and the host's `githubThemeSeed`.

## Rejected alternatives

- One `--theme` that takes either color modes or a seed: a reader can't tell
  from `--theme light` which concept it sets, and images can't take a theme and
  a color mode together.
- "Look" for whole appearances and "theme" for color modes: "theme" means a
  whole appearance in VS Code, the Copilot app and every embedder's design
  system, and `view --theme` already ships with that meaning.
- "Color scheme" for light or dark: CSS's `color-scheme` and
  `prefers-color-scheme` already use it, while the code and the embedding bridge
  already say `colorMode`.
- Making seeds and themes one concept: a seed is data that someone writes, and a
  theme is what draws. A built-in theme can set more than a seed can (`github`
  sets corner radii), and VS Code's color theme isn't a seed at all.
