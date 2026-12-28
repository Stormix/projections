# Proposal: color modes, themes and theme seeds

Status: **Adopted 2026-12-27
([0079](../../../.decisions/0079-color-mode-and-theme.md)), not yet
implemented.** The names and the surface below are decided. The
[open questions](#open-questions) don't change any name and remain open.
[#1693](https://github.com/githubnext/projections/pull/1693)
(`show|compare --html --theme SEED`) takes these names before it lands.

Projections added the word "theme" before it had all of its theme-like concepts
in view. Today `--theme` takes color modes on `show` and `compare` and a theme
seed on `view`. GitHub's appearance is called a "look" in one place and a theme
in another. The Inspector's "Theme: Dark" picks a color mode. The embedding
bridge's `tokens` aren't theme tokens. This proposal catalogs every theme-like
concept and where it is set, gives each one name with a test for telling it
apart from its neighbors, and proposes the flags, URL parameters, protocol
fields and APIs under those names. Before 1.0 any of these may break, as long as
the release notes say so
([0048](../../../.decisions/0048-deprecation-optional-before-1-0.md)), so every
breaking change below is marked, with its release-note line drafted.

## Recommendation

1. **Color mode** is `light` or `dark`. `show` and `compare` set it with
   `--color-mode` (today's `--theme light,dark`), and `?color-mode=` and
   `colorMode` set it everywhere else.
2. A **theme** is what Projections looks like in both color modes. `--theme` and
   `?theme=` take one everywhere: a **built-in theme**'s name (`projector`, the
   default; `github`; `claude`; `chatgpt`; `t3code`) or a **theme seed**, the
   JSON that describes one. Images can take a theme too, which they can't today.
3. "Look" and "preset" are retired. GitHub's look becomes the built-in theme
   `github`, and the presets become built-in themes.
4. A theme and a color mode each resolve from one precedence order, the same on
   every surface (see [precedence](#precedence)).
5. The renderer protocol doesn't change.
6. `--theme light|dark|light,dark` stays for one minor version as a deprecated
   alias of `--color-mode`, as `--ci` stayed for `--remote`
   ([0041](../../../.decisions/0041-ci-flag-becomes-remote.md)).

#1693's feature, a theme written into an `--html` page that its link's `?theme=`
and a framing page's `theme` message can override, survives intact. Only its
flag changes: `--theme` takes the theme, and the color modes images draw in move
to `--color-mode`. That removes #1693's rules for mixing the two forms in one
flag (`check_theme`, `ThemeOption`).

## Settled decisions this touches

- [0007](../../../.decisions/0007-no-design-system.md), nothing depends on a
  design system: every theme still reaches renderers and the host's chrome as
  the kit's own theme tokens. A theme is a set of values for those tokens, never
  a component library. The [skin](#12-skin-proposed-not-implemented) proposal is
  where swapping components is discussed, and it has to reckon with 0007 on its
  own.
- [0048](../../../.decisions/0048-deprecation-optional-before-1-0.md), breaking
  changes before 1.0: every deprecation below ships with a tracking issue for
  its removal, opened by the pull request that deprecates it, and is listed
  under behavior changes.
- [0041](../../../.decisions/0041-ci-flag-becomes-remote.md), `--ci` becomes
  `--remote`: the precedent for renaming a flag with a hidden alias for one
  minor version. `--theme light,dark` → `--color-mode light,dark` follows it.
- [0040](../../../.decisions/0040-no-surprise-network-use.md), no surprise
  network use: a theme loads nothing. A built-in theme's name resolves from the
  registry built into the CLI and the page, a seed file is read locally, and a
  seed's font families are names the reader already has. Nothing here adds a
  network access.
- [0006](../../../.decisions/0006-browser-safe-packages.md) and
  [0008](../../../.decisions/0008-downward-dependencies.md): the built-in theme
  registry is plain data in host core, which the CLI embeds when it is built. It
  sits at the top of the dependency order, so it's free to.
- [0025](../../../.decisions/0025-change-hues-never-nest.md) and
  [0050](../../../.decisions/0050-junction-takes-majority-hue.md): change colors
  keep their names and rules. This proposal only says where they sit (in a
  theme's tokens, but out of a seed's reach).
- [0012](../../../.decisions/0012-additive-schemas.md), JSON Schemas evolve
  additively within a major version: one published schema names a color mode
  `theme`, `projections.screenshot`
  (`packages/schemas/src/typebox/cli-viewer.ts:107,132`). Its `theme` stays a
  required color mode for this major, and it gains an optional `colorMode` with
  the same value (see [published JSON](#published-json)). The exported page's
  data and the snapshot page's query are written and read by the same build, so
  renaming them is internal.

## Inventory

Every theme-like concept in the repository as of `main` at 9151ddd, plus #1693's
additions. Paths are from the repository root, and line numbers are on `main`
unless marked #1693.

### 1. Light or dark

Called `theme`, `Theme`, `colorMode`, `ColorMode` and "colour mode".

| Where                                                    | Name today                                                               | Values and default                   | Citation                                                                                                                                                                     |
| -------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `show` and `compare` images                              | `--theme`, Rust `Theme`                                                  | `light`, `dark`, `light,dark`; light | `packages/cli/src/commands/image.rs:23-28,171-183`; `docs/reference/cli.md:325,588`                                                                                          |
| Image file names                                         | `files.light.png`, `<id>.<theme>.png`                                    |                                      | `packages/cli/src/commands/image.rs:105-113`; `packages/integrations/github-action/src/lib.mjs:411-414`                                                                      |
| Snapshot settings                                        | `snapshot::Theme`                                                        | light or dark                        | `packages/cli/src/snapshot/settings.rs:12-25`                                                                                                                                |
| Snapshot page query (CLI → bundled page)                 | `?theme=light\|dark`                                                     | light                                | `packages/cli/src/snapshot.rs:237-241`; `packages/host/inspector/src/snapshot/settings.ts:16,44-45`                                                                          |
| `view screenshot` (renderer and `--page`)                | `--theme`, Rust `Theme`                                                  | `light`, `dark`; the page's          | `packages/cli/src/commands/view.rs:108-110`                                                                                                                                  |
| `projections.screenshot` JSON (`view screenshot --json`) | `theme`, required                                                        | the color mode drawn                 | `packages/schemas/src/typebox/cli-viewer.ts:89-140`                                                                                                                          |
| MCP `screenshot` tool                                    | `theme`                                                                  | `dark`, else light                   | `packages/cli/src/tools/screenshot.rs:81-85`                                                                                                                                 |
| VS Code language model screenshot tool                   | `theme`                                                                  | `light`, `dark`; the view's          | `packages/integrations/vscode/package.json:1481-1488`                                                                                                                        |
| Copilot canvas screenshot                                | forwarded key `theme`                                                    |                                      | `packages/integrations/copilot-canvas/extension.mjs:156`                                                                                                                     |
| CLI service thumbnails                                   | `/api/sweep/thumbnail?theme=`                                            | light, dark; light                   | `packages/cli/src/service/sweeps.rs:281-288`                                                                                                                                 |
| Onboarding drawing                                       | `snapshot::Theme::Light`, fixed                                          | light                                | `packages/cli/src/onboard/drawing.rs:160`                                                                                                                                    |
| GitHub Action snapshots                                  | none: always both, via `--theme light,dark`                              | both                                 | `action.yml:66-71`; `packages/integrations/github-action/src/lib.mjs:428-439,477-480`                                                                                        |
| Pull request comment images                              | `<picture>` with `prefers-color-scheme`                                  | the reader's                         | `packages/integrations/github-action/src/pull-request/picture.mjs:25`                                                                                                        |
| Renderer protocol                                        | `ColorMode`, `RendererTheme.colorMode`                                   | light, dark                          | `packages/renderers/sdk/src/protocol/frame.ts:27,36-37`                                                                                                                      |
| Host core                                                | `ColorMode`, `systemColorMode`, `viewOptions(…, colorMode, …)`           |                                      | `packages/host/core/src/theme.ts:17-20`; `packages/host/core/src/ui/view/options.ts:8`                                                                                       |
| Embedding bridge `theme` message                         | `colorMode`                                                              | light, dark                          | `packages/host/core/src/embedding/protocol.ts:40`; `docs/contracts/embedding-bridge.md:116,177`                                                                              |
| Copilot app canvas, T3 Code, a framing page              | `data-color-mode` on the root or body                                    |                                      | `packages/host/inspector/src/viewer/theme.ts:126-129`                                                                                                                        |
| VS Code                                                  | `VscodeThemeKind` → `vscodeColorMode`; body `vscode-light`/`vscode-dark` |                                      | `packages/host/vscode-ui/src/theme/kinds.ts:1-20`; `packages/integrations/vscode/src/webview/theme.ts:5-11`; `packages/integrations/vscode/src/viewing/recent-commits.ts:13` |
| Reader's system                                          | `prefers-color-scheme`                                                   |                                      | `packages/host/inspector/src/viewer/theme.ts:118,127`                                                                                                                        |
| Storybook toolbar                                        | "Theme"                                                                  | Light, Dark                          | `tools/storybook/.storybook/preview.tsx:5-16`                                                                                                                                |

### 2. The reader's choice of color mode

The Inspector's `ThemePreference` (`auto`, `light`, `dark`), saved in
`localStorage` under `projections-inspector-theme` and shown as the commands
"Theme: System", "Theme: Light" and "Theme: Dark" in the group "Theme"
(`packages/host/inspector/src/shell/theme.ts:6-7,42-54`). System follows the
host's color mode when there is one, and the operating system's otherwise
(`:40`).

### 3. A whole appearance in both color modes

Called a theme, look, app theme or host theme. Each row is one theme:

| Theme                    | What it is today                                                     | How it's set                                                                             | Citation                                                                                                                                                                                                                             |
| ------------------------ | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Projector (default)      | the token set's defaults, "the Projector theme"                      | nothing set                                                                              | `packages/renderers/sdk/src/tokens.ts:16`; `docs/reference/theme-tokens.md:19`; `packages/host/core/src/ui/lib/tokens.ts:7-10`                                                                                                       |
| GitHub                   | `githubThemeSeed` plus GitHub's corner radii; "GitHub's look"        | `--pr-artifact` (export `theme: 'github'`); snapshot `look=github` (no CLI path sets it) | `packages/host/core/src/github-theme.ts:17-43`; `packages/cli/src/snapshot/settings.rs:48-56`; `packages/cli/src/snapshot.rs:242-244`; `packages/host/inspector/src/export/data.ts:37-50`; `docs/setup/pull-request-artifacts.md:42` |
| Claude, ChatGPT, T3 Code | built-in seeds, `PRESETS`                                            | `view --theme claude`; #1693's `--html --theme`                                          | `packages/cli/src/view/theme.rs:22-103`; `docs/runner/agent-tools.md:348-351,366-373`                                                                                                                                                |
| A custom seed's          | a theme seed                                                         | `view --theme SEED`, `?theme=`; #1693's `--html --theme SEED`                            | `packages/cli/src/commands/view.rs:200-205`; `packages/host/inspector/src/viewer/theme.ts:79-83`                                                                                                                                     |
| The Copilot app's        | its canvas variables mapped to tokens                                | detected on the canvas document                                                          | `packages/host/core/src/copilot-canvas-theme.ts:13,64`; `packages/host/inspector/src/viewer/theme.ts:106-131`                                                                                                                        |
| VS Code's color theme    | `--vscode-*` variables mapped to every token, change colors included | VS Code (live)                                                                           | `packages/host/vscode-ui/src/theme/tokens.ts:44-50`; Inspector webview: color mode and accent only, `packages/integrations/vscode/src/webview/theme.ts:5-11`                                                                         |
| A framing page's         | the embedding bridge's `theme` message                               | the framing page (live)                                                                  | `packages/host/core/src/embedding/protocol.ts:40`; `packages/host/core/src/embedding/theme.ts:14-31`; `docs/contracts/embedding-bridge.md:114-178`                                                                                   |
| An embedding host's      | `InspectorHost.theme`: `colorMode`, `accent`, `tokens`, `modes`      | the host (live)                                                                          | `packages/host/inspector/src/host.tsx:10-19,39-43`                                                                                                                                                                                   |

Code names for the same idea vary too. `applyAppTheme`, `AppThemeColors` (the
same keys as `ThemeSeedColors`), `appThemeTokens`, `hostTheme()` (which returns
a `RendererTheme` for one mode, not a host's theme), `InspectorHostTheme`,
`bundledTheme` and `pageTheme` (`packages/host/core/src/app-theme.ts:39-59`,
`packages/host/core/src/theme.ts:8-10`,
`packages/host/inspector/src/viewer/theme.ts:61,116,193`).

### 4. The JSON that describes a theme

`ThemeSeed`: `light` and `dark`, each a `ThemeSeedColors` with `background`
(required), `text`, `muted`, `border`, `accent`, `focus`, `sans` and `mono`. It
is checked whole, capped at 512 characters a value and 4096 a seed, and loads no
fonts (`packages/host/core/src/theme-seed.ts:13-33,52-94`). The CLI checks it
the same way (`packages/cli/src/view/theme.rs:14-20,109`). Docs call its output
"the viewer's full palette" (`docs/runner/agent-tools.md:321-323`). The
embedding bridge carries one mode's colors by GitHub design token names
(`bgColor-default` → `background`, and so on) in a field named `tokens`
(`packages/host/core/src/embedding/theme.ts:14-31`).

### 5. Theme tokens

The complete set of named values a theme resolves to in one color mode, sent to
renderer frames as `RendererEnvironment.theme = {colorMode, tokens, version}`
and read as `--projections-<name>`
(`packages/renderers/sdk/src/protocol/frame.ts:27-45,97-110`;
`packages/renderers/sdk/src/tokens.ts`; `docs/reference/theme-tokens.md`). The
host's own chrome reads a mapped subset as `--pj-*`
(`packages/host/core/src/app-theme.ts`, `hostChromeVariables`). Optional
`stage-*` tokens are layout room a host leaves, not appearance.

### 6. Change colors

`color-added`, `color-removed`, `color-modified` and `color-moved`, with their
`-muted`, `-emphasis`, `-border` and `-highlight` variants, are theme tokens. In
the kit, `--green`, `--red`, `--amber` and `--violet` are their "change hues"
(`docs/guides/renderer-kit.md:521-529`;
[0025](../../../.decisions/0025-change-hues-never-nest.md)). A theme derived
from a seed keeps Projections' change colors, corrected for contrast. VS Code's
color theme sets them from its git decoration colors
(`packages/host/vscode-ui/src/theme/tokens.ts:44-48`). The Copilot app's doesn't
(`packages/integrations/copilot-canvas/README.md:40-45`).

### 7. Category colors

The `chart-1` to `chart-16` tokens, `categoryPalette`, `paletteLegend` and
`languageColor(language, colorMode)` tell categories apart
(`packages/renderers/sdk/src/tokens.ts:38-46`;
`docs/guides/renderer-kit.md:488-510`). "Palette" also names the command palette
(`packages/host/inspector/src/shell/palette.tsx`), an image's 256-color PNG
palette (`docs/design/pull-request-artifact-pages.md:90-96`) and the default
UI's `projectorPalette`.

### 8. A kind's color

A definition's `presentation.kinds.<kind>.color`, a meaning or a categorical
hue, which renderers receive as `RendererProjection.kinds`
(`packages/renderers/sdk/src/protocol/frame.ts:59-80`). The definition's author
sets it.

### 9. High contrast

VS Code's high contrast themes map to a color mode (dark, or light for High
Contrast Light), and they change how a theme draws: stronger text, edges in
place of stepped fills, no shadows
(`packages/host/vscode-ui/src/theme/kinds.ts:1-20`,
`packages/host/vscode-ui/src/theme/tokens.ts`). Stylesheets also handle
`forced-colors`. Nothing outside VS Code has a high contrast theme.

### 10. Image framing and size

`--frame card|none`, `--matte COLOR` (the color outside a card's corners, for
formats without alpha), `--width`, `--height`, `--max-*` and `--scale`
(`packages/cli/src/commands/image.rs:44-50,184-204`;
`packages/cli/src/snapshot/settings.rs:58-146`).

### 11. Reader preferences and medium

`RendererEnvironment.reducedMotion`, `locale` and `medium` (interactive or
static) (`packages/renderers/sdk/src/protocol/frame.ts:94-110`). A pull request
comment shows a still to readers who prefer reduced motion
(`packages/integrations/github-action/src/pull-request/picture.mjs`).

### 12. Skin (proposed, not implemented)

A host UI's implementation of the shared primitives, plus a theme token map
(`docs/design/proposals/host-ui-architecture.md:145-163`). Its "density"
(control heights) is the only density in the repository, and it's proposed too.

### 13. Precedence today

- **Viewer** (`viewerTheme`, `pageTheme`): an `InspectorHost.theme` wins whole.
  Otherwise, per color mode, the URL's seed beats the Copilot app's theme, which
  beats the default. Color mode comes from the Copilot app, else
  `data-color-mode`, else `prefers-color-scheme`. The Inspector's Light or Dark
  choice beats all of them
  (`packages/host/inspector/src/viewer/theme.ts:89-131`;
  `packages/host/inspector/src/shell/theme.ts:40`;
  `docs/runner/agent-tools.md:363-364`).
- **Exported page** (#1693): the bridge's colors in its color mode, keeping the
  seed's font families, beat the URL's seed, which beats the written seed, which
  beats the default (or, on a `--pr-artifact` page, GitHub's). The bridge's
  color mode replaces `prefers-color-scheme`
  (`packages/host/inspector/src/export/theme.ts`,
  `packages/host/inspector/src/viewer/theme.ts` `bundledTheme`, #1693;
  `docs/runner/html-pages.md`, #1693).
- **Images**: only the color mode is chosen. The theme is always Projector's.

These two orders agree: each is a slice of one order, which
[precedence](#precedence) states.

### 14. Gaps: where a theme or color mode can't be set

- Images can't take a theme. `Look::Github` is plumbed through to the snapshot
  page, but no command sets it, so even `--pr-artifact` comment images can't
  match the GitHub-themed page beside them.
- An `--html` page can't be given a color mode without a framing page: it always
  follows the reader's system.
- The GitHub Action always draws both color modes in Projector's theme, and has
  no input for either.
- `view --theme` can't name `github` or `projector`, and #1693's `--theme` can't
  either.
- Agent screenshot tools take a color mode but no theme.
- VS Code and the Copilot app take no theme setting. That's deliberate: they
  follow their host theme, and a `?theme=` link still overrides it in the
  Copilot app.
- No density setting, and no high contrast outside VS Code.
- A seed can't set change colors, radii or the category palette. That's
  deliberate for change colors: a seed can only recolor
  (`docs/contracts/embedding-bridge.md:174-178`).

## Vocabulary

One name per concept. "Not" lists the words this proposal retires for it.

| Concept      | Name                                       | Definition                                                                                                                                     | Not                                           |
| ------------ | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1            | **color mode**                             | `light` or `dark`: which of a theme's two variants draws.                                                                                      | theme, colour mode, color scheme, appearance  |
| 2            | **color mode preference**                  | The reader's choice in a host: `system`, `light` or `dark`. `system` follows the host's color mode, else the operating system's.               | theme preference                              |
| 3            | **theme**                                  | What Projections looks like in both color modes: colors, font families and corner radii, which resolve to theme tokens.                        | look, style, skin, palette, preset, app theme |
| 3            | **built-in theme**                         | A theme that ships with Projections, by name: `projector` (the default), `github`, `claude`, `chatgpt`, `t3code`.                              | preset, built-in seed, look                   |
| 3            | **host theme**                             | A theme the host supplies while it runs: VS Code's color theme, the Copilot app's, a framing page's `theme` message, an `InspectorHost.theme`. | app theme                                     |
| 4            | **theme seed**                             | The JSON that describes a theme: a few colors and font families for `light`, `dark` or both, from which Projections derives the rest.          | preset, palette, theme file                   |
| 5            | **theme tokens**                           | Every named value (`--projections-<name>`) a theme resolves to in one color mode. Renderers see only these, never a seed.                      | (bridge `tokens`, which are GitHub's names)   |
| 6            | **change colors**                          | The theme tokens that mean added, removed, modified and moved. Each one's family of shades is its **change hue**.                              |                                               |
| 7            | **category palette**                       | The `chart-*` and language colors that tell a field's categories apart.                                                                        | palette (bare)                                |
| 8            | **kind color**                             | The color a definition gives a kind of item.                                                                                                   |                                               |
| 9            | **high contrast**                          | A property of a host theme (VS Code's high contrast themes). It isn't a color mode.                                                            | a third color mode                            |
| 10           | **frame**, **matte**, size, scale          | How an image is cut and sized. They aren't part of a theme, even though `--matte` is a color.                                                  | theme                                         |
| 11           | **reduced motion**, **locale**, **medium** | The reader's preferences and the kind of output, in `RendererEnvironment`. They aren't part of a theme.                                        | theme                                         |
| 12           | **skin**                                   | A host UI's implementation of the shared components (proposed). It changes which components draw, never their values.                          | theme                                         |
| (none today) | **density**                                | Reserved for a setting of control and row sizes, separate from any theme, if one is ever added.                                                |                                               |

"Palette" is used only qualified: category palette, command palette, PNG
palette. "Look", "preset" and "app theme" leave the docs and the code.

### Decision tests

Use these where two names seem to fit.

- **Color mode or theme?** If the value is `light` or `dark`, it's a color mode.
  Every theme has both, so choosing one never chooses a theme. Anything else
  that changes colors, fonts or radii is a theme.
- **Theme or theme seed?** A seed is something you can write down: a JSON object
  with `light` or `dark` keys, inline or in a file. A theme is what draws. A
  name always names a theme. `claude` is a built-in theme whose definition
  happens to be a seed, and `github` is one whose definition is a seed plus
  corner radii. An option that takes "a theme" accepts a theme's name or a seed
  that describes one.
- **Host theme or a theme you chose?** Ask how it arrives, not who chose it. A
  theme the host supplies while the page runs (an API, a bridge message, the
  variables the Copilot app mirrors) is a host theme. A theme in a link
  (`?theme=`) or written into a file (`--theme`) is chosen, even when a host's
  harness wrote the link, as T3 Code's agent does with `?theme=t3code`.
- **Theme tokens or a seed?** Tokens are the complete output, one value per
  token per color mode, and renderers read them. A seed is the small input. If a
  renderer can read it, it's a token.
- **Change color, category palette or kind color?** If the color means a kind of
  change, it's a change color. If it tells a field's values apart, it's the
  category palette. If a definition chose it for a kind, it's a kind color.
- **Theme or skin?** If it changes only values (colors, fonts, radii), it's a
  theme. If it changes which components draw, it's a skin.
- **Theme or an image setting or reader preference?** A theme's effect goes
  through theme tokens. `--matte`, `--frame`, sizes, reduced motion and locale
  don't, so they aren't part of a theme.

### Worked examples

| Example                                                                                                                                | Today's word            | Name under this proposal                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------- |
| `projections show --png files.png --theme light,dark`                                                                                  | theme                   | two color modes: `--color-mode light,dark`                                      |
| `projections view show --theme t3code`                                                                                                 | theme seed (preset)     | the built-in theme `t3code`. T3 Code's live `data-color-mode` is the color mode |
| `?theme=%7B%22dark%22%3A%7B%22background%22%3A%22%23000%22%7D%7D` in a viewer link (`{"dark":{"background":"#000"}}`, percent-encoded) | theme seed              | a theme, given by a seed, in the link                                           |
| A pull request artifact in "GitHub's look"                                                                                             | look, `theme: 'github'` | the built-in theme `github`                                                     |
| VS Code's Dark High Contrast                                                                                                           | theme kind              | a host theme (VS Code's color theme) in the dark color mode, with high contrast |
| `{type: 'theme', colorMode: 'dark', tokens: {'bgColor-default': …}}`                                                                   | theme                   | a color mode and a host theme's colors for that mode (proposed field: `colors`) |
| Inspector "Theme: Dark"                                                                                                                | theme                   | color mode preference: "Color mode: Dark"                                       |
| Storybook "Theme" and "VS Code theme" toolbars                                                                                         | theme, theme            | "Color mode", and a host theme ("VS Code theme" stays)                          |
| `--matte '#ffffff'`                                                                                                                    | (a color)               | an image setting, not a theme                                                   |
| `chart-3`, `languageColor('Rust', 'dark')`                                                                                             | palette                 | category palette                                                                |
| "derives the viewer's full palette" (`docs/runner/agent-tools.md:322`)                                                                 | palette                 | "derives the viewer's whole theme"                                              |

## Surface

### Command line

| Command                                              | Option                            | Takes                                                                                                                                                           | Default                                       | Change                                                             |
| ---------------------------------------------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------ |
| `show`, `compare` with `--png`, `--apng`, `--frames` | `--color-mode`                    | `light`, `dark` or `light,dark`; both lays out once and draws each, `FILE.<mode>.png`                                                                           | `light`                                       | **Breaking** (renamed from `--theme`; alias for one minor version) |
| `show`, `compare` with `--html`                      | `--color-mode`                    | one mode: the color mode the page opens in, below the reader's choice, a live host and the link (see [precedence](#precedence)); both, the default, writes none | `light,dark`                                  | New                                                                |
| `show`, `compare` (images and `--html`)              | `--theme`                         | a built-in theme's name, inline JSON or a JSON file (`./github` for a file named `github`)                                                                      | `projector`; `github` with `--pr-artifact`    | New for images; replaces #1693's mixed flag                        |
| `view`, `view show`                                  | `--theme`                         | the same                                                                                                                                                        | the page's (its host theme, else `projector`) | Gains `projector` and `github`                                     |
| `view screenshot` (renderer and `--page`)            | `--color-mode`                    | `light` or `dark`                                                                                                                                               | the page's                                    | **Breaking** (renamed from `--theme`; alias for one minor version) |
| `view screenshot` (renderer)                         | `--theme`                         | a theme, as on `show`                                                                                                                                           | the page's                                    | New                                                                |
| `show`, `compare`, `view screenshot`                 | `--theme light\|dark\|light,dark` | deprecated alias of `--color-mode`; warns and names `--color-mode`                                                                                              |                                               | Removed after one minor version (tracking issue)                   |

No built-in theme may be named `light`, `dark` or `system`, so the alias can't
be mistaken for a theme while it lasts. Images take a theme and color modes
together: `--theme github --color-mode light,dark` draws GitHub's light and dark
images.

### URL parameters

| Page                                       | Parameter               | Takes                                                                                                      | Change                                                                                                |
| ------------------------------------------ | ----------------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Viewer, `--html` page                      | `?theme=`               | a built-in theme's name or a seed's JSON                                                                   | Gains names (today: a seed's JSON only)                                                               |
| Viewer, `--html` page                      | `?color-mode=`          | `light` or `dark`: the page's color mode, over a written one and below the reader's choice and a live host | New                                                                                                   |
| Snapshot page (`?view=snapshot`, CLI only) | `color-mode=`, `theme=` | as above                                                                                                   | Internal: replaces `theme=light\|dark` and `look=github`                                              |
| CLI service `/api/sweep/thumbnail`         | `color-mode=`           | `light` or `dark`                                                                                          | Renamed from `theme=`. Takes both for one minor version, since a host may run a different CLI version |

### Protocols

- **Renderer protocol:** unchanged. `RendererEnvironment.theme` is the theme
  resolved in one color mode (`colorMode`, `tokens`, `version`). Only its doc
  comments change, from "host theme" to "the theme, resolved in the host's color
  mode" (`packages/renderers/sdk/src/protocol/frame.ts:30-45`).
- **Embedding bridge `theme` message:** `type: 'theme'` and `colorMode` stay. It
  gains `colors`, one color mode of a seed (`background`, `text`, `muted`,
  `border`, `accent`, `focus`, each any CSS Color 4 color, as today). A version
  1 artifact refuses a message with a field it doesn't know
  (`packages/host/core/src/embedding/parse.ts:53-61,75`), so `colors` is
  negotiated. An artifact that takes it lists a new capability, `theme-colors`,
  in `ready`. An embedder sends `colors` only to an artifact that lists it, and
  sends `tokens` otherwise, so pages published before the change keep working.
  `tokens`, keyed by GitHub design token names, is deprecated and maps to
  `colors` as it does today. The protocol version stays `1`: the change is
  additive, and removing `tokens` later is the breaking step.
- **Exported page data** (written and read by one build): `ExportFile.theme`
  holds the page's theme, `{name}` or `{seed}`, plus its `colorModes`. That
  replaces today's `theme: 'github'` and #1693's `seed`.

### Published JSON

`projections.screenshot`, which `view screenshot --json` prints, gains an
optional `colorMode` with the same value as `theme`, in both its rendered and
`--page` forms. `theme` stays a required color mode for this major version of
`cli/screenshot`, as [0012](../../../.decisions/0012-additive-schemas.md)
requires, and its description says it is the color mode under its former name.
The schema's next major removes it. Until then, the theme a screenshot draws in
is never reported in a field named `theme`.

### Hosts and integrations

- **Inspector:** the commands become "Color mode: System", "Color mode: Light"
  and "Color mode: Dark", in a group "Color mode" with the keywords
  `theme appearance light dark`, so searching for "theme" still finds them.
  `ThemePreference` becomes `ColorModePreference`, with `system` in place of
  `auto`, and its key becomes `projections-inspector-color-mode`. The old key is
  read once if the new one is missing, so nobody's choice resets.
- **Agent tools:** the MCP `screenshot` tool, VS Code's language model
  screenshot tool and the Copilot canvas's forwarded screenshot arguments take
  `colorMode` (`light`, `dark`) in place of `theme`. They gain an optional
  `theme`, as `--theme` takes one.
- **GitHub Action:** it draws with `--color-mode light,dark`, falling back to
  `--theme light,dark` for a CLI from before the rename, as `predatesBothThemes`
  falls back today. Whether it takes a `snapshot-theme` input is an
  [open question](#open-questions).
- **VS Code extension and Copilot canvas:** no theme setting. They follow their
  host theme, which is what a person there expects. The Copilot canvas still
  takes a `?theme=` link over it.
- **Storybook:** the "Theme" toolbar becomes "Color mode".

### APIs (host packages are private, so internal)

| Today                                                        | Proposed                                                                                                                |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| CLI `PRESETS` (Rust) and host `githubThemeSeed` (TypeScript) | one `builtInThemes` registry in host core (name → seed, plus extra tokens such as GitHub's radii), which the CLI embeds |
| `AppThemeColors`, `appThemeTokens`                           | `ThemeSeedColors` (one shape), `seedThemeTokens`                                                                        |
| `hostTheme(colorMode, overrides)`                            | `rendererTheme(colorMode, overrides)`, since it builds a `RendererTheme`                                                |
| `snapshot::Look`, `look`                                     | a theme on the snapshot request                                                                                         |
| Rust `Theme` (image) and `snapshot::Theme`                   | `ColorMode`                                                                                                             |
| #1693's `ThemeOption`, `check_theme`                         | gone: `--theme` is always a theme, and `--color-mode` always color modes                                                |
| `EmbedderMessage` `theme.tokens`                             | `theme.colors`, behind the `theme-colors` capability (deprecated `tokens` kept until its removal)                       |

## Precedence

A theme resolves per color mode, from the highest source that gives that mode
down:

1. **A live host theme:** an `InspectorHost.theme` (VS Code), or a framing
   page's `theme` message.
2. **The link:** `?theme=`, a name or a seed.
3. **The file:** the theme `--theme` wrote into an `--html` page, or `github` on
   a `--pr-artifact` page.
4. **A detected host theme:** the Copilot app's variables on the canvas
   document.
5. **The default:** `projector`.

Each source decides the color modes it covers, and a mode it doesn't cover falls
through to the next source:

- An `InspectorHost.theme` covers both color modes, as it does today
  (`packages/host/inspector/src/viewer/theme.ts:94`). It is the host's whole
  theme: in a mode it gives no tokens for, the page draws `projector`, never a
  seed from below. So a VS Code reader who chooses Light, with a host theme that
  colors only dark, still gets `projector` in light, not the link's seed.
- A framing page's `theme` message covers the one color mode it names. It
  carries no font families, so in that mode it keeps the families of the source
  below it, as #1693 does.
- A seed covers the modes it lists.

This order and these rules match both of today's orders (the viewer has sources
1, 2, 4 and 5, and an exported page has 1, 2, 3 and 5), so no surface's behavior
changes. Images have only 3 and 5: `--theme`, else `projector`.

A color mode resolves from the highest source down:

1. **The reader's explicit choice:** the color mode preference, Light or Dark.
2. **A live host:** `InspectorHost.theme.colorMode`, or the bridge's
   `colorMode`.
3. **The link:** `?color-mode=`.
4. **The file:** `--color-mode` with one mode, written into an `--html` page.
5. **A detected host:** the Copilot app's `data-color-mode`, or the page's own
   `data-color-mode`.
6. **The reader's system:** `prefers-color-scheme`.

Images take only `--color-mode`.

## Breaking changes and release notes

Each line is drafted for its changelog fragment's section.

1. **`--theme light|dark|light,dark` → `--color-mode`** (`behaviour-changes`).
   Deprecated alias for one minor version, with a removal issue.
   > - **`--color-mode` chooses light or dark, and `--theme` now chooses a
   >   theme** (#N). `projections show|compare --theme light,dark` is now
   >   `--color-mode light,dark`, and `projections view screenshot --theme dark`
   >   is now `--color-mode dark`. The old form still works in this release with
   >   a warning, and will be removed (#M). `projections.screenshot` JSON gains
   >   `colorMode`; its `theme` field stays, holding the same color mode.
   >   `--theme` takes a theme for images and `--html` pages alike: a built-in
   >   theme's name (`projector`, `github`, `claude`, `chatgpt`, `t3code`),
   >   inline JSON or a JSON file.
2. **Agent tools' `theme` argument → `colorMode`** (`behaviour-changes`). Breaks
   at once, because agents read a tool's schema each session.
   > - **Screenshot tools take `colorMode`, not `theme`** (#N). The MCP
   >   `screenshot` tool, VS Code's screenshot tool and the Copilot canvas take
   >   `colorMode: "light" | "dark"`; `theme` now names a theme, as `--theme`
   >   does.
3. **The CLI service's thumbnail `?theme=` → `?color-mode=`**
   (`behaviour-changes`). Both are accepted for one minor version, with a
   removal issue.
   > - **`/api/sweep/thumbnail` takes `color-mode`** (#N). `theme=` still works
   >   in this release and will be removed (#M).
4. **Embedding bridge `theme.tokens` deprecated for `theme.colors`**
   (`behaviour-changes`, as every shipped deprecation is, and again when it's
   removed).
   > - **The embedding bridge's `theme` message takes `colors`** (#N), keyed as
   >   a theme seed's mode is (`background`, `text`, `muted`, `border`,
   >   `accent`, `focus`), from artifacts whose `ready` lists `theme-colors`.
   >   `tokens`, keyed by GitHub design token names, still works and will be
   >   removed (#M).
5. **The Inspector's theme commands become color mode commands** (`viewer`).
   This breaks nothing: the saved choice carries over, and searching for "theme"
   still finds them.
   > - **The Inspector says "Color mode"** (#N). "Theme: System, Light, Dark"
   >   are now "Color mode: System, Light, Dark", since they choose light or
   >   dark rather than a theme. Your choice carries over.

#1693's mixed `--theme` never shipped, so changing it breaks nothing. The
additions (`--theme` for images, `--color-mode` and `?color-mode=` for pages,
`?theme=` names, `github` and `projector` as names, agent tools' `theme`) each
get a line under `viewer` or `authoring` when they land.

## Order of work

1. Rename color modes: `--color-mode` with its alias on `show`, `compare` and
   `view screenshot`, `colorMode` in `projections.screenshot`, the tool
   arguments, the thumbnail parameter, the Inspector's commands, Storybook and
   the docs.
2. Add the built-in theme registry, with `projector` and `github` as names.
3. Rework #1693 on top: `--theme` for `--html` with the registry and seeds,
   `ExportFile.theme`, and `?theme=` names.
4. Add `--theme` for images, the snapshot page's `theme=`, and the agent tools'
   `theme`.
5. Add `colors` to the embedding bridge behind the `theme-colors` capability,
   and deprecate `tokens`.
6. Add `--color-mode` for `--html` and `?color-mode=`.

Steps 1, 2 and 3, in that order, are what #1693 needs, since step 3 uses step
2's registry. Steps 4, 5 and 6 can follow in any order.

## Non-goals

- A third color mode. High contrast stays a property of a host theme.
- A saved default theme for a repository or machine. A theme describes the host
  that shows Projections, not the repository
  (`docs/runner/agent-tools.md:366-368`).
- Letting a seed set change colors. A seed can only recolor
  (`docs/contracts/embedding-bridge.md:174-178`).
- A density setting. If one comes, it's its own setting, not part of a theme.
- Theme settings in VS Code or the Copilot app, which follow their host themes.

## Open questions

- **Should the bridge's `theme` message split in two?** It sets a color mode and
  a host theme's colors in one message. That is the one place where one name
  still covers two concepts. Splitting it into `colorMode` and `theme` messages
  would make the protocol exact, at the cost of a version 2. The proposal keeps
  one message, named for the larger concept.
- **Should the Action's comment images default to `github`?** They sit on GitHub
  beside a GitHub-themed artifact page, but they've always been drawn in
  Projector's theme. A `snapshot-theme` input, defaulting to `projector`, would
  let a team choose without changing anyone's images.
- **Should the bridge take font families in `colors`?** A seed's `sans` and
  `mono` are only names, and the page loads nothing for them, so they'd be as
  safe there as in a seed.
- **Should GitHub design token names stay accepted for good?** They let a
  GitHub-styled embedder send its whole palette as it is. If they stay, they'd
  need a field named for what they are, rather than `tokens`.
