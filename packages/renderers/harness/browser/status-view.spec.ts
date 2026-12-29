import {expect, test} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import type {EntityText} from '@githubnext/projections-renderer-testing'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'

/**
 * The probe behind `status-text` finds status words drawn out of view while their item is in view: a row whose status
 * cell a box scrolls past its edge, or clips, or a status part its own cell clips beside one in view. A status in view, or an item whose name is cut too (wholly out of view, or at the edge), is none of it.
 */
test('the status-text probe finds status words a box scrolls or clips out of view', async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'One engine shows the probe works; the checks run in every one.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'code-statistics/long-cell', comparisonMode: 'diff'})
  await stage.measure('settle')
  // The kit's table keeps its Change column in the frame, however long a cell.
  expect((await stage.measure<EntityText[]>('statusText')).filter(text => text.outOfView)).toEqual([])
  await stage.frame.locator('body').evaluate(body => {
    const fixture = document.createElement('div')
    const row = (id: string, width: number, indent = 0) =>
      `<div data-entity-id="${id}" style="display:flex;width:${width}px;margin-left:${indent}px"><span style="flex:none;width:80px">name</span><span style="flex:none;width:${width - 160}px"></span><span class="pk-change-status" data-change-status="added">Added</span></div>`
    fixture.innerHTML = `
      <div style="width:300px;overflow-x:auto">${row('fixture-scrolled', 900)}</div>
      <div style="width:300px;overflow:hidden">${row('fixture-clipped', 900)}</div>
      <div style="width:300px;overflow-x:auto">${row('fixture-fits', 280)}</div>
      <div style="width:300px;overflow:hidden">${row('fixture-edge', 200, 285)}</div>
      <div style="width:300px;overflow:hidden"><div data-entity-id="fixture-direct" style="width:900px">direct name<span class="pk-change-status" data-change-status="added" style="margin-left:700px">Added</span></div></div>
      <div style="width:300px;overflow:hidden"><svg width="900" height="40"><g data-entity-id="fixture-svg"><title>a tooltip</title><text x="10" y="20">svg name</text><g data-change-status="added"><text x="800" y="20">Added</text></g></g></svg></div>
      <div style="width:300px;overflow:hidden"><svg width="900" height="60"><g data-entity-id="fixture-captioned-edge"><text x="250" y="15">kind</text><text x="250" y="35">a long card title</text><g data-change-status="modified"><text x="330" y="55">Modified</text></g></g></svg></div>
      <div style="width:300px;overflow:hidden"><svg width="900" height="60"><g data-entity-id="fixture-ellipsized-edge"><text x="250" y="15">kind</text><text x="250" y="35">a long…title</text><g data-change-status="modified"><text x="330" y="55">Modified</text></g></g></svg></div>
      <div style="width:300px;overflow:hidden"><svg width="900" height="60"><g data-entity-id="fixture-captioned"><text x="10" y="15">kind</text><text x="10" y="35">a card title</text><text x="400" y="35">a subtitle</text><g data-change-status="modified"><text x="800" y="55">Modified</text></g></g></svg></div>
      <div style="width:300px;overflow:hidden"><svg width="900" height="60"><g data-entity-id="fixture-overlapping"><text x="10" y="15">kind</text><text x="10" y="35">a card title</text><text x="400" y="35">title</text><g data-change-status="modified"><text x="800" y="55">Modified</text></g></g></svg></div>
      <div style="width:300px;overflow:hidden"><svg width="900" height="60"><g data-entity-id="fixture-renamed-edge"><text x="250" y="35"><tspan>name</tspan><tspan>rest</tspan></text><g data-change-status="renamed"><text x="330" y="55">Renamed</text></g></g></svg></div>
      <div style="width:300px;overflow:hidden"><div data-entity-id="constructor" style="display:flex;width:900px"><span style="flex:none;width:80px">name</span><span style="flex:none;width:700px"></span><span class="pk-change-status" data-change-status="modified">Modified</span></div></div>
      <div style="width:300px;overflow:hidden"><div data-entity-id="fixture-icon" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" data-change-status="added" style="display:inline-block;width:24px;overflow:hidden;white-space:nowrap"><i style="display:inline-block;width:16px;height:8px;background:currentColor"></i><span style="margin-left:40px">Added</span></span></div></div>
      <div style="width:300px;overflow:hidden"><div data-entity-id="fixture-segmented" style="display:flex;width:900px"><span style="flex:none;width:600px;white-space:nowrap"><span>name</span><span style="margin-left:500px">rest</span></span><span class="pk-change-status" data-change-status="added">Added</span></div></div>
      <div style="width:300px;overflow:hidden;transform:scale(0.5);transform-origin:0 0"><div data-entity-id="fixture-scaled" style="display:flex;width:600px"><span style="flex:none;width:400px">name</span><span class="pk-change-status" data-change-status="added">Added</span></div></div>
      <div style="width:300px"><div data-entity-id="fixture-second-part" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" style="display:inline-flex;width:64px;overflow:hidden;white-space:nowrap"><span data-change-status="renamed" style="flex:none;width:60px">Renamed</span><span data-change-status="modified" style="flex:none;margin-left:8px">Modified</span></span></div></div>
      <div style="width:300px"><div data-entity-id="fixture-cut-word" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" style="display:inline-flex;width:30px;overflow:hidden;white-space:nowrap"><span data-change-status="modified" style="flex:none">Modified</span></span></div></div>
      <div style="width:300px"><div data-entity-id="fixture-ellipsis" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" title="Modified" style="display:inline-block;width:30px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><span data-change-status="modified">Modified</span></span></div></div>
      <div style="width:300px"><div data-entity-id="fixture-flex-ellipsis" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" style="display:inline-flex;width:64px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><span data-change-status="renamed" style="flex:none;width:60px">Renamed</span><span data-change-status="modified" style="flex:none;margin-left:8px">Modified</span></span></div></div>
      <div style="width:300px"><div data-entity-id="fixture-outer-cut" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" style="display:inline-block;width:30px;overflow:hidden;white-space:nowrap"><span data-change-status="modified" style="display:inline-block;width:200px;overflow:hidden;text-overflow:ellipsis">Modified</span></span></div></div>
      <div style="width:300px;transform:scale(0.5);transform-origin:0 0"><div data-entity-id="fixture-scaled-ellipsis" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" title="Modified" style="display:inline-block;width:30px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><span data-change-status="modified">Modified</span></span></div></div>
      <div style="width:300px"><div data-entity-id="fixture-hidden-ellipsis" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span style="display:inline-block;width:20px;overflow:hidden;white-space:nowrap"><span class="pk-change-status" title="Modified" style="display:inline-block;width:50px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><span data-change-status="modified">Modified</span></span></span></div></div>
      <div style="width:300px;height:60px;overflow:auto"><div style="height:40px"></div><div data-entity-id="fixture-foot-edge" style="width:200px">foot name<br><span class="pk-change-status" data-change-status="added">Added</span></div></div>
      <div style="width:300px;height:60px;overflow:auto"><div style="height:40px"></div><div style="overflow-x:auto;width:280px"><div data-entity-id="fixture-outer-foot" style="width:200px">outer foot name<br><span class="pk-change-status" data-change-status="added">Added</span></div></div></div>
      <div style="width:300px;height:60px;overflow:hidden"><div style="height:40px"></div><div style="overflow:auto;height:40px;width:280px"><div data-entity-id="fixture-stuck-foot" style="width:200px;height:40px;line-height:20px">stuck foot name<br><span class="pk-change-status" data-change-status="added">Added</span></div></div></div>
      <div style="width:300px;height:60px;overflow:hidden"><div style="height:20px"></div><div style="overflow:auto;height:60px;width:280px"><div style="height:20px"></div><div data-entity-id="fixture-short-scroll" style="width:200px;height:50px;line-height:20px">short scroll name<br><span class="pk-change-status" data-change-status="added">Added</span></div></div></div>
      <div style="width:300px;overflow-x:auto;display:flex;flex-direction:row-reverse;direction:rtl"><div style="flex:none;width:150px"></div><div data-entity-id="fixture-reversed-twice" style="flex:none;display:flex;width:200px;direction:ltr"><span style="flex:none;width:80px">name</span><span class="pk-change-status" data-change-status="added" style="flex:none;margin-left:90px">Added</span></div></div>
      <div style="width:300px;height:60px;overflow-x:hidden;overflow-y:auto"><div data-entity-id="fixture-side-cut" style="display:flex;width:200px;margin-left:150px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" data-change-status="added" style="flex:none;margin-left:90px">Added</span></div></div>
      <div style="width:300px"><div data-entity-id="fixture-scrolls-down" style="display:flex;width:280px"><span style="flex:none;width:80px">name</span><span class="pk-change-status" style="display:inline-block;width:30px;overflow-x:hidden;overflow-y:auto;white-space:nowrap"><span data-change-status="modified">Modified</span></span></div></div>
      <style>.fixture-generated::before { content: 'Added' }</style>
      <div style="width:300px"><div data-entity-id="fixture-generated" style="width:280px">generated name <span class="pk-change-status fixture-generated" data-change-status="added" aria-label="Added"></span></div></div>`
    body.prepend(fixture)
  })
  // The labels the extraction writes, which name each item: the check passes its subject's.
  const labels = {
    'fixture-captioned-edge': ['a long card title'],
    'fixture-ellipsized-edge': ['a long card title'],
    'fixture-captioned': ['a card title'],
    'fixture-overlapping': ['a card title'],
    'fixture-renamed-edge': ['name', 'name rest'],
  }
  const texts = new Map((await stage.measure<EntityText[]>('statusText', labels)).map(text => [text.id, text]))
  expect(texts.get('fixture-scrolled')?.outOfView).toEqual(['Added'])
  expect(texts.get('fixture-clipped')?.outOfView).toEqual(['Added'])
  expect(texts.get('fixture-fits')?.outOfView).toBeUndefined()
  // An item at the edge, its name cut too (a card at a canvas's edge), is the reader's to scroll to.
  expect(texts.get('fixture-edge')?.outOfView).toBeUndefined()
  // A name of the item's own text is measured as that text; an SVG card's tooltip isn't its name.
  expect(texts.get('fixture-direct')?.outOfView).toEqual(['Added'])
  expect(texts.get('fixture-svg')?.outOfView).toEqual(['Added'])
  // An item is named by the text of its label, whole or cut short in an ellipsis, not by a caption drawn above it: its
  // title cut at the edge, it is the reader's to scroll; its title in view, its status out of view isn't, however much
  // else of it (a subtitle) is cut too.
  expect(texts.get('fixture-captioned-edge')?.outOfView).toBeUndefined()
  expect(texts.get('fixture-ellipsized-edge')?.outOfView).toBeUndefined()
  expect(texts.get('fixture-captioned')?.outOfView).toEqual(['Modified'])
  // A subtitle whose words the label holds too isn't the name: the title in view, the status out of view is.
  expect(texts.get('fixture-overlapping')?.outOfView).toEqual(['Modified'])
  // A title renamed from a label it starts with is named by its new label, so its cut end puts it at the edge.
  expect(texts.get('fixture-renamed-edge')?.outOfView).toBeUndefined()
  // An ID that names an object's own property (`constructor`) has no labels unless given: its first text names it.
  expect(texts.get('constructor')?.outOfView).toEqual(['Modified'])
  // An icon in view doesn't stand for words out of it.
  expect(texts.get('fixture-icon')?.outOfView).toEqual(['Added'])
  // A name cut at the edge, its last segment out of view with its status, is the reader's to scroll.
  expect(texts.get('fixture-segmented')?.outOfView ?? []).toEqual([])
  // In a box drawn at half its size, past its padding edge as drawn, the status is out of view.
  expect(texts.get('fixture-scaled')?.outOfView).toEqual(['Added'])
  // A status's second part its own cell clips, its first in view: the first doesn't stand for the second.
  expect(texts.get('fixture-second-part')?.outOfView).toEqual(['Modified'])
  // A word cut part-way with nothing to say so is cut off; one cut short in an ellipsis isn't.
  expect(texts.get('fixture-cut-word')?.outOfView).toEqual(['Modified'])
  expect(texts.get('fixture-ellipsis')?.outOfView).toBeUndefined()
  // An ellipsis declared but not drawn doesn't count: a flex container clips its items without one, and an ellipsis box
  // inside the box that cuts it isn't what cuts it.
  expect(texts.get('fixture-flex-ellipsis')?.outOfView).toEqual(['Modified'])
  expect(texts.get('fixture-outer-cut')?.outOfView).toEqual(['Modified'])
  // An ellipsis drawn at half its size still counts; one a box further out clips away doesn't.
  expect(texts.get('fixture-scaled-ellipsis')?.outOfView).toBeUndefined()
  expect(texts.get('fixture-hidden-ellipsis')?.outOfView).toEqual(['Modified'])
  // An item the foot of the box that scrolls it cuts, though it would fit there whole, is the reader's to scroll to.
  expect(texts.get('fixture-foot-edge')?.outOfView).toBeUndefined()
  // So is one the foot of a box further out cuts, past a nearer box that scrolls but doesn't cut it.
  expect(texts.get('fixture-outer-foot')?.outOfView).toBeUndefined()
  // Not one a box that only clips cuts, inside it a box that would scroll but has nowhere to: nothing brings it in.
  expect(texts.get('fixture-stuck-foot')?.outOfView).toEqual(['Added'])
  // Nor one whose box scrolls, but not far enough to bring it inside the box that clips round it.
  expect(texts.get('fixture-short-scroll')?.outOfView).toEqual(['Added'])
  // Right to left in a reversed row, the two reversals cancel: the box scrolls right from 0, out to the item's status.
  expect(texts.get('fixture-reversed-twice')?.outOfView).toBeUndefined()
  // Cut across by a box that only scrolls down, it isn't: the reader can't scroll across to its status.
  expect(texts.get('fixture-side-cut')?.outOfView).toEqual(['Added'])
  // A box that scrolls only down still cuts across, out of a reader's reach.
  expect(texts.get('fixture-scrolls-down')?.outOfView).toEqual(['Modified'])
  // Words only generated (\`::before\`) can't be measured, so they are never called out of view.
  expect(texts.get('fixture-generated')?.outOfView ?? []).toEqual([])
})
