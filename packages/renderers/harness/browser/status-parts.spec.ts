import {expect, test} from '@playwright/test'
import {openStage, type EntitySample, type EntityText} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'

/**
 * The probe records the text of an entity's status parts (`data-change-status`, the kit's badges, status lines and
 * tabs) apart from its name, so `quiet-endpoints` reads a status word in a badge as status and one in a name as a name.
 */
test('the probe reads status parts apart from an entity’s name', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'The probe reads the DOM, the same in every engine.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/npm-react-update', progress: 1, comparisonMode: 'diff'})
  await stage.frame.locator('.pk').evaluate(root => {
    const probe = document.createElement('div')
    probe.innerHTML = `
      <div data-entity-id="probe:named" class="badge">POST /Library/Movies/Added</div>
      <div data-entity-id="probe:badged"><span>Removed</span><span class="badge added"><span>Added</span></span></div>
      <div data-entity-id="probe:worded"><span data-change-status="modified">Modified</span></div>
      <div data-entity-id="probe:faded"><span class="pk-status-text" style="opacity: 0">Renamed</span></div>
      <div data-entity-id="probe:parent"><span data-entity-id="probe:child" class="badge">Removed</span></div>
      <div data-entity-id="probe:spoken"><span style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%)"><span class="badge">Added</span></span></div>`
    root.append(probe)
  })
  const samples = new Map((await stage.measure<EntitySample[]>('samples')).map(sample => [sample.id, sample]))
  const status = (id: string) => samples.get(id)?.status
  // The entity element itself is never a status part, whatever its class.
  expect(status('probe:named')).toEqual([])
  expect(samples.get('probe:badged')?.text).toBe('Removed Added')
  expect(status('probe:badged')).toEqual(['Added'])
  expect(status('probe:worded')).toEqual(['Modified'])
  // A faded status part, or one only assistive technology hears, shows nothing.
  expect(status('probe:faded')).toEqual([])
  expect(status('probe:spoken')).toEqual([])
  // A nested entity is never its parent's status part, whatever its class.
  expect(status('probe:parent')).toEqual([])
})

test('the probe reads a marked status in any language, but never an unchanged one as a change', async ({page}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium-desktop', 'The probe reads the DOM, the same in every engine.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/npm-react-update', progress: 1, comparisonMode: 'diff'})
  await stage.frame.locator('.pk').evaluate(root => {
    const probe = document.createElement('div')
    probe.innerHTML = `
      <div data-entity-id="probe:localized"><span class="badge added" data-change-status="added">Añadido</span></div>
      <div data-entity-id="probe:unchanged"><span class="badge unchanged" data-change-status="unchanged">Sin cambios</span></div>`
    root.append(probe)
  })
  const texts = new Map((await stage.measure<EntityText[]>('statusText')).map(text => [text.id, text]))
  expect(texts.get('probe:localized')?.marked).toEqual(['Añadido'])
  // An Unchanged badge states no change, so `status-text` never takes it for one.
  expect(texts.get('probe:unchanged')?.marked).toBeUndefined()
})
