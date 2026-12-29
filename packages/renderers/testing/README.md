---
description: Tests renderer bundles against scenarios in the real host
---

# Renderer testing

`@githubnext/projections-sdk/testing` tests a renderer bundle against its
scenario fixtures in the real Projections host frame. It starts the fixtures
workbench (`projections serve --stdio --fixtures`, which has no listener, behind
a loopback page in the test process that mounts the CLI's own Inspector assets),
opens its stage page in Playwright, and runs the built-in renderer checks there:
the same checks as the Inspector's **Checks** panel, implemented once in this
package. This directory is the internal workspace it is bundled from,
`@githubnext/projections-renderer-testing`; renderers scaffolded by
`projections init --renderer custom` run it with `npm test`.

```sh
npm install --save-dev @githubnext/projections-sdk @playwright/test
```

The tests run the native `projections` CLI: put it on `PATH` (a dev dependency
on the CLI package does that under `npx`) or set `PROJECTIONS_CLI`. Only the
tests need Node and Playwright.

## Check every scenario

```ts
// browser/renderer.spec.ts
import {expectScenarioToPass, scenarioKeys, test} from '@githubnext/projections-sdk/testing'

// One Inspector per Playwright worker, serving the bundle and scenarios.
test.use({projections: {fixtures: 'scenarios.json', renderers: '.'}})

for (const key of scenarioKeys('scenarios.json')) {
  test(`${key}: built-in renderer checks`, async ({page, inspector}) => {
    await expectScenarioToPass(page, inspector, key)
  })
}
```

`renderers` is a bundle directory (`index.html` and `renderer.json`) or a
package whose `package.json` names one in `"projections": {"renderer": "dist"}`.
Build the bundle before the tests. Every check, and what it holds a renderer to,
is listed in [the built-in checks](checks.md).

### Craft notes

Three checks (`adviceChecks`) advise rather than fail. Their findings have
status `advice`: craft notes to review before showing a renderer to anyone.
`projections check` reports them as warnings, and the workbench shows them
separately from failures. They follow the visual craft rules in the authoring
guide, though a renderer may have good reason to break them.

- `chip-density`: Use chips sparingly. Reported when a unit has more than six
  boxed values (excluding change marks, and a route's method pill, the kit's
  `HttpMethod`, which is part of the route), or at least four and one for every
  15 characters of its text. A selectable chip counts as half.
- `mixed-treatments`: One emphasis per line. Reported when a line adds a
  decorative color (a hue other than a change or category color, such as the
  accent) to code or bold, or uses all three. Muted text counts as plain, and
  change marks and status words are excluded.
- `code-font`: Monospace for code, the UI font for words. A run (text laid out
  in one element in one font) is reported when it is in the UI font and holds a
  token that is code:
  - a path: `/api/embeds/{embed}`, `./src`, `.github`, `src/app/main.ts`,
    `a/b/c`, `@scope/name`;
  - a handler or package reference: `EmbedController@getPayload`,
    `actions/checkout@v5`;
  - a flag: `--force`;
  - an identifier: `snake_case`, `SCREAMING_CASE`, a dotted name starting with a
    lowercase word (`user.currentLicenseId`), a call (`getPayload()`),
    `Foo::bar`, `App\Http\Kernel` or `Order#total`;
  - an expression: `throttle:60,1,embeds`, `node:22`, `env=production`;
  - a version standing alone (`1.2.3`, `v4`), or a range (`^18.2.0`) anywhere.

  Code is what a person would type or search for as written; a name people say
  is words, even with a dot or a number in it. So words joined by one slash
  (`and/or`), hyphenated words (`fail-fast`), camelCase, acronyms, names such as
  `Node.js`, a product named for its domain (`fonio.ai`, `cal.com`) and a
  version mentioned among words ("introduced in v5.0") are not code. A run in
  the monospace font is reported when it reads as prose: a sentence of four or
  more plain words (letters only, capitalized at most at the start, and no
  brackets or `=`) with a word such as `the`, `of` or `for` among them, starting
  with a capital or ending in a full stop, or six or more plain words. So a type
  (`timestamp with time zone`), a command (`bundle exec rails server`), an
  expression (`name in (api, web)`) or a list of names between commas
  (`region, group, status`, `email: String!, password: String!`) is not prose. A
  document's own text, quoted as written (`pre`, or text that keeps its spaces,
  as a text diff's lines do), is left out, as is text whose font its renderer
  declared (a kit component's `font`, a `DataTable` column's included, marked
  `data-projections-font`). Set code in monospace (`Code`, `Identifier`,
  `Text variant="code"`, or a component's `font="code"`), and labels, prose,
  counts and descriptions in the UI font. The rule is the SDK's `codeIn` and
  `readsAsProse`. A definition naming a built-in renderer skips `code-font`
  (`ownCraftChecks`); the built-in's harness runs it instead.

The styling checks (`palette`, `type-scale`, `spacing`) measure the diff and,
with a progress mode, progress 0.5, at full and phone width (`palette` in light
and dark). The SDK's style lint (`@githubnext/projections-sdk/vite`) reports the
same problems in the renderer's own CSS at build time.

Checks follow the comparison modes the renderer declares
(`capabilities.comparisonModes`): `neutral-endpoints`, `quiet-endpoints`,
`step-holds` and `highlight-scope` run only with `animated` (a held pane is a
static comparison, with no endpoints), `pane-marks` with `side-by-side` or
`swipe`, and the `diff-*` checks only with `diff`. `affordances`, `rings`,
`legend`, `summary` and `selection` present a comparison in the renderer's
default (first) mode; `phone-overflow` and `stage-overflow` check every declared
mode.

Entities are elements with `data-entity-id`; emphasis is measured by comparing
painted styles, so the checks need no knowledge of your class names. A check
that doesn't apply (no steps, a single extraction) is skipped with a reason.

### Subtrees off the design system

A subtree marked `data-projections-off-system="<reason>"` is passed by the
checks of the design system's look and held to the behavior checks: see
[subtrees off the design system](off-system.md), which lists both groups.

## Pixel tests

`ringGeometry` and `ringPixelReport` (rings in pixels), `opticalInsets` (a
label's optical alignment) and `cornerReport` (rounded corners) judge what a
renderer paints from pictures of it: see [pixel tests](pixels.md).

## Your own assertions

```ts
import {expect, openStage, samples, test} from '@githubnext/projections-sdk/testing'

test('cards never overlap while scrubbing', async ({page, inspector}) => {
  const stage = await openStage(page, inspector, {scenario: 'service-map/payments-split', progress: 0})
  await stage.scrub(samples(40, {roundTrip: true}), async progress => {
    const boxes = await stage.frame.locator('[data-entity-id]').evaluateAll(/* … */)
  })
})
```

- `startInspector({fixtures, renderers?, cli?, port?, cwd?, env?})` starts the
  workbench and resolves with `{url, page(query), close()}`; the `test` fixture
  `inspector` does this per worker from the `projections` option.
  `connectInspector(url)` wraps one started elsewhere. The page answers only its
  own loopback address (`127.0.0.1` or `localhost` and its port) and relays the
  runner's request paths (`/api/`, `/renderers/`, `/custom-renderers/`,
  `/inspector/`) to the backend, keeping the renderer content security policy
  the backend sets.
- `openStage(page, inspector, request)` presents `{scenario}` (a key
  `<source>/<id>`, or a unique ID, with its comparator and presentation) or
  `{renderer, extraction}` /
  `{renderer, before, after, comparison?, comparatorOptions?}` (compared in the
  page with the default comparator). Optional: `comparisonMode` (`'diff'`
  presents one static comparison and sends no progress), `progress`,
  `direction`, `highlighting` (`'auto'`, `'off'` or a number), `selection`,
  `options`, `colorMode`, `reducedMotion`, `locale`, `pane` (`'before'` or
  `'after'`: one held pane of side by side or swipe, as a host presents it at
  progress 0 or 1), `width`, and `height` (a fixed frame height the frame fills,
  as a tab or pane gives one; by default the frame follows the height the
  renderer asks for). It resolves once the renderer has painted. In WebKit,
  which keeps every removed frame until its page navigates, it reloads the stage
  page after it has started 8 frames, so a spec that loads many scenarios in one
  page stays bounded in memory; page state from before is gone. `checkScenario`
  likewise runs WebKit's checks three at a time, each batch in a fresh stage
  page. Both retry once in a fresh page on `net::ERR_NO_BUFFER_SPACE` (Windows).
- The handle: `frame` (the renderer document), `iframe`, `subject`,
  `seek(progress, options?)` (resolves after the renderer acknowledges that
  exact progress), `scrub(progresses, check)`, `select(id)`, `hover(id)`,
  `setOptions`, `action(id)`, `setEnvironment`, `setWidth(px | null)`,
  `measure(call)` (a probe measurement in the renderer document) and `state()`
  (`{bundle, capabilities, progress, rendered, steps, selection, selections, controls, errors, rejected, …}`).
- `checkScenario(page, inspector, key, {checks?, shareLayouts?})` returns the
  results. The frames a check run loads share their graph layouts through the
  check probe, so each picture is laid out once and the frames are the same as
  when each lays out its own; `shareLayouts: false` lays out in every frame. The
  checks also share presentations: a presentation (the same documents, loaded
  the same way) that checks only read is loaded and sampled once, and loaded
  again only when a check seeks, selects, hovers or clicks in it.
  `expectScenarioToPass` asserts that none failed; `checkFailures(results)`
  formats failures. `scenarioKeys(path)` lists a file's keys, and
  `samples(n, {roundTrip})` makes evenly spaced progress values.

`./webkit-wasm` works around a WebKit bug on Apple silicon: Playwright's WebKit
sometimes runs a WebAssembly function's new optimized tier while JavaScriptCore
is still publishing it, so the web process dies of `SIGILL`, a module traps
where its code can't, or a test gets wrong results. WebKit changed that
publication upstream after the latest build Playwright has released, and a test
can't turn tier-up off. `webkitWasmRetries` (1 there, else 0) is a WebKit
project's `retries`. Its default export, a reporter, accepts a test that failed
and then passed on that retry, listing it with its first error on the console
and in the GitHub Actions job summary. It fails the run for a test that timed
out before passing, and for a retry anywhere else; `retryVerdict` is its rule.
Remove both once Playwright's WebKit includes the fix.

Inside this repository, the internal workspace's browser-safe entry
(`@githubnext/projections-renderer-testing`, which the Inspector uses) exports
the checks (`runChecks` over a `CheckDriver`), their titles and the in-document
measurements, such as `affordanceFailures`, which you can also pass to
`frame.locator('body').evaluate`.

## The workbench in a browser

```sh
npx projections-renderer-workbench --fixtures scenarios.json --renderer .   # prints its URL; npm run workbench in a scaffolded renderer
```

opens the same fixtures workbench as **Projections: Open Renderer Scenarios…**
in VS Code, in any browser: the Explorer lists the scenarios, the main view
presents them in every comparison mode with viewport presets, the **Checks**
panel runs these checks, and a changed scenario, fixture, comparator file or
bundle reloads. While the package runs `npm run dev`, the renderer loads from
its development server with hot updates (a VS Code webview can't frame loopback,
so it uses the built bundle). `--port N` picks the port; `--cli` the executable.

## How it works

In fixtures mode the Inspector injects a small probe (`./probe`, built from
`src/probe.ts`) into every renderer document it serves. The checks drive a stage
(a `RendererFrame`, as hosts use) through the renderer protocol and measure the
document through the probe over a `MessagePort`. The probe is never injected
outside fixtures mode.

This package depends only on the SDK's protocol types and the schemas, so
renderer packages can use it without a workspace cycle.
