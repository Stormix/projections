import {expect, test} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'

interface Shown {
  id: string
  drawn: boolean
  shown: boolean
}

/**
 * The probe behind `changes-shown`: whether a drawn item shows what changed in it, a changed value or member of its own
 * (not of an item drawn inside it), or a part anywhere that names it. Only text counts: a mark alone shows no value.
 */
test('the changes-shown probe finds the old and new values an item shows, and only its own', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One engine shows the probe works; the checks run in every one.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'github-actions/steps', comparisonMode: 'diff'})
  await stage.measure('settle')
  // The kit's lists mark the steps and runners the job gained and lost.
  expect(await stage.measure<Shown[]>('changedValues', ['job:test'])).toEqual([{id: 'job:test', drawn: true, shown: true}])
  await stage.frame.locator('body').evaluate(body => {
    const fixture = document.createElement('div')
    fixture.innerHTML = `
      <div data-entity-id="fixture-marked">marked only <span data-change="modified">~</span></div>
      <div data-entity-id="fixture-values">timeout <del>30</del> <ins>60</ins></div>
      <div data-entity-id="fixture-hidden">hidden <del style="position:absolute;width:1px;height:1px;overflow:hidden">30</del></div>
      <div data-entity-id="fixture-outer">outer <div data-entity-id="fixture-inner">inner <ins>new</ins></div></div>
      <div data-entity-id="fixture-member">list <span data-entity-id="fixture-step" data-projections-changed-value="">+ cache</span></div>
      <div data-entity-id="fixture-remote">remote</div>
      <p data-projections-changed-value='["fixture-remote"]'>1.2 → 1.3</p>
      <div data-entity-id="fixture-card">card <span data-projections-changed-value='["fixture-edge"]'>~> 1.2 → ~> 1.4</span></div>
      <div data-entity-id="fixture-root" data-projections-changed-value="">30 → 60</div>
      <div data-entity-id="fixture-said">said <ins style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)">60</ins></div>
      <div data-entity-id="fixture-bare" style="width:20px;height:20px;border:1px solid"></div>
      <div data-entity-id="fixture-stated" style="width:20px;height:20px;border:1px solid"></div>
      <p data-projections-status-of='["fixture-stated"]'>~ Modified</p>
      <div data-entity-id="fixture-mark" data-entity-aliases='["fixture-aliased"]' style="width:20px;height:20px;border:1px solid"></div>
      <p data-projections-status-of='["fixture-aliased"]'>~ Modified</p>
      <div data-entity-id="fixture-named" style="width:20px;height:20px;border:1px solid"></div>
      <p data-projections-status-of='["fixture-named"]'>~ <span data-projections-changed-value='["fixture-named"]'>61 → 70 lines</span></p>
      <div data-entity-id="fixture-host" data-entity-aliases='["fixture-guest"]'>host <ins>2.0</ins></div>
      <div style="position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)"><div data-entity-id="fixture-unseen">unseen</div></div>
      <div data-entity-id="fixture-holder">holder <span data-projections-changed-value='["fixture-link"]'><del>1</del> <ins>2</ins></span></div>`
    body.prepend(fixture)
  })
  const ids = [
    'marked',
    'values',
    'hidden',
    'outer',
    'inner',
    'member',
    'remote',
    'bare',
    'stated',
    'aliased',
    'named',
    'card',
    'edge',
    'root',
    'said',
    'guest',
    'holder',
    'link',
    'unseen',
  ].map(name => `fixture-${name}`)
  const found = new Map((await stage.measure<Shown[]>('changedValues', ids)).map(item => [item.id.slice('fixture-'.length), item]))
  expect(found.get('marked')).toMatchObject({drawn: true, shown: false})
  expect(found.get('values')).toMatchObject({drawn: true, shown: true})
  expect(found.get('hidden')).toMatchObject({drawn: true, shown: false})
  // An item drawn inside another shows its own change, not its container's, unless it is itself a marked member.
  expect(found.get('outer')).toMatchObject({drawn: true, shown: false})
  expect(found.get('inner')).toMatchObject({drawn: true, shown: true})
  expect(found.get('member')).toMatchObject({drawn: true, shown: true})
  expect(found.get('remote')).toMatchObject({drawn: true, shown: true})
  // A part naming other items shows theirs, not its card's; an item marked itself shows its own; hidden text shows none.
  expect(found.get('card')).toMatchObject({drawn: true, shown: false})
  expect(found.get('edge')).toMatchObject({shown: true})
  expect(found.get('root')).toMatchObject({drawn: true, shown: true})
  expect(found.get('said')).toMatchObject({drawn: true, shown: false})
  // A bare mark has no room for values: it isn't drawn as far as the check is concerned.
  expect(found.get('bare')).toMatchObject({drawn: false, shown: false})
  // Unless its status is drawn apart from it: room to say it changed is room to say what changed.
  expect(found.get('stated')).toMatchObject({drawn: true, shown: false})
  // So is a bare mark presenting one item alone whose status names that item.
  expect(found.get('aliased')).toMatchObject({drawn: true, shown: false, through: ['fixture-mark']})
  expect(found.get('named')).toMatchObject({drawn: true, shown: true})
  // An item drawn only in a card presenting it alone names the card, which the check asks whether is another item.
  expect(found.get('guest')).toMatchObject({drawn: true, through: ['fixture-host']})
  // Old and new text inside a part marked for another item is that item's, not its card's.
  expect(found.get('holder')).toMatchObject({drawn: true, shown: false})
  expect(found.get('link')).toMatchObject({shown: true})
  // An item only assistive technology reads isn't drawn.
  expect(found.get('unseen')).toMatchObject({drawn: false})
})
