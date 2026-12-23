import {expect, test} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import type {CraftReport} from '@githubnext/projections-renderer-testing'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'

/**
 * The craft probe behind `touching`, `repeated-headers`, `chip-density` and `mixed-treatments`: it counts boxed values
 * (not change marks or a route's method pills), finds boxes that touch, tables whose cells repeat both headings in their visible text, and lines
 * that add a decorative color to another emphasis.
 */
test('the craft probe finds touching boxes, dense chips, repeated headings, mixed emphases and loose card status, and only those', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One engine shows the probe works; the checks run in every one.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/service-platform', progress: 1, comparisonMode: 'diff'})
  await stage.measure('settle')
  const before = await stage.measure<CraftReport>('craft')
  expect(before.units.flatMap(unit => unit.touching)).toEqual([])
  expect(before.units.flatMap(unit => unit.edges ?? [])).toEqual([])
  expect(before.tables).toEqual([])
  await stage.frame.locator('body').evaluate(body => {
    const fixture = document.createElement('div')
    const pill = (text: string, style = '') =>
      `<span style="display:inline-block;padding:0 4px;border:1px solid #888;border-radius:3px;line-height:18px;${style}">${text}</span>`
    fixture.innerHTML = `
      <div class="touching" data-projections-unit="" style="width:400px">
        ${pill('a', 'margin-right:0')}${pill('b')}
        <span style="display:inline-block;width:8px"></span>${pill('c')}
      </div>
      <div class="dense" data-projections-unit="" style="width:400px">
        ${['one', 'two', 'three', 'four', 'five', 'six', 'seven'].map(text => pill(text, 'margin:4px')).join('')}
      </div>
      <div class="changes" data-projections-unit="" style="width:400px">
        ${['+a', '+b', '+c', '+d', '+e', '+f', '+g'].map(text => `<span data-change="added" style="display:inline-block;margin:4px;border:1px solid #888;border-radius:3px">${text}</span>`).join('')}
      </div>
      <div class="routes" data-projections-unit="" style="width:400px">
        ${['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'GET', 'POST'].map(method => `<p style="margin:0">${pill(method, 'margin:4px').replace('<span', '<span class="pk-http-verb"')} <code>/api/groups/{id}</code></p>`).join('')}
        ${pill('beta')}
      </div>
      <div class="chip-changes" data-projections-unit="" style="width:400px">
        ${['+a', '+b', '+c', '+d', '+e', '+f', '+g'].map(text => `<span data-chip-change="added" style="display:inline-block;margin:4px;border:1px solid #888;border-radius:3px">${text}</span>`).join('')}
      </div>
      <div class="lines" data-projections-unit=""" style="width:600px">
        <p class="decorated">Build on <code style="color:var(--projections-color-accent)">os</code> for label</p>
        <p class="quiet">Steps <code>checkout@v5</code> <span style="color:var(--projections-color-fg-muted)">and 8 run steps</span></p>
      </div>
      <table class="in-cells" data-projections-unit=""><tbody><tr><td>${pill('x', 'margin-right:0')}${pill('y')}</td></tr></tbody></table>
      <div class="filled-change" data-projections-unit="" style="width:400px">
        <span data-chip-change="added" style="display:inline-block;padding:0 4px;border-radius:3px;background:#dafbe1;line-height:18px">new</span>${pill('old')}
      </div>
      <div class="value-change" data-projections-unit="" style="width:400px">
        <span class="pk-value-change">${pill('old', 'margin-right:0')}${pill('new')}</span>
      </div>
      <div class="twins" data-projections-unit="" style="display:flex;gap:16px;width:600px">
        <p class="twin" style="margin:0"><code>a.b</code></p>
        <p class="twin" style="margin:0;color:var(--projections-color-accent)">accent words</p>
      </div>
      <table class="grid" data-projections-unit="">
        <thead><tr><th>os × compiler</th><th>Transparent</th><th>Background</th></tr></thead>
        <tbody>
          <tr><th>windows</th><td>windows · Transparent</td><td>windows · Background</td></tr>
          <tr><th>macos</th><td>macos · Transparent</td><td>macos · Background</td></tr>
        </tbody>
      </table>
      <table class="marks" data-projections-unit="">
        <thead><tr><th>os × compiler</th><th>Transparent</th><th>Background</th></tr></thead>
        <tbody>
          <tr><th>windows</th><td>●<span class="sr-only"><span>windows · Transparent</span></span></td><td>●<span class="sr-only"><span>windows · Background</span></span></td></tr>
          <tr><th>macos</th><td>●<span class="sr-only"><span>macos · Transparent</span></span></td><td>●<span class="sr-only">macos · Background</span></td></tr>
        </tbody>
      </table>
      <table class="sparse" data-projections-unit="">
        <thead><tr><th>os × compiler</th><th>Transparent</th><th>Background</th></tr></thead>
        <tbody>
          <tr><th>windows</th><td>windows · Transparent</td><td>windows · Background</td></tr>
          <tr><th>macos</th><td></td><td></td></tr>
          <tr><th>ubuntu</th><td></td><td></td></tr>
          <tr><th>alpine</th><td></td><td></td></tr>
          <tr><th>freebsd</th><td></td><td></td></tr>
        </tbody>
      </table>
      <table class="split" data-projections-unit="">
        <thead><tr><th>os × compiler</th><th>TransparentCompiler</th></tr></thead>
        <tbody>
          <tr><th>windows</th><td>windows · Transparent<strong>Compiler</strong></td></tr>
          <tr><th>macos</th><td>macos · Transparent<strong>Compiler</strong></td></tr>
        </tbody>
      </table>
      <table class="short" data-projections-unit="">
        <thead><tr><th>build</th><th>Compiler</th><th>Mode</th><th>#</th><th>%</th></tr></thead>
        <tbody>
          <tr><th>windows</th><td>windows Compiler</td><td>windows Mode</td><td>3</td><td>40</td></tr>
        </tbody>
      </table>
      <ul style="list-style:none;margin:0;padding:0;width:240px">
        <li class="loose-card" data-entity-id="loose" style="border:1px solid #888">
          <p style="margin:8px">Runs on ubuntu</p>
          <div style="text-align:center"><span class="pk-status-text">Added</span></div>
        </li>
        <li class="banded-card" data-entity-id="banded" style="border:1px solid #888">
          <p style="margin:8px">Runs on ubuntu</p>
          <div style="text-align:center;background:#dafbe1;border-top:1px solid #4ac26b"><span class="pk-status-text">Added</span></div>
        </li>
        <li class="header-card" data-entity-id="header" style="border:1px solid #888">
          <div style="text-align:center"><span class="pk-status-text">Added</span></div>
          <p style="margin:8px">Runs on ubuntu</p>
        </li>
        <li class="diagram-card" data-entity-id="diagram" style="border:1px solid #888">
          <div style="text-align:center"><span class="pk-status-text">Added</span></div>
          <svg width="200" height="60"><rect x="8" y="8" width="80" height="40" fill="#ddd"></rect></svg>
        </li>
        <li class="kit-card" data-entity-id="kit" data-projections-surface="card" style="border:1px solid #888">
          <div data-projections-surface="band" style="text-align:center"><span class="pk-status-text">Added</span></div>
          <p style="margin:8px">Runs on ubuntu</p>
          <span data-projections-surface="status"><span class="pk-status-text">Added</span></span>
        </li>
        <li class="svg-card" data-entity-id="svg" style="border:1px solid #888">
          <svg width="200" height="40"><g class="pk-svg-status"><text x="8" y="24">Added</text></g></svg>
        </li>
      </ul>`
    fixture.style.cssText = 'position:absolute;top:0;left:0;z-index:10;background:#fff;font:13px sans-serif'
    body.append(fixture)
  })
  const report = await stage.measure<CraftReport>('craft')
  const unit = (name: string) => {
    const found = report.units.find(item => item.unit.includes(name))
    if (!found) throw new Error(`No unit ${name}`)
    return found
  }
  expect(unit('touching').touching).toHaveLength(1)
  // Chips inside a table cell count; a value change's two pills may touch; two blocks alike in name are two lines.
  expect(unit('in-cells').touching).toHaveLength(1)
  expect(unit('value-change').touching).toEqual([])
  // A changed chip filled in its hue is a box like any other: it may not touch an unrelated chip.
  expect(unit('filled-change').touching).toHaveLength(1)
  expect(unit('twins').mixed).toEqual([])
  expect(unit('dense').boxes).toBe(7)
  expect(unit('changes').boxes).toBe(0)
  expect(unit('chip-changes').boxes).toBe(0)
  // A route's method pill is part of the route, not a chip: only the other pill counts.
  expect(unit('routes').boxes).toBe(1)
  expect(unit('lines').mixed.map(line => line.line)).toEqual(['Build on os for label'])
  expect(report.tables.map(table => table.table)).toEqual(['table.grid', 'table.split'])
  // Status is in a kit band, status cell or chip by its marker: a card's own status fails wherever it sits, in a band of
  // its own, in its header or in SVG, and status the kit's marked primitives hold passes.
  expect(report.bands.map(band => band.card)).toEqual([
    'li.loose-card[data-entity-id="loose"]',
    'li.banded-card[data-entity-id="banded"]',
    'li.header-card[data-entity-id="header"]',
    'li.diagram-card[data-entity-id="diagram"]',
    'li.svg-card[data-entity-id="svg"]',
  ])
})

test("a chip may not touch the frame of the card holding it, and the kit's chips straight in a card are inset", async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One engine shows the probe works; the checks run in every one.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/service-platform', progress: 1, comparisonMode: 'diff'})
  await stage.measure('settle')
  await stage.frame.locator('.pk').evaluate(root => {
    const pill = (text: string) =>
      `<span style="display:inline-block;padding:0 4px;border:1px solid #888;border-radius:3px;line-height:18px">${text}</span>`
    const chips =
      '<ul class="pk-chips" aria-label="Tools"><li class="pk-chip-item"><span class="pk-chip"><span class="pk-chip-body"><span class="pk-chip-label pk-label">alpha</span></span></span></li></ul>'
    const card = (id: string, body: string) =>
      `<li class="pk-entity-card" data-entity-id="${id}"><button type="button" class="pk-entity-card-select"><span class="pk-entity-card-label">${id}</span></button>${body}</li>`
    const fixture = document.createElement('div')
    fixture.innerHTML = `
      <div class="flush" data-projections-unit="" style="width:300px;border:1px solid #888;border-radius:6px;padding:8px 0">
        <p style="margin:0 8px">A card</p>${pill('flush')}
      </div>
      <div class="inset" data-projections-unit="" style="width:300px;border:1px solid #888;border-radius:6px;padding:8px">
        <p style="margin:0">A card</p>${pill('inset')}
      </div>
      <ul style="list-style:none;margin:0;padding:0;width:300px">
        ${card('probe:chips', chips)}
        ${card('probe:values', '<ul class="pk-value-list" aria-label="Flags"><li class="pk-value-item">--force</li></ul>')}
      </ul>`
    fixture.style.cssText = 'position:absolute;top:0;left:0;z-index:10;background:#fff;font:13px sans-serif'
    root.append(fixture)
  })
  const report = await stage.measure<CraftReport>('craft')
  const unit = (name: string) => {
    const found = report.units.find(item => item.unit.includes(name))
    if (!found) throw new Error(`No unit ${name}`)
    return found
  }
  expect(unit('flush').edges).toEqual([{box: 'span', side: 'left', gap: 0}])
  expect(unit('inset').edges).toEqual([])
  // The kit's `Chips` straight in an `EntityCard` keep the card's inset.
  expect(unit('probe:chips').edges).toEqual([])
  const chip = await stage.frame.locator('[data-entity-id="probe:chips"] .pk-chip').boundingBox()
  const cardBox = await stage.frame.locator('[data-entity-id="probe:chips"]').boundingBox()
  if (!chip || !cardBox) throw new Error('The kit card or its chip is not drawn')
  expect(chip.x - cardBox.x).toBeGreaterThan(8)
})
