# Develop a renderer

A renderer is a static web page that the host runs inside a sandboxed frame. If
you want to see the bare minimum required for one to work, start with
[the minimal template](../../examples/renderers/minimal/README.md). As you build
your renderer, you develop it against **fixtures**—named scenarios made of a
before-and-after extraction pair (or a single extraction) that exercise the
cases your view needs to handle.

Most renderers are built with the
[renderer kit](../../packages/renderers/kit/README.md), where you only write a
single React component. You export `View` from `src/view.tsx` and point
`vite.config.ts` at it with `rendererConfig({view: 'src/view.tsx'})`. The
package's own `renderer.json`, which `projections init --renderer custom`
writes, holds the manifest (`name`, `title`, `handles` and `comparisonModes`)
and `build`; `rendererConfig` reads those fields from it, and takes
`capabilities` itself (see
[Say where a renderer's output comes from](renderer-source.md)). From there, the
build generates the entry point that mounts your view in the kit's shell with
those capabilities, writes the manifest to `dist/renderer.json`, and remounts
the view in place on every edit during `npm run dev`. If you have a setup that a
single view component cannot express, you can supply your own entry
(`entry: 'src/main.tsx'`); see the SDK's
[Build guide](../../packages/renderers/sdk/README.md#build).

**Start by building diff mode.** When a renderer supports diff mode, comparisons
open in it by default because it is where people actually review changes. Diff
mode shows one static picture of the union of both revisions, rendered in your
renderer's own visual language, with every addition, removal, and modification
marked in place. List `'diff'` first in `comparisonModes` and build it using the
kit's [diff mode helpers](renderer-kit.md#diff-mode) (`diffModel`, `changeMark`,
and `ValueChange`), then layer side-by-side and animated modes on top of the
same view.

### Comparison modes

Every mode speaks one vocabulary of change, drawn by the same kit primitives: a
changed card's status border, its status band and its tint (`EntityCard`, a
graph card, `pk-region`), and a changed value's hue (`ValueMark`, `ValueList`,
`Fact`). A green card means added in every mode. The modes differ only in which
changes they mark and how they show a value:

- **Diff** marks every change, and shows a changed value as `old → new`, with
  signs and the old value struck through.
- **Side by side** (and swipe) marks in each pane only its own side's changes:
  Before its removed and modified items, After its added and modified ones;
  unchanged items are neutral in both. A changed value shows only its side's
  value, in the change's hue, with no sign and no strikethrough.
- **Animated** marks each change while its step plays, as the diff draws it, and
  nothing at progress 0 and 1: its endpoints are neutral.

The neutral endpoints apply only to the animated transition. A held pane is a
static comparison of its revision, so it never goes neutral. The kit's
components read the held pane (`RendererProps.pane`, or `useHeldPane`) and draw
it this way, so pass them the same `change`, `sign` and `emphasis`
(`props.emphasis(row)`) in every mode rather than special-casing panes. See
[change emphasis](change-emphasis.md#comparison-modes).

Skip drawing your own summary line. The host's summary bar already counts each
kind and its changes using the domain vocabulary and facts you provide via
`nouns` and `facts` (see the kit's
[summary bar documentation](renderer-kit-components.md#presentation-helpers-and-components)).
Running `projections init --renderer custom` scaffolds a renderer wired up this
way, and `projections check` will warn you if a renderer does not provide a diff
mode.

Declare the nouns for the kinds you draw as plain data in
`rendererConfig({nouns})` (`DeclaredNouns`): a singular and a plural per kind,
with `summary: false` for a kind you name but leave out of the summary bar,
`parent` for a kind whose count belongs directly after another kind's (see
[order of the summary bar](summary-bar-order.md)), or `false` for a kind you
never draw. The build writes them into `renderer.json` and, with `view`, passes
them to the kit unless the view's `options` give nouns of their own; with
`entry`, pass the same object to `mountRenderer`.

## Install @githubnext/projections-sdk

Your renderer only needs one Projections dependency:
[`@githubnext/projections-sdk`](../../packages/sdk/README.md). Keep it on the
same version as `projections --version`, since the CLI and package release
together. The package is not on npm yet while security approval is pending (see
[npm publishing](../maintainers/npm-publishing.md)). Instead, each
[GitHub release](https://github.com/githubnext/projections/releases) attaches it
as `githubnext-projections-sdk-<version>.tgz` alongside the CLI, complete with a
`.sha256` checksum and a build provenance attestation. Reference it by URL in
`package.json`:

```json
"dependencies": {
  "@githubnext/projections-sdk": "https://github.com/githubnext/projections/releases/download/v0.1.0/githubnext-projections-sdk-0.1.0.tgz"
}
```

`projections init --renderer custom` writes this entry automatically for its own
version. When you upgrade, update the version in both places in the URL and run
`npm install`. Both `projections doctor` and `projections check` will flag a
mismatch if your renderer's package version drifts from the CLI.

A few practical details to keep in mind with URL dependencies:

- **Registries** — npm fetches the tarball directly from github.com rather than
  your configured registry, then resolves its transitive dependencies (ELK,
  Lucide, TypeBox, and others) through your registry as usual. An `.npmrc` that
  points `registry` at a proxy like `packagefeedproxy.microsoft.io` continues to
  work, and the lockfile records both the URL and its integrity hash. If a
  machine can only reach the proxy, it will need github.com access for this one
  tarball or the submodule setup below.
- **Policy** — npm blocks URL dependencies when `allow-remote` is set to `none`.
  Both `all` (the default) and `root` permit it, since the dependency lives in
  your renderer's own `package.json`.
- **Updates** — `npm outdated`, `npm update`, and Dependabot do not track new
  releases behind a URL dependency, so rely on the version warning from
  `projections doctor` instead.

You can verify a downloaded tarball against the release's attestation bundle,
the `.sigstore.json` beside each CLI executable, as
[Install the CLI](../setup/install.md#download-and-verify) verifies the
executable: every bundle covers the whole release.

### Or build it from a Git submodule

If your environment cannot download GitHub release assets, you can vendor this
repository as a Git submodule checked out at the release tag, then build and
pack the tarball the same way a release does:

```sh
git submodule add https://github.com/githubnext/projections vendor/projections
git -C vendor/projections checkout v0.1.0
cd vendor/projections
npm ci
for workspace in packages/schemas packages/renderers/sdk packages/renderers/kit packages/renderers/testing packages/sdk; do
  npm run build --workspace "$workspace"
done
node packages/sdk/scripts/release-asset.mjs ../packs   # npm pack, as the release packs it
```

Point your renderer's `package.json` at the resulting tarball using a relative
path—for example,
`"@githubnext/projections-sdk": "file:../../../../vendor/packs/githubnext-projections-sdk-0.1.0.tgz"`.
You can also scaffold new renderers with `PROJECTIONS_RENDERER_PACKAGES` set to
`vendor/packs` so `init` wires up that dependency automatically. When the
directory is outside the repository, `init` copies the tarball into the
renderer's own `vendor/` folder and references that copy instead, so the
renderer installs from any clone, including in CI; commit it. A `file:` path
that is absolute or leads out of the repository installs only on the machine
that wrote it, and `projections doctor` and `projections check` warn about it.
Whenever you bump the submodule to a new release, rebuild and repack the
tarball. Stick to the packed tarball rather than `npm link` or a `file:` link
straight to the `package` directory, because direct links resolve React and
other peer dependencies from the submodule's `node_modules` and leave your
renderer with two copies of React.

### With or without React

The [renderer kit](renderer-kit.md) ships inside `@githubnext/projections-sdk`,
so there is nothing extra to install. Its entry points are split so you can work
with or without React:

- **With React** (the default scaffold): add `react` and `react-dom` (v19) to
  your renderer's dependencies. Import model utilities from
  `@githubnext/projections-sdk/kit` and the shell, components, and hooks from
  `@githubnext/projections-sdk/kit/react`. When you use
  `rendererConfig({view})`, it automatically imports `/kit/react.css` and mounts
  your view. If you write a custom entry instead, import
  `@githubnext/projections-sdk/kit/react.css` and call `mountRenderer` yourself.
- **Without React**: depend only on `@githubnext/projections-sdk` and Vite.
  Because React and react-dom are optional peer dependencies, npm skips them.
  Import the framework-free kit (`@githubnext/projections-sdk/kit` for the
  comparison model, timeline, layout, diff mode, status, and colors) alongside
  its plain stylesheet (`@githubnext/projections-sdk/kit/base.css`). Connect to
  the host with `connectRenderer` from `@githubnext/projections-sdk/renderer`
  (see the [minimal template](../../examples/renderers/minimal/README.md)), put
  `class="pk"` on the root element so the kit's scoped styles apply, and build
  with `rendererConfig({entry: 'src/main.ts', …})`. Nothing on this path imports
  React, keeping it out of your bundle.

### Say where the output comes from in renderer.json

A renderer can keep its manifest's fields in its own `renderer.json`, with the
command that builds it (`build`) or the output that's already there (`output`),
and name only the view or entry in `vite.config.ts`: see
[Say where a renderer's output comes from](renderer-source.md).

## 1. Describe scenarios

Create a `scenarios.json` file next to your renderer's `package.json`:

```json
{
  "format": "projections.scenarios",
  "version": 0,
  "title": "Service map",
  "renderer": "service-map",
  "scenarios": [
    {
      "id": "payments-split",
      "title": "Payments split out of checkout",
      "before": "fixtures/before.json",
      "after": "fixtures/after.json"
    },
    {
      "id": "one-revision",
      "title": "One revision",
      "extraction": "fixtures/after.json"
    }
  ]
}
```

Each extraction can be written inline or referenced as a path to a JSON file
(such as output saved from `projections show --json`). Scenarios can also point
directly at a renderer bundle (`"renderer": {"bundle": "dist"}`), attach a
custom comparator (`"comparator": "priority.comparator.yaml"` or
`{"file": ..., "options": {}}`), and include presentation defaults or a
description.

Focus your scenarios on the awkward cases that tend to break layouts: lots of
steps, renames, removals sitting next to additions, long labels, and
single-revision views. For the full schema, see
[the scenarios format](../contracts/scenarios.md).

## 2. Open the fixtures workbench

Build your renderer with `npm run build` (or run `npm run watch` to rebuild on
every save). From VS Code, run **Projections: Open Renderer Scenarios…** on the
renderer's folder—it is also available in the Explorer context menu and from the
Definition view's Renderer → Scenarios row. If you prefer working in a browser,
launch the same workbench from the terminal:

```sh
npx projections-renderer-workbench --fixtures scenarios.json --renderer .   # npm run workbench in a scaffolded renderer
```

The command prints a local URL. While `npm run dev` is running, the browser
workbench loads your renderer from its dev server with hot updates (VS Code
always loads the built bundle). Pick a scenario from the sidebar to see it
inside the real host view, complete with playback, step holds, selection, every
comparison mode, and the host's table and text views. The title bar lets you
toggle light and dark themes and switch between desktop, tablet, and phone
widths. Whenever the bundle, scenarios file, or a fixture changes, the workbench
reloads automatically, so a rebuild is all you need to see your edit. Any bundle
you pass via `--renderer` overrides a built-in renderer of the same name, which
makes it easy to work on a fork.

To test your renderer against your projection's real extractions, open the
projection's tab in VS Code. In a trusted workspace, you do not even need to run
a watcher yourself: saving a renderer source file while the tab is open starts
`npm run watch` in the background as a task (with build errors routed to
Problems). The Definition view's **Renderer** row shows whether it is building,
built, or failed, and the tab reloads as soon as the new bundle is ready. The
watcher stops automatically once you close the projection's tabs. The CLI viewer
(`projections view --trust`) works the same way, displaying **Building
renderer…** in its status line while a rebuild is in progress.

## 3. Run the checks

Press **Run checks** (⌘E / Ctrl+E) to run the same suite of invariants that
every built-in renderer must pass. Each check reports as passed, failed (with
what broke and where), or skipped:

- **Says what it draws with every paint** — Before acknowledging a document's
  first paint, the renderer sends `drawn`: what it lays out after its folds and
  the Changes scope, and how much of that is a change. Every renderer must; kit
  renderers do it for the kit's components, and report anything they lay out
  otherwise with `useDrawnItem` or `useDrawnPart`. A renderer on the SDK alone
  calls `client.drawn({items, changes})` (see the
  [minimal template](../../examples/renderers/minimal/README.md)).
- **Switching scope moves the picture** — When the host switches between the
  Changes scope and All, what both draw moves to its new place rather than
  jumping. Lists folded with the kit glide on their own; a picture the renderer
  lays out itself moves with `useScopeMorph` (see
  [scope switches](renderer-kit-scope-switches.md)).
- **Every change shown in diff mode**, **unchanged items neutral in diff mode**,
  and **nothing clipped in diff mode** — Every changed entity must look
  distinctly different from an unchanged comparison, unchanged items must look
  identical to an unchanged comparison of After, and nothing may be clipped at
  either full or phone width. Affordances, selection, status text, and layout
  stability are verified in diff mode as well.
- **Neutral endpoints** — In animated mode, at progress 0 and 1, nothing should
  be emphasized. Every entity should look the same as it would in an unchanged
  comparison of that revision. A renderer without animated mode skips it: its
  panes are static comparisons. Text that describes the view around an item
  rather than the item, such as a count of what else the view shows, differs
  between views of one revision: mark it `data-projections-context` (the SDK's
  `contextAttribute`, or the kit's `KindLineText.context` for a card's kind-line
  note) and the checks that compare an item across views leave it out. An item
  whose surface alternates with its place in a list (a striped table's row) is
  marked `data-projections-stripe` (the SDK's `stripeAttribute`; `DataTable`
  marks its rows): those checks read that surface as the stripe, wherever the
  item or its parts paint it, and compare the rest of its paint.
- **Each pane marks its own side's changes** — In side by side (and swipe),
  Before marks only its removals and changes and After only its additions and
  changes, and a changed card's border, band and tint share its change's hue, as
  in the diff: never a tinted band on a neutral border.
- **No motion inside step holds** — Around every hold you report via
  `client.steps(ends)`, nothing should move or fade while progress remains in
  that hold.
- **Per-step highlighting scope** — After any given step, only entities changed
  in that step or an earlier one may be emphasized.
- **Affordances inside their unit** — Hover and selection rings must stay within
  their card or row. Nested parts should be tinted rather than outlined.
- **Change hues never stack** — Green, red, amber and violet are never drawn
  directly on one another: what one change hue paints sits on a neutral surface
  or a tint of its own hue. A modified item that displays changes inside it
  keeps its amber edge and status band and a neutral body; other containers that
  display changes stay neutral.
- **Every modification shows what changed** — In diff mode, an item that is
  modified shows its old and new value (the kit's `ValueChange`), or the members
  its list gained and lost, rather than only being marked modified. This holds
  for each field a person reads that changed, not only those the renderer
  usually lists: list any other changed `data` field by name (`fieldChanges`)
  rather than draw a `Modified` item with nothing changed on it. The kit's value
  components mark what they draw (`data-projections-changed-value`), as `<del>`
  and `<ins>` do; a part drawn apart from the item it is about names it with the
  SDK's `changedValueOf(ids)`.
- **Dashes mean removed** — A dashed line or border marks something removed, and
  nothing else. For any other meaning (a grouping boundary, a view, a fold, an
  optional link) draw it dotted: dashes no longer than 2 px, or CSS `dotted`.
  Focus rings are exempt.
- **Change hues only through the kit** — A renderer built on the kit never names
  a change hue (`--green`, `--red-soft`, `--projections-color-added`, …). It
  marks the item with its change (`changeMark`: `data-change`, or `pk-region`),
  or a part of one (a value's old and new text, an inserted word) with
  `data-change-hue`, and reads `--pk-change-ink`, `--pk-change-strong`,
  `--pk-change-highlight`, `--pk-region-fill` or `--pk-region-edge`, which
  follow the kit's nesting rule. `npm run check:change-hues` holds this
  repository's renderers to it; a hue that is categorical rather than a change
  is a reasoned entry in `.change-hues.yaml`.
- **Rounded edges drawn over their contents** — A rounded, bordered box whose
  fills reach its corners draws its border again over them (the kit's
  `pk-frame`, or a `Group`), so its corners are never thinner than its sides.
  That border is drawn in the frame's `::after`, so a kit frame's `::after` is
  reserved: a rule may recolor it (its border color and opacity), but anything
  drawn there instead loses to the kit's or moves the edge, and the check fails
  it. Draw a badge or label in an element of its own.
- **Labels centred on their capitals** — A chip, bar or button's text has as
  much room above its capitals as below its baseline. Centring a line box leaves
  it a little high or low, by how the font's ascent, descent and cap height
  compare, and differently in each engine. Put the text in an element of its own
  with the kit's `pk-label` class: a block or flex item, in the text's own font.
  It trims the text's box to its capitals and baseline and pads it back to its
  line height, so whatever centres it centres the capitals. Extra room goes in
  `--pk-label-inset`.
- **Centred on whole pixels** — An icon, pill or mark centred in a bar, chip or
  button has whole, equal gaps either side, never a half pixel (a 28px control
  in a 32px row, not a 31px one). A `pk-label`'s line box is rounded up to a
  whole pixel and icons are even squares, so a bar sized by them centres them on
  whole pixels; size any other bar so its room around a centred box is whole and
  even.
- **Lines break between words** — A line of text breaks only after a space or
  one of `, . _ / - :`, or before a capital that starts a word inside a
  camelCase name (`order|Service`) or a bracket that opens an argument list,
  index or generic (`categorize|(transactions)`), never inside a word or
  bracket; a word longer than its line is cut with an ellipsis, and the tooltip
  or details have it whole. SVG text you wrap yourself: lay it out with the
  kit's `wrapText` and mark each line of one value with the same `wrapped(key)`
  (`data-projections-wrap`), as the kit's cards do. HTML identifiers: put them
  in the kit's `Identifier` or `BreakableText`, which adds a break opportunity
  where a line may break. The kit's `ValueList` items are checked too, their
  separators with them: a comma alone on a line breaks before it. So are its
  chips' labels, each on its own: a list of chips may wrap between two pills.
- **Kind labels cut at their end, after their note** — A card's kind label
  (`data-projections-kind`) outranks its note (`data-projections-kind-note`):
  the note gives way first, and a kind still too long is cut at its end, never
  at its start (`…dency`). The kit's graph cards draw them so.
- **Legend shown once** — Render at most one legend, and omit it altogether when
  the host already draws one.
- **No horizontal overflow at phone width** — The page must never scroll
  horizontally at 390 px.
- **Colors from the theme**, **text on the type scale**, and **spacing, radii
  and borders on the scale** — Every painted color must come from a theme color
  token in both light and dark modes. Text must use a font-size token (never
  smaller than 11 px) along with the theme's font families and weights. Padding,
  margins, and gaps between hard edges (borders, fills, shadows, icons and
  images) must sit on the spacing scale (or be a 1–2 px hairline), and radii and
  border widths must use tokens. Text has no hard edge, so spacing with text on
  one side, such as an icon beside its words, may be any length, `em` included.
  The kit's components satisfy these rules automatically, and any failure points
  to the offending element, its computed value, and the nearest token. If a
  subtree genuinely needs custom styling—such as a data-driven heat map—mark it
  with `data-projections-off-system="<reason>"`. The checks of the design
  system's look (colors, type, spacing, change hues, label centering and drawn
  surfaces) skip it and list your reason; the behavior checks (selection, hover,
  accessibility and the rest) still apply inside it.
  [Subtrees off the design system](../../packages/renderers/testing/off-system.md)
  lists which check is which.
- **Selection round trip** — Clicking an entity must report it to the host,
  clicking it again or clicking the background must clear the selection, and
  selections pushed from the host must display and clear cleanly. Renderers
  built with the kit get both clear behaviors out of the box.
- **No selection or hover in a read-only view** — When the host disables
  selection (`selectable: false`), hovering or tapping an item must not change
  how it looks (no ring, tint, or underline), and selection controls must stay
  out of the keyboard tab order. Scope hover styles under
  `:where(:root:not([data-selectable='false']))`, spread the kit's
  `useSelectControl` attributes onto each selection control, and mark other
  controls like toggles with `data-projections-action` so the check skips them.
- **No controls in a still image** — A still image (the CLI's `--png`, a pull
  request's comment images) can't be pressed, so it draws no control that only
  acts: no expand, fold or sort glyph, no Show or Hide, no standalone `…`
  button, nothing with a click handler or pointer cursor of its own. Draw each
  with the kit's `Control`, or wrap one of your own in the SDK's `Interactive`,
  as [Still images](still-images.md) shows.
- **Edges, bands and labels drawn by checked primitives** — The checks find
  routes, cards, status bands, chips and labels by the markers the kit's
  primitives carry (`data-projections-surface`, `data-projections-route`,
  `pk-label`), so a renderer built on them is checked without doing anything. A
  stroked line, a band of text across a card or text on a chip that a renderer
  draws outside them fails. Draw them with the kit, or spread its `routeMark`
  (with `crossedCards`) onto links you route yourself. Where a renderer has
  reviewed reason to draw its own, declare it once in `mountRenderer`'s
  `uncheckedSurfaces`, a CSS selector mapped to the reason, and the check lists
  it as exempt.

These checks work on any renderer that marks entities with `data-entity-id` and
units with `data-projections-unit`, which the SDK's interaction helpers add for
you.

Neutral endpoints, change status as text and no layout shift all read how an
item shows its change; [Change emphasis and the checks](change-emphasis.md) is
the recipe that passes all three.

`projections check` runs the same checks on the projection's working tree, its
comparison with `HEAD` and every scenario in the renderer package's
`scenarios.json`. While you work on the renderer, narrow it to what you're
fixing: `--scenario <id>` checks one scenario (repeat it for more), and naming
only `scenarios.json` scenarios skips extracting and comparing, so a run takes
seconds; `--only <check>` runs one check by its ID (`opens-fitted`,
`neutral-endpoints`, …). When a scenario fails, the report ends its step with
the command that reruns just its failed checks:

```text
  fail Renderer checks, scenarios.json core-edit: 27 passed, 1 failed, 4 skipped
         - Neutral endpoints: At Before, "core" is emphasized: …
         Rerun just this: projections check -p turn-cost --scenario core-edit --only neutral-endpoints --trust
```

The full run stays the default, and it's what CI should run.

## 4. Test it in CI

You can run the exact same checks in Playwright inside the real host frame using
`@githubnext/projections-sdk/testing`. Renderers created with
`projections init --renderer custom` come preconfigured with this in
`browser/renderer.spec.ts` and run it via `npm test`:

```ts
import {
  expectScenarioToPass,
  openStage,
  scenarioKeys,
  test,
} from "@githubnext/projections-sdk/testing";

test.use({ projections: { fixtures: "scenarios.json", renderers: "." } });

for (const key of scenarioKeys("scenarios.json")) {
  test(`${key}: built-in renderer checks`, async ({ page, inspector }) => {
    await expectScenarioToPass(page, inspector, key);
  });
}
```

For custom assertions, `openStage` loads a scenario (or extractions you build in
your test) and exposes `seek`, `scrub`, `select`, and `hover`, each waiting for
the renderer to acknowledge the painted frame before resolving. See the
[minimal template](../../examples/renderers/minimal) for a full setup including
a GitHub Actions workflow. The test harness starts
`projections serve --stdio --fixtures` on its own, so make sure `projections` is
on your `PATH` or set `PROJECTIONS_CLI`.

## Sharing code across renderers

When a repository has several custom renderers that draw the same chips, facts
or model helpers, keep them in one npm workspace with a shared package beside
them. `projections init --renderer custom` scaffolds one standalone renderer
package; this layout is one you set up by hand from there:

```text
.github/projections/renderers/
  package.json            the workspace: its members and the shared dependencies
  package-lock.json
  shared/
    package.json          {"name": "@my-renderers/shared", "exports": {".": "./src/index.ts"}}
    src/index.ts
  turn-cost/
    package.json          depends on "@my-renderers/shared": "*"
    renderer.json         its manifest, and build: {command, output}
    vite.config.ts
    src/view.tsx          imports from '@my-renderers/shared'
    dist/                 what its build writes, not committed
  blast-radius/
    …
```

The workspace's `package.json` lists the members and holds the dependencies they
all use, `@githubnext/projections-sdk`, React and Vite among them, which npm
installs once at the workspace's root:

```json
{
  "private": true,
  "workspaces": ["shared", "turn-cost", "blast-radius"],
  "scripts": {"build": "npm run build --workspaces --if-present"},
  "dependencies": {
    "@githubnext/projections-sdk": "https://github.com/githubnext/projections/releases/download/v0.2.0/githubnext-projections-sdk-0.2.0.tgz",
    "react": "^19.1.0",
    "react-dom": "^19.1.0"
  },
  "devDependencies": {"typescript": "^5.9.3", "vite": "^7.1.0"}
}
```

The shared package exports its TypeScript sources directly (no build of its
own): each renderer's Vite build bundles what it imports. Each definition lists
in its renderer's `sources`, beside the renderer's own files, everything else
its bundle is built from: the shared package's sources and manifest, and the
workspace's manifest and lockfile, whose hoisted versions every renderer builds
with. A change to any of them then counts as a change to every renderer that
uses it: the viewer and VS Code rebuild those renderers when you save it, and a
comparison says when the other revision changed it.

```json
"renderer": {
  "source": ".github/projections/renderers/turn-cost",
  "sources": [
    ".github/projections/renderers/turn-cost/src",
    ".github/projections/renderers/turn-cost/package.json",
    ".github/projections/renderers/turn-cost/renderer.json",
    ".github/projections/renderers/turn-cost/vite.config.ts",
    ".github/projections/renderers/shared/src",
    ".github/projections/renderers/shared/package.json",
    ".github/projections/renderers/package.json",
    ".github/projections/renderers/package-lock.json"
  ]
}
```

Run `npm install` (or `npm ci`) once at the workspace's root, locally and in CI,
then build each renderer from its own folder or all of them from the root. The
viewer's live rebuild finds the hoisted dependencies there too.

## Develop a custom comparator the same way

The workbench executes a scenario's comparator right in the browser, just as
viewers do, which makes it a convenient place to iterate on comparator rules
against fixture pairs. Point a scenario at your file with
`"comparator": {"file": "priority.comparator.yaml", "options": {...}}`, open the
workbench, and inspect the resulting steps in the **Text** view or the
**Changes** panel. Saving the file reloads the comparison automatically. If the
comparator file has syntax or schema issues, the workbench lists every problem
with its line and column; if the resulting comparison is invalid, it shows the
Engine's diagnostics.

In VS Code, clicking **Configure…** on the Definition view's Comparator row
lists every comparator file (`comparator.yaml` or `*.comparator.yaml`) in your
repository. Open tabs pick up your edits right away (click **Refresh** to see
the updated comparison), and you can return to the committed version at any time
with **Show committed** or by discarding your edits.

---
