import {expect, test} from '@playwright/test'
import type {ComparisonMode} from '@githubnext/projections-renderer-sdk/protocol'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'
import {scenarios} from './scenarios.js'

/**
 * Every scenario opens with all of it in view across the stages it fits today, and keeps doing so. The stages are the
 * gallery's, beside its list of examples and its notes, at a 1280px window (588 by 640) and a 1440px window (748 by
 * 800), and a desktop frame (1280 by 720). In the diff and at either end (Before and After), nothing scrolls sideways:
 * neither the document nor any scrolling region in it.
 *
 * `opens-fitted` lets a view open at the readable text floor and pan, which a large graph has to, and checks that floor;
 * this pins what fits. A change that makes a compact example open wider than its stage (a third column of cards sized
 * for a long name, say) fails here rather than in a gallery.
 */

/** The stages, CSS px, by width. */
const stages = {588: {width: 588, height: 640}, 748: {width: 748, height: 800}, 1280: {width: 1280, height: 720}} as const
type StageWidth = keyof typeof stages
const narrowestStage: StageWidth = 588

/**
 * The narrowest stage each scenario opens across, where that isn't the narrowest: a ratchet, as ESLint's suppressions
 * are. Lower an entry when its scenario comes to fit a narrower stage, and never raise one to let a change pass: a
 * scenario that no longer fits its stage is a regression to fix. `pans` is a drawing wider than every stage at the text
 * floor, which opens at the floor and pans.
 */
const opensAcrossFrom: Record<string, StageWidth | 'pans'> = {
  'agentic-workflows/docs-bot-matrix': 1280,
  'code-statistics/gateway-table': 1280,
  'code-statistics/long-cell': 1280,
  'dependency-injection/captive-fixed': 1280,
  'dependency-injection/captive-introduced': 1280,
  'dependency-injection/cycle': 'pans',
  'dependency-injection/grouped-modules': 'pans',
  'dependency-injection/keyed-generic': 1280,
  'dependency-injection/large-shop': 'pans',
  'dependency-injection/long-names': 1280,
  'dependency-injection/nestjs-orders': 1280,
  'dependency-injection/orders': 1280,
  'dependency-injection/orders-priority': 1280,
  'dependency-injection/orders-single': 1280,
  'dependency-injection/scoring': 748,
  'dependency-injection/scoring-priority': 748,
  'dependency-injection/several-registrations': 1280,
  'dependency-injection/spring-orders': 'pans',
  'dependency-injection/wide': 'pans',
  'github-actions/build': 748,
  'github-actions/fanout': 'pans',
  'github-actions/many': 'pans',
  'github-actions/matrix': 1280,
  'github-actions/pipeline': 1280,
  'github-actions/release': 748,
  'github-actions/wide': 748,
  'graph/access-map-architecture-now': 'pans',
  'graph/access-map-now': 'pans',
  'graph/aspire-ordering': 1280,
  'graph/bicep-private-endpoint': 1280,
  'graph/boundary-transports': 'pans',
  'graph/bundler-rails-update': 1280,
  'graph/class-summaries': 748,
  'graph/composer-monorepo-update': 1280,
  'graph/container-images': 1280,
  'graph/endpoint-access': 1280,
  'graph/file-reflow-horizontal': 1280,
  'graph/go-module-update': 748,
  'graph/go-request-flows': 'pans',
  'graph/go-request-flows-band': 'pans',
  'graph/identical-timeouts': 748,
  'graph/identical-timeouts-by-task': 748,
  'graph/mass-removal': 748,
  'graph/long-module-names': 1280,
  'graph/mcp-tools': 'pans',
  'graph/mix-phoenix-update': 1280,
  'graph/mix-requirement-update': 1280,
  'graph/module-architecture-now': 'pans',
  'graph/module-graph-hub-heavy-now': 'pans',
  'graph/module-graph-layered': 'pans',
  'graph/module-graph-layered-now': 'pans',
  'graph/module-graph-wide': 'pans',
  'graph/module-graph-wide-now': 'pans',
  'graph/npm-bundler-migration': 1280,
  'graph/npm-express-5': 1280,
  'graph/npm-mass-removal': 748,
  'graph/npm-react-update': 1280,
  'graph/npm-source-change': 748,
  'graph/npm-workspace': 748,
  'graph/npm-workspace-member-version': 1280,
  'graph/nuget-library': 748,
  'graph/nuget-project-references': 1280,
  'graph/openrewrite-junit5-migration': 'pans',
  'graph/parallel-jobs': 1280,
  'graph/python-uv-workspace': 1280,
  'graph/release-channels': 1280,
  'graph/scheduled-task-labels': 1280,
  'graph/service-containers': 'pans',
  'graph/service-platform': 748,
  'graph/service-platform-priority': 748,
  'graph/terraform-database-replacement': 1280,
  'graph/terraform-modules-nat-per-az': 'pans',
  'graph/terraform-plan-snapshot': 1280,
  'graph/test-timings': 1280,
}

/** How long a renderer may take to settle to its stage's size before it is measured, ms. */
const settleMs = 3000

/**
 * What a stage shows of a scenario: its extraction, or its diff and either end of its comparison, in the modes it
 * declares (the SDK's default when it declares none). The ends are the animation's, else the held panes of side by side
 * or swipe, highlighted as a host holds them.
 */
function presentations(subject: 'extraction' | 'comparison', declared: readonly ComparisonMode[]) {
  if (subject !== 'comparison') return [{name: 'the extraction', load: {progress: 1}}]
  const modes = declared.length ? declared : (['animated', 'side-by-side', 'swipe'] as const)
  const diff = modes.includes('diff') ? [{name: 'the diff', load: {comparisonMode: 'diff', progress: 1} as const}] : []
  if (modes.includes('animated')) {
    return [
      ...diff,
      {name: 'Before', load: {comparisonMode: 'animated', progress: 0} as const},
      {name: 'After', load: {comparisonMode: 'animated', progress: 1} as const},
    ]
  }
  const paned = modes.find(mode => mode === 'side-by-side' || mode === 'swipe')
  if (!paned) return diff
  return [
    ...diff,
    {name: 'Before', load: {comparisonMode: paned, pane: 'before', progress: 0, highlighting: 1} as const},
    {name: 'After', load: {comparisonMode: paned, pane: 'after', progress: 1, highlighting: 1} as const},
  ]
}

for (const {key} of scenarios) {
  const from = opensAcrossFrom[key] ?? narrowestStage
  test(`${key}: opens across its stage, with nothing to scroll sideways`, async ({page}, info) => {
    test.skip(info.project.name !== 'chromium-desktop', 'The stages are a fixed size; one engine measures them.')
    test.skip(from === 'pans', 'Wider than every stage at the text floor: it opens at the floor and pans.')
    if (from === 'pans') return
    const stage = stages[from]
    const first = await openStage(page, harnessInspector(), {scenario: key, ...stage, progress: 1})
    const modes = (await first.state()).capabilities?.comparisonModes ?? []
    for (const {name, load} of presentations(first.subject.mode, modes)) {
      const opened = await openStage(page, harnessInspector(), {scenario: key, ...stage, ...load})
      const sideways = () =>
        opened.frame.locator('body').evaluate(() =>
          [...new Set([document.scrollingElement, ...document.querySelectorAll('*')])]
            .filter((element): element is Element => {
              if (!element || element.scrollWidth <= element.clientWidth + 1) return false
              if (element === document.scrollingElement) return true
              return ['auto', 'scroll'].includes(getComputedStyle(element).overflowX)
            })
            .map(
              element =>
                `${element.tagName.toLowerCase()}.${[...element.classList].join('.')} ${element.scrollWidth}>${element.clientWidth}`,
            ),
        )
      // A renderer may draw before its stage settles to the frame's size, so this waits for the fit.
      await expect.poll(sideways, {message: `${key}, ${name}, scrolls sideways in a ${from}px stage`, timeout: settleMs}).toEqual([])
    }
  })
}
