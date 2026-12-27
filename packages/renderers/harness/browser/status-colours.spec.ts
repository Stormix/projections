import {expect, test} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'
import {scenarios} from './scenarios.js'

/**
 * A status word (Added, Removed, Modified, Renamed) is painted in its change's hue wherever it appears, on a card that
 * holds changes as much as on any other: only the container (its fill, border and band) stays neutral, so change colors
 * never nest, while its status still says in color what happened to it. Checked in every comparison's diff, with the
 * host's highlighting on; in the database and graph scenarios below it is a card holding changes whose status is read.
 *
 * One exception: a status line drawn on its own item's categorical fill (marked with the SDK's `categoryOf`, which names
 * the item and the category, and lying on that item's element of the category) takes its label's ink instead, which
 * keeps WCAG AA there, as change hues on a category's muted fill don't (2.6–4.0:1 on file packing's). The item's change
 * ring carries the hue. Matched by attributes and geometry, as `nested-accents` matches categorical text.
 */
interface StatusInk {
  where: string
  status: string
  holder: boolean
  painted: string
  /** Its change's hue, or for a status on its own item's categorical fill, its label's ink. */
  hue: string
  /** Whether it is on its own item's categorical fill, so its label's ink stands for the hue. */
  onOwnFill: boolean
}

/** Every status word drawn, its paint (text color, or an SVG part's fill), and its change's hue in the same place. */
function statusInks(body: HTMLElement): StatusInk[] {
  const hues: Record<string, string> = {added: '--green', removed: '--red', modified: '--amber', renamed: '--violet', moved: '--violet'}
  const holders = [
    '.pk-holds-changes',
    '.pk-mixed-change',
    '.graph-node:has(:is([data-change], .pk-svg-was, .pk-svg-now, .pk-svg-own))',
    ':is([data-change], [data-status]):has(:is([data-change]:not(.pk-status-tab), .pk-svg-was, .pk-svg-now, .pk-svg-own))',
  ].join(', ')
  // The `<text>` marked `data-projections-category-of` a part is drawn in, when it lies on its item's element of that
  // category: a circle's shape, else its box.
  const ownFill = (part: Element): Element | undefined => {
    const holder = part.closest('[data-projections-category-of]')
    const key = holder?.getAttribute('data-projections-category')
    const id = holder?.getAttribute('data-projections-category-of')
    if (!holder || !key || !id) return undefined
    const box = holder.getBoundingClientRect()
    const within = (fill: Element) => {
      const outer = fill.getBoundingClientRect()
      if (!(fill instanceof SVGCircleElement || fill instanceof SVGEllipseElement)) {
        return box.left >= outer.left && box.right <= outer.right && box.top >= outer.top && box.bottom <= outer.bottom
      }
      const [cx, cy, rx, ry] = [outer.left + outer.width / 2, outer.top + outer.height / 2, outer.width / 2, outer.height / 2]
      const corners: [number, number][] = [
        [box.left, box.top],
        [box.right, box.top],
        [box.left, box.bottom],
        [box.right, box.bottom],
      ]
      return corners.every(([x, y]) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1)
    }
    const fills = [...body.ownerDocument.querySelectorAll(`[data-entity-id="${CSS.escape(id)}"]`)].flatMap(entity => [
      entity,
      ...entity.querySelectorAll(`[data-projections-category="${CSS.escape(key)}"]`),
    ])
    // A surface it can lie on: a visible, filled shape of the category, not a hollow or hidden one.
    const paints = (fill: Element) => {
      const style = getComputedStyle(fill)
      return fill instanceof SVGGeometryElement && style.fill !== 'none' && Number(style.opacity) > 0 && Number(style.fillOpacity) > 0
    }
    const on = fills.some(
      fill =>
        fill.getAttribute('data-projections-category') === key && !(fill instanceof SVGTextContentElement) && paints(fill) && within(fill),
    )
    if (!on) return undefined
    return holder
  }
  const found: StatusInk[] = []
  for (const part of body.querySelectorAll<HTMLElement | SVGElement>('.pk-status-part[data-change-status]')) {
    const status = part.getAttribute('data-change-status') ?? ''
    const variable = hues[status]
    const box = part.getBoundingClientRect()
    if (!variable || !box.width || !box.height) continue
    const svg = part instanceof SVGElement
    const probe = svg ? document.createElementNS('http://www.w3.org/2000/svg', 'g') : document.createElement('span')
    probe.style.setProperty(svg ? 'fill' : 'color', `var(${variable})`)
    part.parentElement?.append(probe)
    const style = getComputedStyle(probe)
    const hue = svg ? style.fill : style.color
    probe.remove()
    const own = getComputedStyle(part)
    const entity = part.closest('[data-entity-id]')?.getAttribute('data-entity-id') ?? 'the view'
    const label = ownFill(part)
    const ink = label && getComputedStyle(label)
    // On its own categorical fill, its label's ink stands for the hue.
    const labelInk = ink && (svg ? ink.fill : ink.color)
    found.push({
      where: `${entity}'s ${status} status`,
      status,
      holder: part.parentElement?.closest(holders) !== null,
      painted: svg ? own.fill : own.color,
      hue: labelInk ?? hue,
      onOwnFill: labelInk !== undefined,
    })
  }
  return found
}

const off = (inks: readonly StatusInk[]) =>
  inks.filter(ink => ink.painted !== ink.hue).map(ink => `${ink.where} is painted ${ink.painted}, not its hue ${ink.hue}`)

for (const {key} of scenarios) {
  test(`${key}: status words carry their change's hue, on cards holding changes too`, async ({page}, info) => {
    test.skip(info.project.name !== 'chromium-desktop', 'Computed colors are the same in every engine.')
    const stage = await openStage(page, harnessInspector(), {scenario: key, progress: 1, comparisonMode: 'diff', highlighting: 1})
    test.skip(stage.subject.mode !== 'comparison', 'An extraction shows no change status.')
    await stage.measure('settle')
    const inks = await stage.frame.locator('body').evaluate(statusInks)
    expect(off(inks)).toEqual([])
  })
}

for (const [key, holding] of [
  ['database/prisma-shop', ['added', 'modified']],
  // A renamed and modified card's one status line takes its content's hue.
  ['graph/declared-rename', ['modified']],
] as const) {
  test(`${key}: a card holding changes keeps its own status hue while its edge stays neutral`, async ({page}, info) => {
    test.skip(info.project.name !== 'chromium-desktop', 'Computed colors are the same in every engine.')
    const stage = await openStage(page, harnessInspector(), {scenario: key, progress: 1, comparisonMode: 'diff', highlighting: 1})
    await stage.measure('settle')
    const inks = await stage.frame.locator('body').evaluate(statusInks)
    const held = inks.filter(ink => ink.holder)
    expect(new Set(held.map(ink => ink.status))).toEqual(new Set(holding))
    expect(off(held)).toEqual([])
  })
}

test("a status on its own item's categorical fill takes its label's ink; anywhere else, its change's hue", async ({page}, info) => {
  test.skip(info.project.name !== 'chromium-desktop', 'Computed colors are the same in every engine.')
  const stage = await openStage(page, harnessInspector(), {scenario: 'graph/npm-react-update', progress: 1, comparisonMode: 'diff'})
  await stage.frame.locator('.pk').evaluate(root => {
    const probe = document.createElement('div')
    // The same status, in the item's label ink, twice: on the item's categorical fill, and beside it on nothing.
    probe.innerHTML = `
      <svg width="320" height="140">
        <g data-entity-id="probe-file">
          <circle cx="70" cy="70" r="60" data-projections-category="probe-language" style="fill: var(--projections-chart-1)" />
        </g>
        <text class="probe-on" x="70" y="75" text-anchor="middle" data-projections-category="probe-language" data-projections-category-of="probe-file" style="fill: var(--projections-color-fg)"><tspan class="pk-status-part added" data-change-status="added">+ Added</tspan></text>
        <text class="probe-off" x="240" y="75" text-anchor="middle" data-projections-category="probe-language" data-projections-category-of="probe-file" style="fill: var(--projections-color-fg)"><tspan class="pk-status-part added" data-change-status="added">+ Added</tspan></text>
      </svg>`
    root.prepend(probe)
  })
  const inks = await stage.frame.locator('body').evaluate(statusInks)
  const probed = inks.filter(ink => ink.where.startsWith('the view') && ink.status === 'added')
  expect(probed.filter(ink => ink.onOwnFill)).toHaveLength(1)
  expect(off(probed.filter(ink => ink.onOwnFill))).toEqual([])
  expect(off(probed.filter(ink => !ink.onOwnFill)).length).toBeGreaterThan(0)
})
