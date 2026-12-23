import {expect, test} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import type {PaneMark} from '@githubnext/projections-renderer-testing'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'

/**
 * The probe behind `pane-marks`: an item's status words, the change hues of its edge all the way round, and those of
 * the band across it behind its words. A tinted band on a neutral edge (or a stripe beside it) is what the check fails;
 * a badge holding the words is no band.
 */
test("the pane-marks probe reads a card's edge and band, and a held pane's cards carry them in one hue", async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One engine shows the probe works; the checks run in every one.')
  const stage = await openStage(page, harnessInspector(), {
    scenario: 'github-actions/pipeline',
    progress: 1,
    pane: 'after',
    highlighting: 1,
  })
  await stage.measure('settle')
  const marks = await stage.measure<PaneMark[]>('paneMarks')
  // The kit's cards in a held pane: each changed card's edge and band in its own hue, and nothing removed in After.
  expect(marks.length).toBeGreaterThan(0)
  for (const mark of marks.filter(found => found.card)) {
    expect(mark.edge, mark.element).toEqual(mark.band)
    expect(mark.words, mark.element).not.toContain('Removed')
  }
  await stage.frame.locator('body').evaluate(body => {
    const fixture = document.createElement('div')
    const green = 'var(--projections-color-added)'
    const band = (tint: string) =>
      `<div style="margin-top:8px;padding:2px 8px;text-align:center;background:${tint}"><span style="color:${green}">Added</span></div>`
    fixture.innerHTML = `
      <div data-entity-id="fixture-stripe" style="width:240px;border:1px solid #888;box-shadow:inset 3px 0 0 ${green}">
        <p style="margin:8px">stripe</p>${band(green)}
      </div>
      <div data-entity-id="fixture-region" style="width:240px;border:1px solid ${green};background:color-mix(in srgb, ${green} 15%, white)">
        <p style="margin:8px">region</p>${band(green)}
      </div>
      <div data-entity-id="fixture-badge" style="width:240px;border:1px solid #888">
        <p style="margin:8px">holds changes <span style="padding:0 4px;background:${green};color:white">Modified</span></p>
      </div>
      <div data-entity-id="fixture-named" style="width:240px;border:1px solid #888">
        <p style="margin:8px">Added fields</p><p style="margin:8px">Removed</p>
      </div>
      <div data-entity-id="fixture-said" style="width:240px;border:1px solid #888">
        <p style="margin:8px"><span style="position:absolute;width:1px;height:1px;overflow:hidden">Removed: </span>gone</p>
      </div>
      <svg data-entity-id="fixture-clear" width="240" height="64" style="display:block">
        <rect width="240" height="64" fill="#888" fill-opacity="0" stroke="#888"></rect>
        <text x="8" y="40">Modified</text>
      </svg>
      <div data-entity-id="fixture-faded" style="position:relative;width:240px;border:1px solid #888">
        <p style="margin:8px">faded</p>
        <span style="position:absolute;inset:0;border:1px solid var(--projections-color-removed);opacity:0"></span>
      </div>`
    body.prepend(fixture)
  })
  const fixtures = new Map(
    (await stage.measure<PaneMark[]>('paneMarks')).filter(mark => mark.id.startsWith('fixture-')).map(mark => [mark.id, mark]),
  )
  expect(fixtures.get('fixture-stripe')).toMatchObject({card: true, shown: ['Added'], edge: [], band: ['added'], banded: true})
  expect(fixtures.get('fixture-region')).toMatchObject({shown: ['Added'], edge: ['added'], band: ['added']})
  expect(fixtures.get('fixture-badge')).toMatchObject({shown: ['Modified'], edge: [], band: [], banded: false})
  // A shape whose fill is fully transparent is no band behind the words.
  expect(fixtures.get('fixture-clear')).toMatchObject({shown: ['Modified'], banded: false})
  // A name that contains a status word isn't status; a word alone in its text is, though nothing else marks it.
  expect(fixtures.get('fixture-named')).toMatchObject({words: ['Removed'], shown: ['Removed']})
  // Status said only to assistive technology counts, but it shows nothing for a band to agree with.
  expect(fixtures.get('fixture-said')).toMatchObject({words: ['Removed'], shown: [], edge: [], band: []})
  // A transparent edge paints nothing, so the item states and paints no change at all.
  expect(fixtures.has('fixture-faded')).toBe(false)
})
