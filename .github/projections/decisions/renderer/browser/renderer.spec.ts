import {readFileSync} from 'node:fs'
import type {Extraction} from '@githubnext/projections-sdk/schemas'
import {expect, expectScenarioToPass, openStage, scenarioKeys, test} from '@githubnext/projections-sdk/testing'
import {FOOTER_WORDS, NARROW_WIDTHS, NO_RECORDS_SCENARIO, PHONE_WIDTH, TEXT_SLACK} from './constants.js'

// The built-in renderer checks on every scenario, and the card's own layout: every fact's value starts where its
// label does. `npm test` builds first.
test.use({projections: {fixtures: 'scenarios.json', renderers: '.'}})

for (const key of scenarioKeys('scenarios.json')) {
  test(`${key}: built-in renderer checks`, async ({page, inspector}) => {
    await expectScenarioToPass(page, inspector, key)
  })

  for (const width of [null, PHONE_WIDTH]) {
    test(`${key}: every fact's value starts at its label's left edge, at ${width ?? 'full'} width`, async ({page, inspector}) => {
      const stage = await openStage(page, inspector, {scenario: key, comparisonMode: 'diff', progress: 1})
      await stage.setWidth(width)
      const offsets = await stage.frame.locator('body').evaluate(body => {
        // The left of the first glyph a person sees in an element: its first non-blank text outside assistive text.
        const firstGlyph = (element: Element): number | undefined => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent ?? ''
            const at = text.search(/\S/u)
            if (at < 0 || node.parentElement?.closest('.sr-only')) continue
            const range = document.createRange()
            range.setStart(node, at)
            range.setEnd(node, at + 1)
            const box = range.getBoundingClientRect()
            if (box.width > 0) return box.left
          }
          return undefined
        }
        return [...body.querySelectorAll('.dc-body .pk-fact')].flatMap(fact => {
          const label = fact.querySelector(':scope > dt')
          const value = fact.querySelector(':scope > dd')
          const [from, to] = [label && firstGlyph(label), value && firstGlyph(value)]
          if (from === undefined || from === null || to === undefined || to === null) return []
          return [{label: label?.textContent ?? '', offset: Math.round((to - from) * 10) / 10}]
        })
      })
      // Every scenario with records draws facts, so an empty measurement means the selectors no longer find them.
      if (key.split('/').at(-1) !== NO_RECORDS_SCENARIO) expect(offsets.length).toBeGreaterThan(0)
      expect(offsets.filter(fact => Math.abs(fact.offset) > 0.5)).toEqual([])
    })
  }
  for (const width of NARROW_WIDTHS) {
    test(`${key}: no text overflows its card or its block at ${width}px`, async ({page, inspector}) => {
      const stage = await openStage(page, inspector, {scenario: key, comparisonMode: 'diff', progress: 1})
      await stage.setWidth(width)
      const overflows = await stage.frame.locator('body').evaluate((body, slack) => {
        const blockOf = (element: Element): Element => {
          for (let node: Element | null = element; node; node = node.parentElement) {
            if (!getComputedStyle(node).display.startsWith('inline')) return node
          }
          return element
        }
        const found: string[] = []
        for (const card of body.querySelectorAll('.pk-entity-card')) {
          const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const parent = node.parentElement
            if (!node.textContent?.trim() || !parent || parent.closest('.sr-only')) continue
            const range = document.createRange()
            range.selectNodeContents(node)
            for (const box of range.getClientRects()) {
              if (box.width === 0) continue
              for (const holder of [card, blockOf(parent)]) {
                const room = holder.getBoundingClientRect()
                if (box.left < room.left - slack || box.right > room.right + slack) {
                  found.push(`${card.getAttribute('data-entity-id')}: "${node.textContent.trim()}" overflows ${holder.className}`)
                }
              }
            }
          }
        }
        return found
      }, TEXT_SLACK)
      expect(overflows).toEqual([])
    })
  }
}

// A status change is worded as the records word it, in place of Modified: alone, or beside Modified for a record edited
// as well. Any other change keeps the generic words.
for (const [scenario, cards] of Object.entries(FOOTER_WORDS)) {
  test(`${scenario}: each changed record's footer names its status change`, async ({page, inspector}) => {
    const stage = await openStage(page, inspector, {scenario, comparisonMode: 'diff', progress: 1})
    for (const [id, words] of Object.entries(cards)) {
      const footer = stage.frame.locator(`[data-entity-id="${id}"] .pk-entity-card-foot`)
      await expect(footer.locator('.pk-status-word')).toHaveText([words])
      // One icon, then one string, in the modified hue.
      await expect(footer.locator('[data-icon]')).toHaveCount(1)
      await expect(footer.locator('[data-change-status]')).toHaveAttribute('data-change-status', 'modified')
    }
  })
}

test("superseded-and-edited: a link that stops resolving shows its old and new value, and a held pane's lost path isn't struck", async ({
  page,
  inspector,
}) => {
  const diff = await openStage(page, inspector, {scenario: 'superseded-and-edited', comparisonMode: 'diff', progress: 1})
  // Under the link, in the card's words; never as a raw field line.
  const card = diff.frame.locator('[data-entity-id="0003"]')
  const link = card.locator('.pk-fact').filter({hasText: 'Links'})
  // The fixture's link, built so the repository's link check doesn't read it as one of this repository's docs.
  await expect(link).toContainText(['docs', 'index.md'].join('/'))
  await expect(link).toContainText('Exists')
  await expect(link).toContainText('yes')
  await expect(link).toContainText('no')
  await expect(card).not.toContainText('localLinks')
  // The diff strikes a path 0002 no longer governs; Before, which still has it, shows it whole.
  const lost = (frame: typeof diff.frame) => frame.locator('[data-entity-id="0002"]').getByText('indent.txt', {exact: true})
  await expect(lost(diff.frame).locator('xpath=ancestor::del')).toHaveCount(1)
  const before = await openStage(page, inspector, {scenario: 'superseded-and-edited', progress: 0, highlighting: 1, pane: 'before'})
  await expect(lost(before.frame)).toBeVisible()
  await expect(lost(before.frame).locator('xpath=ancestor::del')).toHaveCount(0)
})

const isExtraction = (value: unknown): value is Extraction =>
  typeof value === 'object' && value !== null && 'entities' in value && Array.isArray(value.entities)

test("a governed path that changes on an unchanged record's card is reported as a change drawn", async ({page, inspector}) => {
  const parsed: unknown = JSON.parse(readFileSync(new URL('../../fixtures/after.json', import.meta.url), 'utf8'))
  if (!isExtraction(parsed)) throw new Error('fixtures/after.json is not an extraction')
  const before = parsed
  // Only docs/** changes: it no longer matches a file. 0003, which governs it, is unchanged.
  const after = {
    ...before,
    entities: before.entities.map(entity => (entity.id === 'path:docs/**' ? {...entity, data: {...entity.data, matches: false}} : entity)),
  }
  const stage = await openStage(page, inspector, {renderer: 'decisions', before, after, comparisonMode: 'diff', progress: 1})
  await expect.poll(async () => (await stage.state()).drawn?.changes).toBeGreaterThan(0)
})

test('two links to one record that point to different parts of it read apart', async ({page, inspector}) => {
  const parsed: unknown = JSON.parse(readFileSync(new URL('../../fixtures/after.json', import.meta.url), 'utf8'))
  if (!isExtraction(parsed)) throw new Error('fixtures/after.json is not an extraction')
  const linking = (fragment: string) => ({
    ...parsed,
    entities: parsed.entities.map(entity =>
      entity.id === '0003' ? {...entity, data: {...entity.data, links: [`.decisions/0001-one-engine.md${fragment}`]}} : entity,
    ),
  })
  const stage = await openStage(page, inspector, {
    renderer: 'decisions',
    before: linking('#decision'),
    after: linking('#why'),
    comparisonMode: 'diff',
    progress: 1,
  })
  const links = stage.frame.locator('[data-entity-id="0003"] .pk-fact').filter({hasText: 'Links'})
  await expect(links).toContainText('#decision')
  await expect(links).toContainText('#why')
})
