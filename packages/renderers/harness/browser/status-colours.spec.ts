import {expect, test} from '@playwright/test'
import {openStage} from '@githubnext/projections-renderer-testing/playwright'
import {harnessInspector} from '@githubnext/projections-renderer-harness/playwright'
import {scenarios} from './scenarios.js'

/**
 * A status word (Added, Removed, Modified, Renamed) is painted in its change's hue wherever it appears, on a card that
 * holds changes as much as on any other: only the container (its fill, border and band) stays neutral, so change colors
 * never nest, while its status still says in color what happened to it. Checked in every comparison's diff, with the
 * host's highlighting on; in the database and graph scenarios below it is a card holding changes whose status is read.
 */
interface StatusInk {
  where: string
  status: string
  holder: boolean
  painted: string
  hue: string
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
    found.push({
      where: `${entity}'s ${status} status`,
      status,
      holder: part.parentElement?.closest(holders) !== null,
      painted: svg ? own.fill : own.color,
      hue,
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
