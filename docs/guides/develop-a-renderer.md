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
what broke and where), or skipped. [Renderer checks](renderer-checks.md) lists
every check and what it asks of a renderer.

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
them: see [Share code across renderers](share-code-across-renderers.md).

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
