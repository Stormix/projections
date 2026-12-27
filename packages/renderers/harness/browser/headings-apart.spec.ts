import {expect, test, type Page} from '@playwright/test'
import type {EntitySample} from '@githubnext/projections-renderer-testing/playwright'
import {fileURLToPath} from 'node:url'

const probeScript = fileURLToPath(new URL('../../testing/dist/probe.js', import.meta.url))

/** A boundary whose heading is drawn in a layer over its relationships, its copy in the boundary unseen, as the kit does. */
const boundary = (id: string, heading: string, halo: string) => `
  <g data-entity-id="${id}">
    <rect width="200" height="80" fill="none" stroke="gray"></rect>
    <g style="opacity: 0"><text x="16" y="28" fill="black">Package ${id}</text></g>
  </g>
  <g data-label-of="${id}">
    <g class="pk-group-halo"><text x="16" y="28" fill="${halo}" stroke="${halo}" stroke-width="6">Package ${id}</text></g>
    <text x="16" y="28" fill="${heading}">Package ${id}</text>
  </g>`

/** The probe's entity samples of the page as it is drawn. */
async function samplesOf(page: Page): Promise<EntitySample[]> {
  await page.addScriptTag({path: probeScript})
  return page.evaluate(
    () =>
      new Promise<EntitySample[]>((resolve, reject) => {
        const channel = new MessageChannel()
        channel.port1.addEventListener(
          'message',
          ({
            data: reply,
          }: MessageEvent<{
            id: number
            result?: EntitySample[]
            error?: string
          }>) => {
            if (reply.id === 0) {
              channel.port1.postMessage({id: 1, call: 'samples'})
              return
            }
            channel.port1.close()
            if (reply.result === undefined) reject(new Error(reply.error ?? 'The probe returned no samples'))
            else resolve(reply.result)
          },
        )
        channel.port1.start()
        window.postMessage({projectionsProbe: 0, type: 'connect'}, '*', [channel.port2])
      }),
  )
}

test("an entity's samples read the heading drawn apart from it, and not its halo", async ({page}) => {
  await page.setContent(`
    <svg width="800" height="400">
      <g transform="translate(0 0)">${boundary('a', 'black', 'white')}</g>
      <g transform="translate(0 100)">${boundary('b', 'rgb(190, 40, 60)', 'white')}</g>
      <g transform="translate(0 200)">${boundary('c', 'black', 'rgb(200, 240, 200)')}</g>
    </svg>
  `)
  const samples = await samplesOf(page)
  const byId = new Map(samples.map(sample => [sample.id, sample]))
  // The heading's words are the boundary's text, read once: its unseen copy and its halo aren't.
  expect(byId.get('a')?.text).toBe('Package a')
  // A heading painted otherwise (a change mark left at an endpoint) is the boundary's paint; a halo painted otherwise isn't.
  expect(byId.get('b')?.paint).not.toBe(byId.get('a')?.paint)
  expect(byId.get('c')?.paint).toBe(byId.get('a')?.paint)
})

test("an entity's samples read a part painted in its category in another layer for its category's colour, once", async ({page}) => {
  // Circles whose names are drawn in one layer above them all, each marked with its circle (`categoryOf`), as file
  // packing draws them: a name's runs are marked too, and read once with it.
  const name = (id: string, ink: string, text: string) =>
    `<text fill="${ink}" data-projections-category="ts" data-projections-category-of="${id}">${text}</text>`
  await page.setContent(`
    <svg width="400" height="200">
      <g data-entity-id="a"><circle cx="40" cy="40" r="30" fill="gray"></circle></g>
      <g data-entity-id="b"><circle cx="140" cy="40" r="30" fill="gray"></circle></g>
      <g transform="translate(20 100)">${name('a', 'rgb(40, 90, 200)', 'main.ts')}</g>
      <g transform="translate(120 100)">${name('b', 'rgb(190, 40, 60)', '<tspan data-projections-category-of="b">index.ts</tspan>')}</g>
    </svg>
  `)
  const byId = new Map((await samplesOf(page)).map(sample => [sample.id, sample]))
  // Names cut to their circle's room are the layout's: their text and paint aren't the circle's.
  expect(byId.get('a')?.text).toBe('')
  expect(byId.get('b')?.paint).toBe(byId.get('a')?.paint)
  // Their ink is their category's, so names of one category in two inks read as two colours.
  const ink = (id: string) => byId.get(id)?.categories['ts::text']
  expect(ink('a')).toContain('#285ac8')
  expect(ink('b')).toContain('#be283c')
})
