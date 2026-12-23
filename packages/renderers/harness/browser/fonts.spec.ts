import {expect, test} from '@playwright/test'
import {checkScenario, openStage} from '@githubnext/projections-renderer-testing/playwright'
import type {CraftReport} from '@githubnext/projections-renderer-testing'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'
import {scenarios} from './scenarios.js'

/**
 * The probe behind `code-font`: text in the UI font that holds code (a route, a handler, an expression), and words set
 * in monospace (even split into spans), are found; code in monospace, words in sans, text quoted as written (`pre`,
 * `pre-wrap`, though not `pre-line`), text in a font its renderer declared (`data-projections-font`, a kit
 * component's `font`) and text only assistive technology hears are not. Text cut short is judged by its whole text
 * (`data-projections-whole-text`): words that end in code aren't words, and words cut to a few are still words. A run
 * of an item's label (`data-projections-label-run`) is judged on its own, its finding naming the format its label
 * declares. A name people say (`fonio.ai`, a version among words) and a list of names in monospace are not reported.
 */
test('the craft probe finds code set in sans and words set in monospace, and only those', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One engine shows the probe works; the check runs in every one.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/service-platform', progress: 1, comparisonMode: 'diff'})
  await stage.measure('settle')
  const before = await stage.measure<CraftReport>('craft')
  expect(before.fonts).toEqual([])
  await stage.frame.locator('body').evaluate(body => {
    const mono = 'font-family:var(--projections-font-family-mono)'
    const words = ['Handles', 'the', 'payload', 'for', 'all', 'embeds'].map(word => `<span style="${mono}">${word}</span>`).join(' ')
    const fixture = document.createElement('div')
    fixture.innerHTML = `
      <div class="route" data-projections-unit=""><span>GET </span><span>/api/embeds/{embed}/{options}</span></div>
      <p class="handler" data-projections-unit="">EmbedController@getPayload</p>
      <p class="middleware" data-projections-unit="">Middleware throttle:60,1,embeds</p>
      <p class="described" data-projections-unit=""><span style="${mono}">Handles the payload for embeds</span></p>
      <p class="coded" data-projections-unit=""><code style="${mono}">/api/embeds/{embed}</code> serves embeds</p>
      <p class="split" data-projections-unit=""><span style="${mono}">src/<span></span>app/<span></span>main.ts</span></p>
      <p class="worded" data-projections-unit="">Runs on <code style="${mono}">ubuntu-latest</code> and 8 run steps, read/write</p>
      <pre class="listing" data-projections-unit="" style="${mono}">Handles the payload for embeds</pre>
      <p class="heard" data-projections-unit="">Embeds<span style="position:absolute;width:1px;height:1px;overflow:hidden">src/app/main.ts</span></p>
      <p class="quoted" data-projections-unit="">Notes <span style="white-space:pre-wrap">Run with --late-only to hide them.</span></p>
      <p class="lined" data-projections-unit="" style="white-space:pre-line">See src/app/main.ts</p>
      <p class="spaced" data-projections-unit="">${words}</p>
      <p class="declared" data-projections-unit=""><span data-projections-font="text">The output.You is deprecated since v0.32.0</span></p>
      <p class="declared-code" data-projections-unit=""><code data-projections-font="code" style="${mono}">Handles the payload for embeds</code></p>
      <p class="declared-between" data-projections-unit="">The output.<span data-projections-font="text"> Done. </span>You can continue.</p>
      <p class="label-mixed" data-projections-unit=""><span data-projections-label-run="text">Run </span><span data-projections-label-run="code" style="${mono}">user.id</span></p>
      <p class="label-text" data-projections-unit=""><span data-projections-label-run="text">Run user.id nightly</span></p>
      <p class="label-code" data-projections-unit=""><span data-projections-label-run="code" style="${mono}">Handles the payload for embeds</span></p>
      <p class="cut-code" data-projections-unit="" data-projections-whole-text="Refresh upcoming and missing episodes (The MovieDb)"><span style="${mono}">Refresh upcoming and mi…</span></p>
      <p class="cut-inline" data-projections-unit=""><span data-projections-whole-text="Refresh upcoming and missing episodes (The MovieDb)" style="${mono}">Refresh upcoming and mi…</span> runs nightly</p>
      <p class="cut-words" data-projections-unit="" data-projections-whole-text="Handles the payload for all embeds"><span style="${mono}">Handles the pay…</span></p>
      <p class="product" data-projections-unit="">fonio.ai</p>
      <p class="mentioned" data-projections-unit="">Migrates to the Content Layer API introduced in v5.0.</p>
      <p class="attributes" data-projections-unit=""><span style="${mono}">region, group, status, tenant, facility, description</span></p>
      <p class="version" data-projections-unit="">v5.0</p>
      <p class="dotted" data-projections-unit="">Reads user.currentLicenseId since v5.0</p>`
    fixture.style.cssText = 'position:absolute;top:0;left:0;z-index:10;background:#fff;font:13px var(--projections-font-family)'
    body.append(fixture)
  })
  const report = await stage.measure<CraftReport>('craft')
  expect(report.fonts).toEqual([
    {kind: 'code', unit: 'div.route', text: '/api/embeds/{embed}/{options}', shape: 'path'},
    {kind: 'code', unit: 'p.handler', text: 'EmbedController@getPayload', shape: 'handler'},
    {kind: 'code', unit: 'p.middleware', text: 'throttle:60,1,embeds', shape: 'expression'},
    {kind: 'prose', unit: 'p.described', text: 'Handles the payload for embeds'},
    {kind: 'code', unit: 'p.lined', text: 'src/app/main.ts', shape: 'path'},
    {kind: 'prose', unit: 'p.spaced', text: 'Handles the payload for all embeds'},
    // A label's runs are judged one by one, and name the format the label declares.
    {kind: 'code', unit: 'p.label-text', text: 'user.id', shape: 'identifier', declared: 'text'},
    {kind: 'prose', unit: 'p.label-code', text: 'Handles the payload for embeds', declared: 'code'},
    {kind: 'prose', unit: 'p.cut-words', text: 'Handles the payload for all embeds'},
    // A name people say (a product named for its domain, a version among words) and a list of names are not reported;
    // a version standing alone and an identifier among words still are.
    {kind: 'code', unit: 'p.version', text: 'v5.0', shape: 'version'},
    {kind: 'code', unit: 'p.dotted', text: 'user.currentLicenseId', shape: 'identifier'},
  ])
})

/**
 * Scenarios whose data the renderer can't tell words from code in, each with its cause: a generic renderer sets an
 * entity's label and data in one font for every document, and these documents hold the other. A listed scenario must
 * still be reported, so a renderer that learns to tell them apart removes its entry here.
 */
const knownIssues: Record<string, string> = {
  'graph/class-summaries':
    'A graph diff card lists a field\'s change in monospace, as data; this field is a summary in words ("Invoices charges a customer for an order.").',
  'code-statistics/scopes':
    'Code statistics labels its rows in words, for languages and kinds of line; this scenario counts methods by access scope, whose names are code (`projects:read`).',
}

/**
 * The built-in renderers set code in monospace and words in sans: `code-font` advises a custom renderer, and holds
 * the built-ins to it, but for the `knownIssues`. One test per scenario, in desktop Chromium.
 */
for (const {key} of scenarios) {
  test(`${key}: code is monospace and words are sans`, async ({page}, info) => {
    test.skip(info.project.name !== 'chromium-desktop', 'Fonts are the same in every engine; one runs the check.')
    const [result] = await checkScenario(page, harnessInspector(), key, {checks: ['code-font']})
    expect(result?.status, result?.details.join('\n')).not.toBe('fail')
    if (knownIssues[key]) expect(result?.details ?? [], 'a known issue that no longer occurs; remove it').not.toEqual([])
    else expect(result?.details ?? []).toEqual([])
  })
}
