import {expect, test, type Page} from '@playwright/test'
import {readFileSync} from 'node:fs'
import type {Extraction} from '@githubnext/projections-schemas'
import {compare, extraction as schemaExtraction, openRenderer} from '@githubnext/projections-renderer-harness/playwright'
import {architectureModules, capabilityUnits, emptiedBoundaries} from '../../kit/browser/fixtures.js'
import {scrubSuite, selectionSuite} from '../../kit/browser/suite.js'
import {paneStatusSuite, statusSuite} from '../../kit/browser/status.js'

/** An extraction in this renderer's fixtures, read as the suites are declared. */
const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')) as Extraction

scrubSuite([
  architectureModules(),
  emptiedBoundaries(),
  capabilityUnits(),
  // aspire-app-model's goldens: an AppHost boundary that gains ordering, with references and waits across it.
  {
    name: 'aspire app model',
    scenario: 'aspire-ordering',
    renderer: 'architecture',
    before: fixture('aspire-before'),
    after: fixture('aspire-after'),
  },
  // go-request-flows's goldens: a new route, and an order handler that newly calls a payments client.
  {
    name: 'go request flows',
    scenario: 'go-request-flows',
    renderer: 'architecture',
    before: fixture('go-request-flows-before'),
    after: fixture('go-request-flows-after'),
  },
  // A template's #if branch is deleted: its siblings keep their IDs and are modified.
  {name: 'aspire branches', renderer: 'architecture', before: fixture('aspire-branches-before'), after: fixture('aspire-branches-after')},
])
selectionSuite(architectureModules(), 'worker')
statusSuite(architectureModules())
paneStatusSuite(architectureModules())

test('two kinds of relationship between the same resources are labelled only while both are drawn', async ({page}) => {
  // aspire-app-model's goldens declare aspire/v0. The basket references the cache before and also waits for it after;
  // the catalog stops waiting for its database. A lone kind is never labelled, at either end or between: a label names
  // two kinds on one arrow, or one kind beside another arrow between the same cards.
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('aspire-before'),
    after: fixture('aspire-after'),
    progress: 0,
  })
  const labels = () =>
    renderer.frame.locator('.pk').evaluate(root =>
      [...root.querySelectorAll('[data-edge-label-of]')].map(label => {
        const link = root.querySelector<SVGElement>(
          `.graph-link[data-edge-key="${CSS.escape(label.getAttribute('data-edge-label-of') ?? '')}"]`,
        )
        // Arrows: a relationship an edge label's arrow draws (`data-merged-into`) lies on that arrow, and isn't one.
        const shown = [...root.querySelectorAll<SVGElement>('.graph-link:not([data-merged-into])')].filter(
          other =>
            other.dataset.from === link?.dataset.from && other.dataset.to === link?.dataset.to && Number(other.getAttribute('opacity')) > 0,
        )
        return {
          text: label.querySelector('title')?.textContent ?? '',
          arrows: shown.length,
          opacity: Number(label.getAttribute('opacity')),
          edge: Number(link?.getAttribute('opacity') ?? 0),
        }
      }),
    )
  let seen = 0
  await renderer.scrub(
    Array.from({length: 41}, (_, index) => index / 40),
    async () => {
      for (const label of await labels()) {
        seen++
        expect(label.text.includes(' · ') || label.arrows > 1, `${label.text} is a lone kind`).toBe(true)
        // Never more present than its arrow.
        expect(label.opacity).toBeLessThanOrEqual(label.edge + 0.001)
      }
    },
  )
  expect(seen).toBeGreaterThan(0)
})

for (const name of ['aspire-before', 'aspire-frontend-before', 'aspire-branches-before']) {
  test(`every pill covers only its own arrow, never another arrow or a card, as ${name.replace('-before', '')} plays`, async ({page}) => {
    // A pill may lie on the arrow it labels, which is what ties it to that arrow; another arrow or a card under it would
    // make it read as theirs. Checked in client pixels, every arrow sampled along its length, in every frame scrubbed.
    // Mid-reflow, a pill its transition hangs at both ends may be crowded (`data-edge-label-crowded`) rather than jump;
    // at rest, never.
    const renderer = await openRenderer(page, {
      renderer: 'architecture',
      before: fixture(name),
      after: fixture(name.replace('-before', '-after')),
      progress: 0,
    })
    const covered = () =>
      renderer.frame.locator('.pk').evaluate(root => {
        const shown = (element: Element) => Number(element.getAttribute('opacity') ?? 1) > 0
        const problems: string[] = []
        const drawn = [...root.querySelectorAll<SVGGElement>('[data-edge-label-of]')].filter(shown)
        const crowded = drawn.filter(pill => pill.hasAttribute('data-edge-label-crowded')).length
        const pills = drawn.filter(pill => !pill.hasAttribute('data-edge-label-crowded'))
        const cards = [...root.querySelectorAll<SVGGElement>('.graph-node:not(.graph-group)')].filter(shown)
        const arrows = [...root.querySelectorAll<SVGGElement>('.graph-link')].filter(shown)
        for (const pill of pills) {
          const key = pill.getAttribute('data-edge-label-of') ?? ''
          const box = pill.querySelector('rect')?.getBoundingClientRect()
          if (!box) continue
          const inside = (x: number, y: number) => x > box.left && x < box.right && y > box.top && y < box.bottom
          for (const arrow of arrows) {
            // Its own arrow, and those drawn by it (`data-merged-into`), which lie on it.
            if (arrow.dataset.edgeKey === key || arrow.dataset.mergedInto === key) continue
            const line = arrow.querySelector<SVGPathElement>('[data-projections-edge="line"]')
            const matrix = line?.getScreenCTM()
            if (!line || !matrix) continue
            for (let at = 0; at <= line.getTotalLength(); at += 1) {
              const point = line.getPointAtLength(at).matrixTransform(matrix)
              if (inside(point.x, point.y)) {
                problems.push(`${key} covers ${arrow.dataset.edgeKey}`)
                break
              }
            }
          }
          for (const card of cards) {
            const other = card.getBoundingClientRect()
            if (other.left < box.right && box.left < other.right && other.top < box.bottom && box.top < other.bottom) {
              problems.push(`${key} covers ${card.dataset.entityId}`)
            }
          }
        }
        return {pills: pills.length, crowded, problems}
      })
    let pills = 0
    await renderer.scrub(
      Array.from({length: 41}, (_, index) => index / 40),
      async progress => {
        const frame = await covered()
        pills += frame.pills
        expect(frame.problems, `at ${progress}`).toEqual([])
        if (progress === 0 || progress === 1) expect(frame.crowded, `crowded at rest, at ${progress}`).toBe(0)
      },
    )
    expect(pills).toBeGreaterThan(0)
  })
}

test("one arrow labelled for two relationships keeps each one's identity, and offers each to inspect", async ({page}) => {
  // The front end both references and waits for the API (both become conditional), and the API references and waits
  // for its database: each pair is one arrow with one label.
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('aspire-frontend-before'),
    after: fixture('aspire-frontend-after'),
    progress: 1,
  })
  await expect(renderer.frame.locator('[data-edge-label-of]')).toHaveCount(2)
  const label = renderer.frame.locator('[data-edge-label-of]').first()
  const key = await label.getAttribute('data-edge-label-of')
  const arrow = renderer.frame.locator(`.graph-link[data-edge-key="${key}"]`)
  const member = renderer.frame.locator(`.graph-link[data-merged-into="${key}"]`)
  // The other relationship keeps its own element on the arrow, for its selection, hover and annotations.
  await expect(member).toHaveCount(1)
  const ids = [await arrow.getAttribute('data-entity-id'), await member.getAttribute('data-entity-id')]
  expect(new Set(ids).size).toBe(2)
  // The label is decoration: the pointer reaches the arrow under it.
  await expect(renderer.frame.locator('.pk-edge-labels')).toHaveCSS('pointer-events', 'none')
  // Inspecting the arrow offers each relationship, and choosing one selects it.
  // A click on the pill's words, away from the line under its middle, reaches the arrow.
  const pill = await label.boundingBox()
  if (!pill) throw new Error('The pill has no box')
  await page.mouse.click(pill.x + pill.width * 0.9, pill.y + pill.height / 2)
  // Opening the list selects nothing until a relationship is chosen from it.
  expect((await renderer.state()).selection ?? null).toBeNull()
  const picker = renderer.frame.getByRole('list', {name: 'Relationships drawn as one arrow'})
  await expect(picker.getByRole('button')).toHaveCount(2)
  // The arrow activated again closes its list without choosing, and once more opens it. The strip takes room only
  // while it lists them, so the drawing may move: each click is where the pill is now.
  const clickPill = async () => {
    const box = await label.boundingBox()
    if (!box) throw new Error('The pill has no box')
    await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2)
  }
  await clickPill()
  await expect(picker).toHaveCount(0)
  expect((await renderer.state()).selection ?? null).toBeNull()
  await clickPill()
  await expect(picker.getByRole('button')).toHaveCount(2)
  // Opened, the list has the focus on its first choice; chosen, the focus goes back to the arrow.
  await expect(picker.getByRole('button').first()).toBeFocused()
  await picker.getByRole('button').nth(1).click()
  await expect(arrow.locator('.edge-hit')).toBeFocused()
  await expect.poll(async () => (await renderer.state()).selection).toBe(ids[1])
  await expect(picker).toHaveCount(0)
  // A filter matching only the relationship the arrow draws under it keeps the arrow, and its pill, at full strength.
  const [, memberId] = ids
  if (!memberId) throw new Error('The member has no ID')
  await renderer.filter({query: '', changesOnly: false, ids: [memberId], scope: null})
  await expect(arrow).not.toHaveAttribute('data-projections-filtered')
  await expect(label).not.toHaveAttribute('data-projections-filtered')
  // Matching neither, both recede together.
  await renderer.filter({query: '', changesOnly: false, ids: ['nothing'], scope: null})
  await expect(arrow).toHaveAttribute('data-projections-filtered')
  await expect(label).toHaveAttribute('data-projections-filtered')
})

test("a merged arrow's words take their change hue in their step as it plays, and are muted at the ends", async ({page}) => {
  // Both of the front end's relationships to the API become conditional (modified), in one step.
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('aspire-frontend-before'),
    after: fixture('aspire-frontend-after'),
    progress: 0,
  })
  const key = 'references:src%2FTodo.AppHost%3Awebfrontend:src%2FTodo.AppHost%3Awebapi'
  const words = renderer.frame.locator(`[data-edge-label-of="${key}"] tspan:not(.pk-edge-label-muted)`)
  const hued = new Set<number>()
  await renderer.scrub(
    Array.from({length: 21}, (_, index) => index / 20),
    async progress => {
      const fills = await words.evaluateAll(spans => spans.map(span => span.getAttribute('style') ?? ''))
      if (fills.some(fill => fill.includes('color-mix'))) hued.add(progress)
    },
  )
  expect(hued.size).toBeGreaterThan(0)
  expect(hued.has(0) || hued.has(1), 'the ends are neutral').toBe(false)
  // With highlighting off, the words stay muted throughout.
  await renderer.seek(0.7, {highlighting: 'off'})
  expect(await words.evaluateAll(spans => spans.filter(span => (span.getAttribute('style') ?? '').includes('color-mix')).length)).toBe(0)
})

test("another arrow's list takes the focus, and a list whose arrow stops drawing more than one relationship stays closed", async ({
  page,
}) => {
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('aspire-frontend-before'),
    after: fixture('aspire-frontend-after'),
    progress: 1,
  })
  const labels = renderer.frame.locator('[data-edge-label-of]')
  await expect(labels).toHaveCount(2)
  const picker = renderer.frame.getByRole('list', {name: 'Relationships drawn as one arrow'})
  const clickPill = async (index: number) => {
    const box = await labels.nth(index).boundingBox()
    if (!box) throw new Error('The pill has no box')
    await page.mouse.click(box.x + box.width * 0.9, box.y + box.height / 2)
  }
  await clickPill(0)
  await expect(picker.getByRole('button').first()).toBeFocused()
  const first = await picker.getByRole('button').first().textContent()
  // Straight from one list to another arrow's: its first choice has the focus.
  await clickPill(1)
  await expect(picker.getByRole('button').first()).not.toHaveText(first ?? '')
  await expect(picker.getByRole('button').first()).toBeFocused()
  // Drawing one kind, no arrow draws two relationships: the list closes, and stays closed when both kinds return. The
  // host's control keeps the focus: closing it, the drawing takes nothing back.
  await page.evaluate(() => {
    const control = document.createElement('button')
    control.id = 'host-relationships'
    control.textContent = 'Relationships'
    document.body.append(control)
    control.focus()
  })
  await renderer.setOptions({relationships: 'references'})
  await expect(picker).toHaveCount(0)
  await expect(page.locator('#host-relationships')).toBeFocused()
  await renderer.setOptions({relationships: 'all'})
  await expect(labels).toHaveCount(2)
  await expect(picker).toHaveCount(0)
})

test('module containment is a boundary around its resources, not arrows', async ({page}) => {
  const {before, after} = architectureModules()
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 0})
  await renderer.scrub([0, 0.25, 0.5, 0.75, 1], async () => {
    const outside = await renderer.frame.locator('.pk').evaluate(root => {
      const group = root.querySelector('.graph-group .node-surface')!.getBoundingClientRect()
      return [...root.querySelectorAll<SVGGElement>('.graph-node:not(.graph-group)')]
        .filter(node => Number(node.getAttribute('opacity')) > 0.01)
        .filter(node => {
          const box = node.querySelector('.node-surface')!.getBoundingClientRect()
          return box.left < group.left - 1 || box.right > group.right + 1 || box.top < group.top - 1 || box.bottom > group.bottom + 1
        })
        .map(node => node.dataset.entityId)
    })
    expect(outside).toEqual([])
    await expect(renderer.frame.locator('.graph-link[data-from="root"]')).toHaveCount(0)
  })
  // The host's summary bar counts the components by kind; containment and the module that is only a boundary round
  // them are no figures. No legend lists them.
  await expect
    .poll(async () => ((await renderer.state()).summary ?? []).map(item => (item.type === 'fact' ? item.id : item.kind)))
    .toEqual(['resource', 'references'])
  expect((await renderer.state()).legend?.items ?? []).toEqual([])
  await expect(renderer.frame.getByRole('list', {name: 'Component kinds'})).toHaveCount(0)
})

test("a template's includes and replaces are counted as written: only the dependency graph says product targets", async ({page}) => {
  const template = (id: string) => ({id, kind: 'template', label: id})
  const relate = (kind: string, from: string, to: string) => ({id: `${kind}:${from}:${to}`, kind, from, to})
  const document = schemaExtraction(
    'architecture/v0',
    [template('owners'), template('vets'), template('layout')],
    [
      relate('includes', 'owners', 'layout'),
      relate('includes', 'vets', 'layout'),
      relate('renders', 'owners', 'vets'),
      relate('replaces', 'vets', 'owners'),
    ],
  )
  const counted = async (renderer: string) => {
    const opened = await openRenderer(page, {renderer, extraction: document})
    await expect.poll(async () => ((await opened.state()).summary ?? []).length).toBeGreaterThan(0)
    return ((await opened.state()).summary ?? []).map(item => (item.type === 'fact' ? item.id : [item.kind, item.noun?.plural ?? null]))
  }
  expect(await counted('architecture')).toEqual([
    ['template', null],
    ['includes', null],
    ['renders', null],
    ['replaces', null],
  ])
  expect((await counted('dependencies')).slice(1)).toEqual([
    ['includes', 'product targets'],
    ['renders', null],
    ['replaces', 'replaced projects'],
  ])
})

test('precedes, waits-for and resolved are said in their words only by the renderer whose extraction gives them one', async ({page}) => {
  const entity = (id: string, kind: string) => ({id, kind, label: id})
  const relate = (kind: string, from: string, to: string) => ({id: `${kind}:${from}:${to}`, kind, from, to})
  const entities = [entity('build', 'job'), entity('test', 'job'), entity('apphost', 'app-host')]
  const document = schemaExtraction('graph/v0', entities, [
    relate('precedes', 'build', 'test'),
    relate('waits-for', 'test', 'build'),
    relate('resolved', 'apphost', 'build'),
  ])
  const relationships = async (renderer: string) => {
    const opened = await openRenderer(page, {renderer, extraction: document})
    await expect.poll(async () => ((await opened.state()).summary ?? []).length).toBeGreaterThan(0)
    const items = (await opened.state()).summary ?? []
    return Object.fromEntries(
      items.flatMap(item => (item.type !== 'fact' && item.collection === 'relationships' ? [[item.kind, item.noun?.plural ?? null]] : [])),
    )
  }
  expect(await relationships('graph')).toEqual({precedes: null, 'waits-for': null, resolved: null})
  expect(await relationships('dag')).toEqual({precedes: 'dependencies', 'waits-for': null, resolved: null})
  // The document has an AppHost, so the architecture graph reads it as an Aspire app model.
  expect(await relationships('architecture')).toEqual({precedes: null, 'waits-for': 'start-up dependencies', resolved: null})
})

test('component and module names are monospace identifiers; kinds stay sans', async ({page}) => {
  const {before, after} = architectureModules()
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 1})
  const measured = await renderer.measure<{count: number; proportional: string[]}>('identifiers')
  expect(measured.count).toBeGreaterThanOrEqual(after.entities.length)
  expect(measured.proportional).toEqual([])
  const group = renderer.frame.locator('.graph-group .node-label')
  // The boundary reads "kind: name": only the name is an identifier.
  await expect(group).not.toHaveAttribute('data-projections-identifier')
  await expect(group.locator('tspan[data-projections-identifier]')).toHaveText('platform')
  const families = await renderer.frame.locator('svg.graph').evaluate(svg => ({
    kind: getComputedStyle(svg.querySelector('.graph-group .node-label')!).fontFamily,
    name: getComputedStyle(svg.querySelector('.graph-group .node-label tspan')!).fontFamily,
    nodeKind: getComputedStyle(svg.querySelector('.graph-node:not(.graph-group) .node-kind')!).fontFamily,
    nodeName: getComputedStyle(svg.querySelector('.graph-node:not(.graph-group) .node-label')!).fontFamily,
  }))
  expect(families.name).toBe(families.nodeName)
  expect(families.kind).toBe(families.nodeKind)
  expect(families.kind).not.toBe(families.name)
})

/** `extraction` with an unchanged module more, its consumers notified by an event the extraction has. */
function withModule(extraction: Extraction, module: string): Extraction {
  const consumers = ['EventConsumer', 'CacheConsumer'].map(consumer => `consumer:${module}.${consumer}`)
  return {
    ...extraction,
    entities: [
      ...extraction.entities,
      {id: `module:${module}`, kind: 'module', label: module},
      ...consumers.map(id => ({id, kind: 'consumer', label: id.slice(id.lastIndexOf('.') + 1)})),
    ],
    relationships: [
      ...extraction.relationships,
      ...consumers.flatMap(id => [
        {id: `contains:module:${module}->${id}`, kind: 'contains', from: `module:${module}`, to: id},
        {id: `notifies:event:OrderPlaced->${id}`, kind: 'notifies', from: 'event:OrderPlaced', to: id},
      ]),
    ],
  }
}

test("a boundary is as wide as its long heading, and its compact cards' long names wrap before they are cut", async ({page}) => {
  // A dotted name longer than the one card its boundary holds, and modules collapsed into compact cards named for them,
  // one a Go package path whose last segment is wider than a compact card's line.
  const goPackage = 'storefront/internal/recommendationsearchassistantconsumers'
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: withModule(fixture('long-module-names-before'), goPackage),
    after: withModule(fixture('long-module-names-after'), goPackage),
    comparisonMode: 'diff',
  })
  const fit = await renderer.frame.locator('svg.graph').evaluate(svg =>
    [...svg.querySelectorAll<SVGGElement>('.pk-group-label')].map(label => {
      const outline = svg.querySelector(`.graph-group[data-entity-id="${CSS.escape(label.dataset.labelOf ?? '')}"] .node-surface`)
      const heading = label.querySelector(':scope > text.node-label')
      // A heading with no boundary or text to measure is as far out as can be.
      if (!outline || !heading) return {id: label.dataset.labelOf, overrun: Number.POSITIVE_INFINITY}
      const overrun = heading.getBoundingClientRect().right - outline.getBoundingClientRect().right
      return {id: label.dataset.labelOf, overrun: Math.max(0, Math.round(overrun))}
    }),
  )
  expect(fit.map(({id}) => id)).toContain('module:Storefront.Plugin.Recommendations.SearchAssistant')
  expect(fit.filter(({overrun}) => overrun > 0)).toEqual([])
  const compact = await renderer.frame
    .locator('.graph-node.pk-compact .node-compact-label')
    .evaluateAll(labels => labels.map(label => [...label.querySelectorAll('tspan')].map(line => line.textContent)))
  // Dotted and hyphenated names alike break after a separator, whole, rather than being cut on one line.
  expect(compact).toContainEqual(['Storefront.Plugin.Widgets.', 'CustomerReviewsCarousel'])
  expect(compact).toContainEqual(['storefront-docker-compose-', 'service-connections'])
  // A segment wider than a line is cut with an ellipsis where its line ends, never broken inside onto the next.
  expect(compact.find(lines => lines[0] === 'storefront/internal/')?.at(-1)).toMatch(/^recommendation\w+…$/u)
  expect(await renderer.measure<unknown[]>('textCuts')).toEqual([])
  expect(await renderer.measure<unknown[]>('textBreaks')).toEqual([])
})

test("a relationship crosses a boundary's outline but passes behind its heading", async ({page}) => {
  // go-request-flows's goldens: calls into the cache, store and weather packages enter through their headings.
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('go-request-flows-before'),
    after: fixture('go-request-flows-after'),
    progress: 0,
  })
  // In every frame: each heading moves and fades with its boundary, and some relationship crossing a heading is painted
  // after the boundary's outline and before the heading, which comes before the cards.
  const frames: {crossed: number; misplaced: string[]; unordered: string[]}[] = []
  await renderer.scrub([0, 0.25, 0.5, 0.75, 1], async () => {
    frames.push(
      await renderer.frame.locator('svg.graph').evaluate(svg => {
        const after = (a: Element, b: Element) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_PRECEDING) !== 0
        const firstCard = svg.querySelector('.graph-node:not(.graph-group)')
        let crossed = 0
        const misplaced: string[] = [],
          unordered: string[] = []
        for (const label of svg.querySelectorAll<SVGGElement>('.pk-group-label')) {
          const id = label.dataset.labelOf ?? ''
          const group = svg.querySelector(`.graph-group[data-entity-id="${CSS.escape(id)}"]`)
          const shown = label.querySelector(':scope > text.node-label')
          const hit = group?.querySelector('.pk-group-heading-hit text.node-label')
          const outline = group?.querySelector('.node-surface')
          if (!group || !shown || !hit || !outline || !firstCard) {
            misplaced.push(id)
            continue
          }
          if (
            label.getAttribute('opacity') !== group.getAttribute('opacity') ||
            shown.getAttribute('x') !== hit.getAttribute('x') ||
            shown.getAttribute('y') !== hit.getAttribute('y')
          ) {
            misplaced.push(id)
          }
          const box = shown.getBoundingClientRect()
          for (const edge of svg.querySelectorAll<SVGPathElement>('.graph-link path.graph-edge')) {
            const matrix = edge.getScreenCTM() ?? new DOMMatrix()
            const crosses = Array.from({length: Math.ceil(edge.getTotalLength())}, (_, at) =>
              edge.getPointAtLength(at).matrixTransform(matrix),
            ).some(point => point.x > box.left && point.x < box.right && point.y > box.top && point.y < box.bottom)
            if (!crosses) continue
            crossed++
            if (!after(edge, outline) || !after(shown, edge) || !after(firstCard, shown)) unordered.push(id)
          }
        }
        return {crossed, misplaced, unordered}
      }),
    )
  })
  for (const frame of frames) {
    expect(frame.crossed).toBeGreaterThan(0)
    expect(frame.misplaced).toEqual([])
    expect(frame.unordered).toEqual([])
  }
  // The heading stands on a halo of its boundary's ground, and the unseen heading under it still selects the boundary.
  const cache = 'package:example.com/shop/internal/cache'
  const label = renderer.frame.locator(`.pk-group-label[data-label-of="${cache}"]`)
  await expect(label.locator('.pk-group-halo-shape text.node-label')).toHaveAttribute('stroke-width', /^[1-9]/u)
  // Measured in the frame: WebKit's driver places an element drawn at zero opacity elsewhere.
  const heading = await renderer.frame
    .locator(`.graph-group[data-entity-id="${cache}"] .pk-group-heading-hit .node-label`)
    .evaluate(text => {
      const {x, y, height} = text.getBoundingClientRect()
      return {x, y, height}
    })
  const frame = await renderer.iframe.boundingBox()
  if (!frame) throw new Error('The frame has no box')
  await page.mouse.click(frame.x + heading.x + 3, frame.y + heading.y + heading.height / 2)
  await expect.poll(async () => (await renderer.state()).selection).toBe(cache)
  // The host's filter recedes the heading with its boundary.
  await renderer.filter({query: '', changesOnly: false, ids: ['nothing'], scope: null})
  await expect(label).toHaveAttribute('data-projections-filtered')
})

test("a changed boundary's tint under its heading is the tint it draws, as it plays and under the host's filter", async ({page}) => {
  // go-request-flows's goldens, with the cache package's own data changed: it is modified, holding no change, so it is
  // tinted, and calls into it cross its heading.
  const cache = 'package:example.com/shop/internal/cache'
  const after = fixture('go-request-flows-after')
  const modified = {
    ...after,
    entities: after.entities.map(entity => (entity.id === cache ? {...entity, data: {...entity.data, version: 'v2'}} : entity)),
  }
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('go-request-flows-before'),
    after: modified,
    progress: 0,
  })
  // The tint's opacity under the heading, and the boundary's (its emphasis, as faded or receded as the boundary is).
  const tints = () =>
    renderer.frame.locator('svg.graph').evaluate((svg, id) => {
      const group = svg.querySelector(`.graph-group[data-entity-id="${CSS.escape(id)}"]`)
      const fill = group?.querySelector('.node-emphasis')
      const ground = svg.querySelector(`.pk-group-label[data-label-of="${CSS.escape(id)}"] .pk-group-halo[data-ground-of]`)
      const opacity = (element: Element | null | undefined) => (element ? Number(getComputedStyle(element).opacity) : 0)
      return {heading: opacity(ground), boundary: opacity(fill) * opacity(group)}
    }, cache)
  const seen: {progress: number; heading: number; boundary: number}[] = []
  await renderer.scrub(
    Array.from({length: 21}, (_, index) => index / 20),
    async progress => {
      seen.push({progress, ...(await tints())})
    },
  )
  // Seen at its most emphasized, then receded by the filter.
  const strongest = seen.reduce((best, frame) => (frame.boundary > best.boundary ? frame : best))
  expect(strongest.boundary).toBeGreaterThan(0)
  await renderer.seek(strongest.progress)
  await renderer.filter({query: '', changesOnly: false, ids: ['nothing'], scope: null})
  await expect(renderer.frame.locator(`.pk-group-halo[data-ground-of="${cache}"]`)).toHaveAttribute('data-projections-filtered')
  const filtered = await tints()
  expect(filtered.boundary).toBeGreaterThan(0)
  expect(filtered.boundary).toBeLessThan(strongest.boundary)
  seen.push({progress: strongest.progress, ...filtered})
  for (const {heading, boundary} of seen) expect(heading).toBeCloseTo(boundary, 3)
})

/** A capture's pixels, RGBA, decoded in the page. */
async function pixelsOf(page: Page, png: Buffer): Promise<number[]> {
  return page.evaluate(async source => {
    const image = new Image()
    image.src = `data:image/png;base64,${source}`
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')
    if (!context) throw new Error('No 2D canvas')
    context.drawImage(image, 0, 0)
    return [...context.getImageData(0, 0, image.width, image.height).data]
  }, png.toString('base64'))
}

/** How far apart two captures' colors are at each pixel: the largest difference of a channel, out of 255. */
const channelGap = (a: readonly number[], b: readonly number[]) =>
  Array.from({length: a.length / 4}, (_, at) =>
    Math.max(...[0, 1, 2].map(channel => Math.abs((a[at * 4 + channel] ?? 0) - (b[at * 4 + channel] ?? 0)))),
  )

/** Anti-aliasing's play between two captures of one color, out of 255. */
const antialiasing = 8
/** How far from the ground a relationship's shaft is painted, out of 255, to count as showing. */
const shaftContrast = 24
/** The paint a halo's shape is captured in (`haloCaptures`), to tell where it covers whole. */
const shapePaint = [255, 0, 255]

/**
 * A boundary's heading region, scrolled into view and captured in pieces, its outline, its tint's edge and the stage's
 * dot grid (a texture the halo's flat ground covers) left out: the ground (no relationships, no headings), the halo
 * alone, the relationships with no headings, the heading's halo over them (its words left out), the same at full
 * opacity, and the halo's shape in `shapePaint`.
 */
async function haloCaptures(page: Page, renderer: Awaited<ReturnType<typeof openRenderer>>, id: string) {
  const box = await renderer.frame.locator(`.graph-group[data-entity-id="${id}"] .pk-group-heading-hit`).evaluate(heading => {
    // On a phone's narrow view the heading may start out of sight.
    heading.scrollIntoView({block: 'center', inline: 'center'})
    const {x, y, width, height} = heading.getBoundingClientRect()
    return {x, y, width, height}
  })
  const frame = await renderer.iframe.boundingBox()
  if (!frame) throw new Error('The frame has no box')
  const margin = 12
  const clip = {x: frame.x + box.x - margin, y: frame.y + box.y - margin, width: box.width + 2 * margin, height: box.height + 2 * margin}
  const words = `.pk-group-label[data-label-of="${id}"] > :not(defs):not(.pk-group-halo)`
  const capture = async (css: string) => {
    await renderer.frame.locator('body').evaluate((body, rules) => {
      const style = document.getElementById('halo-capture') ?? document.head.appendChild(document.createElement('style'))
      style.id = 'halo-capture'
      style.textContent = `.graph-group :is(.node-surface, .node-emphasis) { stroke: transparent !important } .pk-dot-grid { background-image: none !important } ${rules}`
    }, css)
    const pixels = await pixelsOf(page, await page.screenshot({clip, scale: 'css', animations: 'disabled'}))
    await renderer.frame.locator('#halo-capture').evaluate(style => style.remove())
    return pixels
  }
  const lines = '.graph-link, .pk-edge-labels'
  return {
    width: Math.round(clip.width),
    ground: await capture(`${lines}, .pk-group-labels { display: none }`),
    halo: await capture(`${lines}, ${words} { display: none }`),
    crossing: await capture('.pk-group-labels { display: none }'),
    over: await capture(`${words} { display: none }`),
    opaque: await capture(`${words} { display: none } .pk-group-label { opacity: 1 !important }`),
    shape: await capture(
      `${lines}, ${words} { display: none } .pk-group-label { opacity: 1 !important } .pk-group-halo { fill: rgb(${shapePaint.join(' ')}) !important; opacity: 1 !important }`,
    ),
  }
}

for (const colorMode of ['light', 'dark'] as const) {
  test(`a heading's halo is its boundary's ground in ${colorMode}, and a relationship shows on either side of it`, async ({page}) => {
    // go-request-flows's goldens, the cache package modified so that it is tinted, as in the test above.
    const cache = 'package:example.com/shop/internal/cache'
    const after = fixture('go-request-flows-after')
    const modified = {
      ...after,
      entities: after.entities.map(entity => (entity.id === cache ? {...entity, data: {...entity.data, version: 'v2'}} : entity)),
    }
    const renderer = await openRenderer(page, {
      renderer: 'architecture',
      before: fixture('go-request-flows-before'),
      after: modified,
      progress: 0,
      colorMode,
    })
    const tinted: {progress: number; tint: number}[] = []
    await renderer.scrub(
      Array.from({length: 21}, (_, index) => index / 20),
      async progress => {
        const tint = await renderer.frame.locator('svg.graph').evaluate((svg, id) => {
          const fill = svg.querySelector(`.graph-group[data-entity-id="${CSS.escape(id)}"] .node-emphasis`)
          return fill ? Number(getComputedStyle(fill).opacity) : 0
        }, cache)
        tinted.push({progress, tint})
      },
    )
    await renderer.seek(tinted.reduce((best, frame) => (frame.tint > best.tint ? frame : best)).progress)
    const {width, ground, halo, crossing, over, shape} = await haloCaptures(page, renderer, cache)
    // The halo alone can't be told from the ground: a translucent tint is laid once, not twice where strokes overlap.
    expect(Math.max(...channelGap(halo, ground))).toBeLessThanOrEqual(antialiasing)
    const shown = channelGap(crossing, ground)
    const covered = channelGap(shape, Array.from({length: shape.length / 4}, () => [...shapePaint, 255]).flat()).map(off => off === 0)
    const rows = covered.flatMap((whole, at) => (whole ? [Math.floor(at / width)] : []))
    // Where the halo covers whole, a crossing relationship is hidden; above and below it, the relationship shows.
    const under = shown.flatMap((off, at) => (covered[at] && off > shaftContrast ? [at] : []))
    expect(under.length).toBeGreaterThan(0)
    const hidden = channelGap(over, ground)
    expect(Math.max(...under.map(at => hidden[at] ?? 0))).toBeLessThanOrEqual(antialiasing)
    const showing = (side: (row: number) => boolean) => shown.some((off, at) => off > shaftContrast && side(Math.floor(at / width)))
    expect(showing(row => row < Math.min(...rows))).toBe(true)
    expect(showing(row => row > Math.max(...rows))).toBe(true)
  })
}

test("a fading heading's halo lets the relationship under it show through as much as it fades", async ({page}) => {
  // go-request-flows's goldens: the payments package arrives, and a call into it crosses its heading as it fades in.
  const payments = 'package:example.com/shop/internal/payments'
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('go-request-flows-before'),
    after: fixture('go-request-flows-after'),
    progress: 0.55,
  })
  const opacity = Number(await renderer.frame.locator(`.pk-group-label[data-label-of="${payments}"]`).getAttribute('opacity'))
  expect(opacity).toBeGreaterThan(0.1)
  expect(opacity).toBeLessThan(0.9)
  const {crossing, over, opaque, ground, shape} = await haloCaptures(page, renderer, payments)
  // Each pixel is the halo, as opaque, at the heading's opacity over what it covers: the halo fades as one.
  const expected = opaque.map((value, at) => Math.round(opacity * value + (1 - opacity) * (crossing[at] ?? 0)))
  expect(Math.max(...channelGap(over, expected))).toBeLessThanOrEqual(antialiasing)
  // So the shaft shows through where the halo covers it whole.
  const covered = channelGap(shape, Array.from({length: shape.length / 4}, () => [...shapePaint, 255]).flat()).map(off => off === 0)
  const shown = channelGap(crossing, ground)
  const through = channelGap(over, opaque)
  expect(shown.some((off, at) => covered[at] && off > shaftContrast && (through[at] ?? 0) > antialiasing)).toBe(true)
})

test('a namespace emptied by removals stays a boundary in every frame, never a card', async ({page}) => {
  const {before, after} = emptiedBoundaries()
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 0})
  const cards: string[] = []
  await renderer.scrub(
    Array.from({length: 51}, (_, index) => index / 50),
    async () => {
      cards.push(
        ...(await renderer.frame
          .locator('.graph-node:not(.graph-group)[data-entity-id^="ns:"]')
          .evaluateAll(nodes => nodes.map(node => (node as SVGGElement).dataset.entityId ?? ''))),
      )
    },
  )
  expect(cards).toEqual([])
  await expect(renderer.frame.locator('.graph-group[data-entity-id="ns:accounts"]')).toHaveCount(1)
})

test('a definition can show a data field as badges, color cards by a field and relationships by kind, with a legend', async ({page}) => {
  const {before, after} = capabilityUnits()
  const options = {badges: '/data/capabilities', colorBy: '/data/scope', relationshipColors: true}
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 1, options})
  const worker = renderer.frame.locator('[data-entity-id="unit:worker"]')
  await expect(worker.locator('.node-badge-text')).toHaveText(['process', 'network'])
  await expect(worker.locator('.node-accent')).toHaveCount(1)
  await expect(worker).toHaveAttribute('aria-label', /scope: internal, process, network/u)
  // Badges are identifiers, in the monospace font.
  await expect(worker.locator('.node-badge-text').first()).toHaveAttribute('data-projections-identifier', '')
  await expect
    .poll(async () => (await renderer.state()).legend)
    .toMatchObject({
      title: 'scope',
      items: [
        {label: 'internal'},
        {label: 'public'},
        {label: 'calls', shape: 'line'},
        {label: 'reads', shape: 'line'},
        {label: 'spawns', shape: 'line'},
      ],
    })
  // Each relationship kind is drawn in its legend color while its change isn't emphasized.
  const strokes = await renderer.frame
    .locator('.graph-link .graph-edge')
    .evaluateAll(paths => [...new Set(paths.map(path => (path as SVGPathElement).style.stroke))])
  expect(strokes.length).toBe(3)
  // At the endpoints nothing is marked as a change, badges included.
  for (const progress of [0, 1]) {
    await renderer.seek(progress)
    await expect(renderer.frame.locator('[data-change], .node-badge.added, .node-badge.removed, .pk-svg-was, .pk-svg-now')).toHaveCount(0)
  }
})

test('in the diff a modified card lists its changed data fields and marks the badges it gained', async ({page}) => {
  const {before, after} = capabilityUnits()
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before,
    after,
    comparisonMode: 'diff',
    options: {badges: '/data/capabilities'},
  })
  const worker = renderer.frame.locator('[data-entity-id="unit:worker"]')
  // The badges mark their own change, so the list has the rest.
  await expect(worker.locator('.node-field-key')).toHaveText(['sessionScoped'])
  // A field only After has is added: its one value, marked new, never `null → true`.
  await expect(worker.locator('.node-field-value').last()).toHaveText('true')
  await expect(worker.locator('.node-field-value').last().locator('.pk-svg-now')).toHaveText('true')
  await expect(worker.locator('.node-badge.added .node-badge-text')).toHaveText(['network'])
  await expect(worker.locator('.node-badge:not(.added):not(.removed) .node-badge-text')).toHaveText(['process'])
  // An unchanged card lists nothing.
  await expect(renderer.frame.locator('[data-entity-id="unit:server"] .node-field-key')).toHaveCount(0)
})

test('a large architecture collapses unchanged boundaries, and its diff asked for its changes opens on every one', async ({page}) => {
  const [before, after] = [fixture('large-architecture-before'), fixture('large-architecture-after')]
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before,
    after,
    comparisonMode: 'diff',
    height: 650,
    focus: {on: 'changes'},
  })
  const frame = renderer.frame
  // Unchanged boundaries are summary cards; billing, where everything changed, is open.
  const extractors = frame.locator('[data-graph-synthetic="boundary:extractors"]')
  await expect(extractors).toHaveCount(1)
  await expect(frame.getByRole('button', {name: 'Show 30 components of extractors'})).toHaveCount(1)
  // Joined links name the boundary, not the summary card's ID.
  await expect(frame.getByRole('button', {name: /^Inspect relationship extractors → sdk/u})).toHaveCount(1)
  await expect(frame.locator('[data-entity-id="extractors/extractor-01"]')).toHaveCount(0)
  // Collapsed into compact cards, the changes fit the view, so the diff asked for them (`--focus changes`) opens with
  // every one in view: at full width, the whole drawing fits at the text floor; on a phone, the changed region does.
  const measured = await renderer.measure<{canvases: {zoom: number; changes: {count: number; inView: number}}[]}>('opening')
  const changes = measured.canvases[0]?.changes
  expect(changes?.count ?? 0).toBeGreaterThan(0)
  expect(changes?.inView).toBe(changes?.count)
  // No changed card is cut by the frame's edges.
  const cut = await frame.locator('[data-projections-scroll="graph"]').evaluate(scroller => {
    const view = scroller.getBoundingClientRect()
    return [...scroller.querySelectorAll('g.graph-node:not(.graph-group)[data-change]:not([data-change="unchanged"]) > rect.node-surface')]
      .map(card => card.getBoundingClientRect())
      .filter(card =>
        [
          [card.left, card.right, view.left],
          [card.left, card.right, view.right],
          [card.top, card.bottom, view.top],
          [card.top, card.bottom, view.bottom],
        ].some(([low, high, edge]) => low! < edge! - 1 && edge! + 1 < high!),
      ).length
  })
  expect(cut).toBe(0)
  // Activating a summary card opens its boundary, with a card to collapse it again.
  await frame.getByRole('button', {name: 'Show 30 components of extractors'}).click()
  await expect(frame.locator('[data-entity-id="extractors/extractor-01"]')).toHaveCount(1)
  await expect(frame.getByRole('button', {name: 'Collapse 30 components of extractors'})).toHaveCount(1)
})

test('expanding a boundary keeps the activated card where it was and the zoom as it was; selecting moves nothing', async ({page}) => {
  const [before, after] = [fixture('large-architecture-before'), fixture('large-architecture-after')]
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff', height: 650})
  const frame = renderer.frame
  const scroller = frame.locator('[data-projections-scroll="graph"]')
  const scale = async () => Number(await frame.locator('svg.graph').getAttribute('data-scale'))
  const corner = async (surface: ReturnType<typeof frame.locator>) => {
    const box = (await surface.boundingBox())!
    return {x: box.x, y: box.y}
  }
  const view = async () => scroller.evaluate(element => ({left: element.scrollLeft, top: element.scrollTop}))
  // Selecting a card already in view moves nothing.
  const opened = {scale: await scale(), view: await view()}
  // Dispatched, so that the test itself doesn't scroll a card into view.
  const card = frame.locator('g.graph-node[data-entity-id^="billing/"]').first()
  await card.dispatchEvent('click')
  await expect(card).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(view).toEqual(opened.view)
  expect(await scale()).toBe(opened.scale)
  // The summary card is replaced by its boundary, whose top left corner is where the card's was, at the same scale.
  const summary = frame.locator('[data-graph-synthetic="boundary:extractors"] > rect.node-surface')
  const was = await corner(summary)
  await frame.getByRole('button', {name: 'Show 30 components of extractors'}).dispatchEvent('click')
  const boundary = frame.locator('[data-entity-id="extractors"] > rect.node-surface')
  await expect(boundary).toHaveCount(1)
  await expect(frame.locator('[data-entity-id="extractors/extractor-01"]')).toHaveCount(1)
  // Once the cards have moved there.
  await expect
    .poll(async () => {
      const now = await corner(boundary)
      return Math.max(Math.abs(now.x - was.x), Math.abs(now.y - was.y))
    })
    .toBeLessThan(3)
  expect(Math.abs((await scale()) - opened.scale)).toBeLessThan(1e-3)
})

test('a summary card shows it expands, and a double click expands it once without selecting text', async ({page}) => {
  const [before, after] = [fixture('large-architecture-before'), fixture('large-architecture-after')]
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff', height: 650})
  const frame = renderer.frame
  const summary = frame.getByRole('button', {name: 'Show 30 components of extractors'})
  // The card draws an expander.
  await expect(summary.locator('.node-expander [data-icon="expand"]')).toHaveCount(1)
  await summary.dblclick()
  await expect(frame.locator('[data-entity-id="extractors/extractor-01"]')).toHaveCount(1)
  // Its text wasn't selected: cards are controls.
  expect(await frame.locator('body').evaluate(() => document.getSelection()?.toString() ?? '')).toBe('')
  await expect(summary).toHaveCount(0)
  const collapse = frame.getByRole('button', {name: 'Collapse 30 components of extractors'})
  await expect(collapse).toHaveAttribute('aria-expanded', 'true')
  await expect(collapse.locator('.node-expander [data-icon="collapse"]')).toHaveCount(1)
  await expect(collapse).toHaveCSS('user-select', 'none')
  // Enter closes it again from the keyboard.
  await collapse.focus()
  await collapse.press('Enter')
  await expect(frame.locator('[data-entity-id="extractors/extractor-01"]')).toHaveCount(0)
  await expect(summary).toHaveCount(1)
})

test('a definition can give cards a subtitle, size them by a number and add worded labels, in sans', async ({page}) => {
  const {before, after} = capabilityUnits()
  const describe = (extraction: typeof before) => ({
    ...extraction,
    entities: extraction.entities.map(entity =>
      entity.kind === 'unit'
        ? {
            ...entity,
            data: {
              ...entity.data,
              purpose: `Serves the ${entity.label} for every request it gets`,
              lines: entity.label === 'server' ? 9000 : 100,
              checks: ['property tests'],
            },
          }
        : entity,
    ),
  })
  const options = {subtitle: '/data/purpose', sizeBy: '/data/lines', labels: '/data/checks', badges: '/data/capabilities'}
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: describe(before),
    after: describe(after),
    progress: 1,
    options,
  })
  const server = renderer.frame.locator('[data-entity-id="unit:server"]')
  const store = renderer.frame.locator('[data-entity-id="unit:store"]')
  // The subtitle wraps to the card's one width, a line per tspan, each marked part of one wrapped text.
  await expect(server.locator('.node-subtitle')).toContainText(/Serves the\s*server/u)
  const subtitleLines = server.locator('.node-subtitle tspan')
  expect(await subtitleLines.count()).toBeGreaterThan(1)
  expect(await subtitleLines.evaluateAll(lines => lines.map(line => line.getAttribute('data-projections-wrap')))).toEqual(
    Array.from({length: await subtitleLines.count()}, () => 'subtitle'),
  )
  await expect(server.locator('.node-detail')).toHaveText('9K')
  // Every card keeps one width, and the number is its only mark of size: no bar along its top edge.
  const width = async (card: typeof server) => Number(await card.locator('.node-surface').getAttribute('width'))
  expect(await width(server)).toBe(await width(store))
  await expect(renderer.frame.locator('.node-gauge')).toHaveCount(0)
  // Labels are words, in sans; badges are code, in monospace; subtitles are sans.
  await expect(server.locator('.node-badge-text')).toHaveText(['property tests', 'network', 'filesystem'])
  await expect(server.locator('.node-badge-text').first()).not.toHaveAttribute('data-projections-identifier')
  await expect(server.locator('.node-badge-text').nth(1)).toHaveAttribute('data-projections-identifier', '')
  await expect(server.locator('.node-subtitle')).not.toHaveAttribute('data-projections-identifier')
  await expect.poll(async () => (await renderer.state()).legend?.items.at(-1)).toEqual({label: 'Number on each card: lines'})
})

test("a module boundary leads with the module icon unless its data names one: a name it can't draw stays no icon", async ({page}) => {
  const module = (id: string, icon?: string) => ({id, kind: 'module', label: id, ...(icon === undefined ? {} : {data: {icon}})})
  const component = (id: string) => ({id, kind: 'component', label: id})
  const contains = (from: string, to: string) => ({id: `contains:${from}:${to}`, kind: 'contains', from, to})
  const document = schemaExtraction(
    'architecture/v0',
    [module('plain'), module('named', 'terminal'), module('unknown', 'not-an-icon'), component('a'), component('b'), component('c')],
    [contains('plain', 'a'), contains('named', 'b'), contains('unknown', 'c')],
  )
  const renderer = await openRenderer(page, {renderer: 'architecture', extraction: document, options: {icon: '/data/icon'}})
  const icon = (id: string) => renderer.frame.locator(`[data-entity-id="${id}"] .node-icon`).first()
  await expect(icon('plain')).toHaveAttribute('data-card-icon', 'module')
  await expect(icon('named')).toHaveAttribute('data-card-icon', 'terminal')
  await expect(renderer.frame.locator('[data-entity-id="unknown"] .node-icon')).toHaveCount(0)
})

test("a field naming icons draws each before its card's kind, crossfades a changed one and ignores unknown names", async ({page}) => {
  const [before, after] = [fixture('icons-before'), fixture('icons-after')]
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 0, options: {icon: '/data/icon'}})
  const icons = (id: string) => renderer.frame.locator(`[data-entity-id="${id}"] .node-icon`)
  await expect(icons('cli')).toHaveAttribute('data-card-icon', 'terminal')
  // A boundary shows its icon before its heading.
  await expect(icons('product')).toHaveAttribute('data-card-icon', 'package')
  // A name outside the renderer's icons draws nothing, and the summary bar says which cards name one.
  await expect(icons('site')).toHaveCount(0)
  await expect
    .poll(async () => ((await renderer.state()).summary ?? []).find(item => item.type === 'fact' && item.id === 'unknown-icons'))
    .toMatchObject({count: 1, ids: ['site'], icon: 'warning'})
  // The kind line starts after the icon, which sits at the text's left edge.
  const placed = await renderer.frame.locator('[data-entity-id="cli"]').evaluate(card => {
    const icon = card.querySelector('.node-icon')!.getBoundingClientRect()
    const kind = card.querySelector('.node-kind')!.getBoundingClientRect()
    const label = card.querySelector('.node-label')!.getBoundingClientRect()
    return {iconRight: icon.right, kindLeft: kind.left, iconLeft: icon.left, labelLeft: label.left}
  })
  expect(placed.kindLeft).toBeGreaterThan(placed.iconRight)
  expect(Math.abs(placed.iconLeft - placed.labelLeft)).toBeLessThan(3)
  // The engine's changed icon crossfades with its card's step: partway both are drawn, their opacities summing to one.
  const engine = () =>
    icons('engine').evaluateAll(nodes =>
      nodes.map(node => [node.getAttribute('data-card-icon'), Number(node.getAttribute('opacity'))] as const),
    )
  let crossed = false
  await renderer.scrub(
    Array.from({length: 21}, (_, index) => index / 20),
    async () => {
      const drawn = await engine()
      expect(drawn.reduce((sum, [, opacity]) => sum + opacity, 0)).toBeCloseTo(1, 2)
      if (drawn.length === 2) crossed = true
    },
  )
  expect(crossed).toBe(true)
  // At the end only the new icon, whole, in the kind line's muted color: no change emphasis remains on it.
  expect(await engine()).toEqual([['server', 1]])
  const colors = await renderer.frame.locator('[data-entity-id="engine"]').evaluate(card => ({
    icon: getComputedStyle(card.querySelector('.node-icon')!).color,
    kind: getComputedStyle(card.querySelector('.node-kind')!).fill,
  }))
  expect(colors.icon).toBe(colors.kind)
  // The diff shows the After revision's icon.
  const diff = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff', options: {icon: '/data/icon'}})
  await expect(diff.frame.locator('[data-entity-id="engine"] .node-icon')).toHaveAttribute('data-card-icon', 'server')
  await expect(diff.frame.locator('[data-entity-id="worker"] .node-icon')).toHaveAttribute('data-card-icon', 'workflow')
})

test("in a view where nothing can be selected, hovering a card leaves its accent band, and the read-only probe sees a rule that doesn't", async ({
  page,
}) => {
  const {before, after} = capabilityUnits()
  const options = {colorBy: '/data/scope'}
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 1, options, selectable: false})
  const worker = renderer.frame.locator('[data-entity-id="unit:worker"]')
  const rim = worker.locator('.node-accent-rim')
  await expect(rim).toHaveCount(1)
  await worker.hover()
  expect(await rim.evaluate(element => getComputedStyle(element).visibility)).toBe('visible')
  expect(await renderer.measure<string[]>('hoverPaint')).toEqual([])
  // A hover rule that isn't kept to selectable views hides the bands: the probe names a card and what changed.
  await renderer.frame.locator('head').evaluate(head => {
    const style = document.createElement('style')
    style.textContent = '.graph-node:hover .node-accent-rim { visibility: hidden }'
    head.append(style)
  })
  expect((await renderer.measure<string[]>('hoverPaint')).join('\n')).toMatch(
    /graph-node.*node-accent-rim from "\w+ visible .* to "\w+ hidden /u,
  )
})

test('an Aspire resource from an #if branch says when it applies; one from no branch says nothing', async ({page}) => {
  const before = fixture('aspire-branches-before'),
    after = fixture('aspire-branches-after')
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 1})
  const subtitle = (id: string) => renderer.frame.locator(`.graph-node[data-entity-id="${id}"] .node-subtitle`)
  // dbserver no longer shares its name with another branch's, and still says its condition.
  await expect(subtitle('src/AppHost:dbserver [UseSqlServer]')).toHaveText('when UseSqlServer')
  await expect(subtitle('src/AppHost:AppDb [else]')).toHaveText('when !UseSqlServer')
  await expect(subtitle('src/AppHost:web')).toHaveCount(0)
})

test('in the diff, an Aspire card whose condition changed lists it once, not again as when it applies', async ({page}) => {
  const before = fixture('aspire-branches-before'),
    after = fixture('aspire-branches-after')
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff'})
  const card = (id: string) => renderer.frame.locator(`.graph-node[data-entity-id="${id}"]`)
  await expect(card('src/AppHost:dbserver [UseSqlServer]')).toContainText('UseSqlServer')
  await expect(card('src/AppHost:dbserver [UseSqlServer]').locator('.node-subtitle')).toHaveCount(0)
  // A removed resource's condition is listed nowhere else.
  await expect(card('src/AppHost:dbserver [UsePostgreSQL]').locator('.node-subtitle')).toHaveText('when UsePostgreSQL')
})

test('a request flow folds its unchanged entry points by kind, and a fold card opens them in place', async ({page}) => {
  const [before, after] = [fixture('request-flows-reach-before'), fixture('request-flows-reach-after')]
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff', height: 650})
  const frame = renderer.frame
  // The quiet routes are one card; the added route, and the tool that gained a reach, are drawn beside it.
  const routes = frame.getByRole('button', {name: /^Show 40 route/u})
  await expect(routes).toHaveCount(1)
  await expect(frame.locator('[data-entity-id="route:POST /api/exports"]')).toHaveCount(1)
  await expect(frame.locator('[data-entity-id="tool:list_orders_2"]')).toHaveCount(1)
  await expect(frame.locator('[data-entity-id="route:GET /api/carts"]')).toHaveCount(0)
  // The extraction's own boundary entities are cards like any other, never the view's.
  await expect(frame.locator('[data-entity-id="boundary:payments:write"]')).toHaveCount(1)
  await routes.dispatchEvent('click')
  await expect(frame.locator('[data-entity-id="route:GET /api/carts"]')).toHaveCount(1)
  await expect(frame.getByRole('button', {name: /^Hide 40 route/u})).toHaveAttribute('aria-expanded', 'true')
})

test("the reach view lists what each entry point reaches, a comparison's changed ones first and the rest folded", async ({page}) => {
  const [before, after] = [fixture('request-flows-reach-before'), fixture('request-flows-reach-after')]
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, height: 650})
  await expect.poll(async () => (await renderer.state()).controls.map(control => control.id)).toContain('view')
  await renderer.setOptions({view: 'reach'})
  const frame = renderer.frame
  const grids = frame.locator('table.pk-matrix-grid')
  // One grid a kind with a change: the routes and the tools; the background jobs only fold.
  await expect(grids).toHaveCount(2)
  await expect(frame.locator('table.pk-matrix-grid tbody tr')).toHaveCount(2)
  await expect(frame.locator('table.pk-matrix-grid [data-change="added"]')).not.toHaveCount(0)
  // An entry point's heading is the entry point: the host finds it, and selecting it reports it.
  const heading = frame.locator('th [data-entity-id="tool:list_orders_2"]')
  await expect(heading).toHaveCount(1)
  await heading.click()
  await expect.poll(async () => (await renderer.state()).selection).toBe('tool:list_orders_2')
  const unchanged = frame.getByRole('button', {name: 'tool (23) unchanged'})
  await expect(unchanged).toHaveCount(1)
  await unchanged.click()
  await expect(frame.locator('table.pk-matrix-grid tbody tr')).toHaveCount(25)
  // An architecture that says nothing of reach has no reach view to switch to.
  const plain = await openRenderer(page, {
    renderer: 'architecture',
    before: fixture('large-architecture-before'),
    after: fixture('large-architecture-after'),
  })
  await expect.poll(async () => (await plain.state()).controls.map(control => control.id)).not.toContain('view')
})

test("one revision's reach view lists the first dozen entry points of each kind, and folds the rest as more of them", async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'architecture', extraction: fixture('request-flows-reach-after'), height: 650})
  await expect.poll(async () => (await renderer.state()).controls.map(control => control.id)).toContain('view')
  await renderer.setOptions({view: 'reach'})
  const frame = renderer.frame
  const routes = frame.locator('table.pk-matrix-grid[aria-label="What each route reaches"] tbody tr')
  await expect(routes).toHaveCount(12)
  // Six background loops are under the limit: no fold.
  await expect(frame.getByRole('button', {name: /background/u})).toHaveCount(0)
  const more = frame.getByRole('button', {name: '29 more routes'})
  await expect(more).toHaveAttribute('aria-expanded', 'false')
  await more.click()
  await expect(routes).toHaveCount(41)
  await expect(frame.getByRole('button', {name: /^Hide \u2068?29 more routes\u2069?$/u})).toHaveAttribute('aria-expanded', 'true')
})

test('in the diff, a reach that starts to write says both: it called, it writes', async ({page}) => {
  const before = fixture('request-flows-reach-before')
  const after = {
    ...before,
    entities: before.entities.map(entity =>
      entity.id === 'boundary:mail:call' ? {...entity, data: {...entity.data, write: true}} : entity,
    ),
  }
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff', height: 650})
  await expect.poll(async () => (await renderer.state()).controls.map(control => control.id)).toContain('view')
  await renderer.setOptions({view: 'reach'})
  const changed = renderer.frame.locator('table.pk-matrix-grid [data-change="modified"] [data-projections-changed-value]')
  await expect(changed.first()).toContainText('calls')
  await expect(changed.first()).toContainText('writes')
})

test('in the Changes scope, the reach view reads the whole document, so unchanged reaches never read as lost', async ({page}) => {
  // As a pass lists them, the tool's systems in metadata too, by its sinks' names: what a revision whose reaches the
  // scope leaves out would read instead.
  const listed = (document: Extraction): Extraction => {
    const reaches: unknown = document.metadata?.reaches
    const routes = typeof reaches === 'object' && reaches !== null ? reaches : {}
    return {...document, metadata: {...document.metadata, reaches: {...routes, 'tool:list_orders_2': ['Mail service']}}}
  }
  const [before, after] = [listed(fixture('request-flows-reach-before')), listed(fixture('request-flows-reach-after'))]
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before,
    after,
    comparisonMode: 'diff',
    height: 650,
    filter: {query: '', changesOnly: true, ids: null},
  })
  await expect.poll(async () => (await renderer.state()).controls.map(control => control.id)).toContain('view')
  await renderer.setOptions({view: 'reach'})
  const frame = renderer.frame
  // The scope lays out only the new reaches; the tool's unchanged ones are still unchanged, not removed.
  const tool = frame.locator('table.pk-matrix-grid tr', {has: frame.locator('[data-entity-id="tool:list_orders_2"]')})
  await expect(tool.locator('[data-change="added"]')).toHaveCount(1)
  await expect(tool.locator('[data-change="removed"]')).toHaveCount(0)
  await expect(frame.locator('table.pk-matrix-grid [data-change="removed"]')).toHaveCount(0)
})

test("the reach view's fold of one entry point says its declared singular", async ({page}) => {
  // Two routes: the one that arrives, and one unchanged, so the routes' fold holds one.
  const kept = new Set(['route:GET /api/items', 'route:POST /api/exports'])
  const lone = (document: Extraction): Extraction => {
    const gone = (id: string) => id.startsWith('route:') && !kept.has(id)
    return {
      ...document,
      entities: document.entities.filter(entity => !gone(entity.id)),
      relationships: document.relationships.filter(row => !gone(row.from) && !gone(row.to)),
    }
  }
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: lone(fixture('request-flows-reach-before')),
    after: lone(fixture('request-flows-reach-after')),
    comparisonMode: 'diff',
    height: 650,
  })
  await expect.poll(async () => (await renderer.state()).controls.map(control => control.id)).toContain('view')
  await renderer.setOptions({view: 'reach'})
  await expect(renderer.frame.getByRole('button', {name: '1 unchanged route', exact: true})).toHaveCount(1)
})

test("a card's kind line says the definition's declared singular, else the renderer's word, else the kind as written", async ({page}) => {
  const node = (id: string, kind: string) => ({id, kind, label: id})
  const calls = (from: string, to: string) => ({id: `calls:${from}:${to}`, kind: 'calls', from, to})
  const document = schemaExtraction(
    'architecture/v0',
    [node('list-orders', 'tool'), node('nightly', 'background'), node('GET /orders', 'route'), node('lookup', 'function')],
    [calls('list-orders', 'lookup'), calls('nightly', 'lookup'), calls('GET /orders', 'lookup')],
  )
  // The definition declares words for a kind of its own and for one the renderer already has a word for.
  const projection = {
    id: 'flows',
    title: 'Flows',
    kinds: {
      tool: {noun: {singular: 'MCP tool', plural: 'MCP tools'}},
      route: {noun: {singular: 'Endpoint', plural: 'Endpoints'}},
    },
  }
  const renderer = await openRenderer(page, {renderer: 'architecture', projection, extraction: document})
  const kind = (id: string) => renderer.frame.locator(`.graph-node[data-entity-id="${id}"] .node-kind`).first()
  // Declared: exactly as declared, before the renderer's own word ("Route").
  await expect(kind('list-orders')).toHaveText('MCP tool')
  await expect(kind('GET /orders')).toHaveText('Endpoint')
  // Undeclared and unknown to the renderer: as written, never derived.
  await expect(kind('nightly')).toHaveText('background')
  // Undeclared, known to the renderer: its word, unchanged.
  await expect(kind('lookup')).toHaveText('Function')
})

for (const colorMode of ['light', 'dark'] as const) {
  test(`request flow bands deepen the card's change tint in ${colorMode}`, async ({page}) => {
    const small = fixture('go-request-flows-before')
    const large = fixture('go-request-flows-after')
    for (const [before, after, status] of [
      [small, large, 'added'],
      [large, small, 'removed'],
    ] as const) {
      const renderer = await openRenderer(page, {
        renderer: 'architecture',
        before,
        after,
        comparisonMode: 'diff',
        colorMode,
        options: {runsIn: true, reaches: true},
      })
      const card = renderer.frame.locator('[data-entity-id="func:(*example.com/shop/internal/api.Handler).getOrder"]')
      await expect(card).toHaveAttribute('data-change', status)
      const modified = renderer.frame.locator('.graph-node[data-entity-id$=".createOrder"]')
      const palette = await modified.evaluate(node => {
        const probe = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
        node.append(probe)
        const color = (token: string) => {
          probe.style.fill = `var(${token})`
          return getComputedStyle(probe).fill
        }
        const result = {edge: color('--amber-border'), foot: color('--amber-soft'), facts: color('--inset')}
        probe.remove()
        return result
      })
      await expect(modified.locator('.node-emphasis').first()).toHaveCSS('fill', 'none')
      await expect(modified.locator('.node-emphasis-edge')).toHaveCSS('stroke', palette.edge)
      await expect(modified.locator('.node-footer-rule')).toHaveCSS('stroke', palette.edge)
      await expect(modified.locator('.node-footer-band')).toHaveCSS('fill', palette.foot)
      await expect(modified.locator('.node-section-fill')).toHaveCSS('fill', palette.facts)
      const band = card.locator('.node-section-fill')
      const fill = await band.evaluate(element => getComputedStyle(element).fill)
      const channels = fill.match(/\d+/gu)?.map(Number) ?? []
      const [red, green] = channels
      if (red === undefined || green === undefined) throw new Error(`Unexpected band fill: ${fill}`)
      expect(status === 'added' ? green : red).toBeGreaterThan(status === 'added' ? red : green)
      await expect(card.locator('.node-section [data-change]')).toHaveCount(0)
      if (status === 'removed') {
        await expect(card.locator('.node-kind').first()).toHaveCSS('text-decoration-line', 'none')
        await expect(card.locator('.node-label').first()).toHaveCSS('text-decoration-line', 'line-through')
        const sink = renderer.frame.locator('[data-entity-id="sink:web-service:api.payments.example"]')
        await expect(sink.locator('.node-kind')).toHaveCSS('text-decoration-line', 'none')
        await expect(sink.locator('.node-label')).toHaveCSS('text-decoration-line', 'line-through')
        const lost = renderer.frame.locator('.node-disc[data-change="removed"]').first()
        await expect(lost.locator(':scope > .pk-svg-chip-edge')).not.toHaveCSS('stroke-dasharray', 'none')
      }
    }
  })
}

test('request flow header metrics keep the glyph beside its unit and show both values above the band', async ({page}) => {
  const revision = (lines: number) => {
    const document = fixture('go-request-flows-after')
    const entities = document.entities.map(entity =>
      entity.id.endsWith('.createOrder') ? {...entity, data: {...entity.data, lines, tests: 2}} : entity,
    )
    return {...document, entities}
  }
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before: revision(44),
    after: revision(27),
    comparisonMode: 'diff',
    options: {
      reaches: true,
      metrics: [
        {field: '/data/lines', unit: 'lines'},
        {field: '/data/tests', unit: 'test files', icon: 'flask-conical'},
      ],
    },
  })
  const card = renderer.frame.locator('[data-entity-id$=".createOrder"]')
  await expect(card.locator('[data-card-metric="lines"] .pk-svg-was')).toHaveText('44')
  await expect(card.locator('[data-card-metric="lines"] .pk-svg-now')).toHaveText('27')
  const metric = card.locator('[data-card-metric="test files"]')
  await expect(metric).toHaveText('2 test files')
  await expect(metric.locator('text')).toHaveCSS('font-variant-numeric', 'tabular-nums')
  await expect(metric.locator('text')).toHaveCSS(
    'font-family',
    await card
      .locator('.node-kind')
      .first()
      .evaluate(el => getComputedStyle(el).fontFamily),
  )
  const gap = await metric.evaluate(group => {
    const glyph = group.querySelector('[data-card-icon]')
    const text = group.querySelector('text')
    if (!glyph || !text) throw new Error('Missing metric glyph or text')
    return (text.getBoundingClientRect().left - glyph.getBoundingClientRect().right) / text.getBoundingClientRect().height
  })
  expect(gap).toBeGreaterThan(0)
  expect(gap).toBeLessThan(1)
  await expect(card.locator('.node-section')).toBeVisible()
})

for (const last of ['glyph', 'plain'] as const) {
  test(`the last header metric ends at the card's right text inset (${last} last), in the diff and while scrubbing`, async ({page}) => {
    const revision = (lines: number) => {
      const document = fixture('go-request-flows-after')
      const entities = document.entities.map(entity => {
        if (!entity.id.startsWith('func:')) return entity
        return {...entity, data: {...entity.data, lines: entity.id.endsWith('.createOrder') ? lines : 13, tests: 0}}
      })
      return {...document, entities}
    }
    const lines = {field: '/data/lines', unit: 'lines'}
    const tests = {field: '/data/tests', unit: 'test files', icon: 'flask-conical'}
    const open = (comparisonMode: 'animated' | 'diff') =>
      openRenderer(page, {
        renderer: 'architecture',
        before: revision(1000),
        after: revision(1100),
        progress: comparisonMode === 'diff' ? 1 : 0,
        comparisonMode,
        options: {reaches: true, metrics: last === 'glyph' ? [lines, tests] : [tests, lines]},
      })
    let renderer = await open('animated')
    // In each card's own units: how far its last metric ends from its right edge, against its label's left inset.
    const insets = () =>
      renderer.frame.locator('.pk').evaluate(root =>
        [...root.querySelectorAll<SVGGElement>('.graph-node:has([data-card-metric])')].map(card => {
          const surface = card.querySelector<SVGRectElement>('.node-surface')?.getBBox()
          const label = card.querySelector<SVGTextElement>('.node-label')?.getBBox()
          const metric = [...card.querySelectorAll('[data-card-metric]')].at(-1)
          if (!surface || !label || !metric) throw new Error(`Card ${card.dataset.entityId} has no surface, label or metric`)
          const ends = [...metric.querySelectorAll<SVGTextElement>('text')].map(text => text.getBBox().x + text.getBBox().width)
          return {left: label.x - surface.x, right: ends.map(end => surface.x + surface.width - end)}
        }),
      )
    const flush = async () => {
      const cards = await insets()
      expect(cards.length).toBeGreaterThan(0)
      for (const card of cards) for (const right of card.right) expect(Math.abs(right - card.left)).toBeLessThanOrEqual(1)
    }
    await renderer.scrub([0, 0.5, 1], flush)
    renderer = await open('diff')
    await expect(renderer.frame.locator('[data-card-metric="lines"] .pk-svg-now').first()).toHaveText('1.1K')
    await flush()
    // Larger type with no new render (an environment change) is measured again: each glyph stays clear of its text.
    await renderer.frame.locator('.pk').evaluate(root => {
      const style = root.ownerDocument.createElement('style')
      style.textContent = '[data-card-metric] .node-detail { font-size: 18px; }'
      root.ownerDocument.head.append(style)
    })
    await expect
      .poll(() =>
        renderer.frame.locator('.pk').evaluate(root =>
          Math.min(
            ...[...root.querySelectorAll<SVGGElement>('[data-card-metric]:has([data-card-icon])')].map(metric => {
              const glyph = metric.querySelector<SVGGElement>('[data-card-icon]')?.getBoundingClientRect()
              const text = metric.querySelector<SVGTextElement>('text')?.getBoundingClientRect()
              return glyph && text ? text.left - glyph.right : Number.NaN
            }),
          ),
        ),
      )
      .toBeGreaterThanOrEqual(0)
    await flush()
  })
}

test("a label its card holds stays on one line in the diff when another card's metrics widen every card", async ({page}) => {
  const label = 'GET /api/forecast/{region}/daily'
  const revision = () => {
    const document = fixture('go-request-flows-after')
    const entities = document.entities.map(entity => {
      if (entity.id === 'route:GET /api/forecast') return {...entity, label}
      return entity.id.startsWith('func:') ? {...entity, data: {...entity.data, lines: 13, tests: 0}} : entity
    })
    return {...document, entities}
  }
  const metrics = [
    {field: '/data/lines', unit: 'lines'},
    {field: '/data/tests', unit: 'test files', icon: 'flask-conical'},
  ]
  for (const comparisonMode of ['diff', 'animated'] as const) {
    const renderer = await openRenderer(page, {
      renderer: 'architecture',
      before: revision(),
      after: revision(),
      progress: 1,
      comparisonMode,
      options: {reaches: true, metrics},
    })
    const route = renderer.frame.locator('.graph-node[data-entity-id="route:GET /api/forecast"]')
    // The route's method is its pill (`SvgHttpMethod`), its path the label's text.
    await expect(route.locator('.pk-svg-http-verb')).toHaveText('GET')
    await expect(route.locator('.node-label')).toHaveText(label.slice('GET '.length))
    // One line however it is drawn (a diff card's line per element, a playback label's wrapped lines as tspans): the
    // label's text spans the height of one line, in card units, well under two lines apart (16).
    const height = await route.evaluate(card => {
      const boxes = [...card.querySelectorAll<SVGTextElement>('.node-label')].map(text => text.getBBox())
      return Math.max(...boxes.map(box => box.y + box.height)) - Math.min(...boxes.map(box => box.y))
    })
    expect(height).toBeGreaterThan(0)
    expect(height).toBeLessThan(24)
  }
})

test('a long request flow verdict fits without changing the implementation-only card tint', async ({page}) => {
  const before = fixture('go-request-flows-before')
  const after = {
    ...before,
    entities: before.entities.map(entity =>
      entity.id.endsWith('.createOrder') ? {...entity, data: {...entity.data, implementationDigest: 'edited'}} : entity,
    ),
  }
  const comparison = await compare(before, after)
  const handler = comparison.changes.find(change => change.status === 'modified')
  if (!handler) throw new Error('Expected an implementation change')
  const reason = 'behind new flag enable_experimental_bulk_order_processing_for_warehouse_accounts'
  const colors = async (annotated: boolean, withReach = false) => {
    const metadata = annotated ? {annotations: {[handler.id]: reason}} : {}
    const revision = withReach ? fixture('go-request-flows-after') : after
    const changes = withReach ? await compare(before, revision) : comparison
    const renderer = await openRenderer(page, {
      renderer: 'architecture',
      before,
      after: revision,
      comparison: {...changes, metadata},
      comparisonMode: 'diff',
      options: {reaches: true},
    })
    const card = renderer.frame.locator('.graph-node[data-entity-id$=".createOrder"]')
    await expect(card.locator('.node-emphasis').first()).toHaveCSS('fill', 'none')
    if (withReach) await expect(card.locator('.node-disc[data-change="added"]')).toHaveCount(1)
    if (annotated) {
      // The flag's name is wider than the widest card's band: the reason ends before it, never inside a word.
      await expect(card.locator('.node-status text')).toHaveText(['Modified · behind new flag…'])
      await expect(card.locator('.node-status title')).toHaveText(`Modified · ${reason}`)
      await expect(card).toHaveAttribute('aria-label', new RegExp(reason, 'u'))
    }
    return card.locator('.node-emphasis, .node-section-fill, .node-footer-band, .node-footer-rule').evaluateAll(parts =>
      parts.map(part => {
        const {fill, stroke} = getComputedStyle(part)
        return part instanceof SVGLineElement ? [stroke] : [fill, stroke]
      }),
    )
  }
  const implementation = await colors(false)
  expect(await colors(true)).toEqual(implementation)
  expect(await colors(true, true)).toEqual(implementation)
})

test('a request flow card prefers the recorded verdict to the change sentence and inferred reach', async ({page}) => {
  const before = fixture('go-request-flows-before')
  const after = fixture('go-request-flows-after')
  const comparison = await compare(before, after)
  const handler = comparison.changes.find(change => change.status === 'modified' && change.id.endsWith('.createOrder'))
  if (!handler) throw new Error('Expected the modified order handler')
  handler.summary = 'Calls a new service'
  comparison.metadata = {shop: {interpretations: {[handler.id]: [{name: 'payment delegated'}]}}}
  const renderer = await openRenderer(page, {
    renderer: 'architecture',
    before,
    after,
    comparison,
    comparisonMode: 'diff',
    options: {reaches: true},
  })
  const card = renderer.frame.locator('.graph-node[data-entity-id$=".createOrder"]')
  await expect(card.locator('.node-status')).toContainText('Modified · payment delegated')
  await expect(card).toHaveAttribute('aria-label', /Modified · payment delegated/u)
})

test('an unchanged request flow card names the same source line it shows at either endpoint', async ({page}) => {
  const before = fixture('go-request-flows-before')
  const after = fixture('go-request-flows-after')
  const moved = after.entities.find(entity => entity.id.endsWith('.authenticate'))
  if (!moved) throw new Error('Missing middleware')
  moved.evidence = [{kind: 'source', source: 'internal/api/auth.go', location: {line: 23}}]
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, progress: 0, options: {source: true}})
  const card = renderer.frame.locator('.graph-node[data-entity-id$=".authenticate"]')
  for (const [progress, source] of [
    [0, 'auth.go:6'],
    [1, 'auth.go:23'],
  ] as const) {
    await renderer.seek(progress)
    await expect(card.locator('.node-subtitle')).toHaveText(source)
    await expect(card.locator(':scope > title')).toContainText(source)
    await expect(card).toHaveAccessibleName(new RegExp(source, 'u'))
  }
})

test("a request flow's card facts say what runs a component and what it reaches, marking what the change added", async ({page}) => {
  // go-request-flows's goldens: the order handler newly calls a payments client, which calls the payments API.
  const [before, after] = [fixture('go-request-flows-before'), fixture('go-request-flows-after')]
  const plain = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff'})
  await expect
    .poll(async () => (await plain.state()).controls.map(control => control.id))
    .toEqual(expect.arrayContaining(['source', 'runsIn', 'reaches', 'reachCalls']))
  // Off until asked for; a document without flag checks offers no Flags.
  await expect(plain.frame.locator('.node-section')).toHaveCount(0)
  expect((await plain.state()).controls.map(control => control.id)).not.toContain('flags')
  const options = {runsIn: true, reaches: true, source: true}
  const renderer = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff', options})
  const card = renderer.frame.locator('[data-entity-id="func:(*example.com/shop/internal/api.Handler).createOrder"]')
  await expect(card.locator('.node-section')).toContainText('POST /api/orders')
  await expect(card.locator('.node-disc[data-change="added"]')).toHaveAttribute('aria-label', 'added api.payments.example')
  await expect(card.locator('.node-disc[data-change="added"] title')).toHaveText('added api.payments.example')
  await expect(card).toHaveAttribute('aria-label', /Reaches.*added api\.payments\.example/u)
  await expect(card.locator('.node-subtitle')).toHaveText('handlers.go:52')
  const middleware = renderer.frame.locator('.graph-node[data-entity-id$=".authenticate"]')
  await expect(middleware.locator('[data-card-icon="shield"]')).toHaveCount(1)
  await expect(middleware.locator('.node-section text[data-change="added"]')).toContainText('GET /api/orders/{id}')
  await expect(middleware).not.toContainText(/Facts changed|Measurements changed/u)
  await expect(middleware.locator('.node-status')).toHaveCount(0)
  await expect(card.locator('.node-status')).toContainText('Code changed')
  await expect(card).not.toContainText('implementation digest')
  await expect(card.locator('[data-card-icon="webhook"]')).toHaveCount(1)
  const bottomGap = await middleware.evaluate(node => {
    const surface = node.querySelector('.node-surface')
    const band = node.querySelector('.node-section-fill')
    if (!surface || !band) throw new Error('Missing card surface or band')
    return surface.getBoundingClientRect().bottom - band.getBoundingClientRect().bottom
  })
  expect(Math.abs(bottomGap)).toBeLessThan(1)
  const padding = await middleware.evaluate(node => {
    const disc = node.querySelector('.node-disc > .pk-svg-chip-fill')
    const surface = node.querySelector('.node-surface')
    if (!disc || !surface) throw new Error('Missing last fact or card')
    return (surface.getBoundingClientRect().bottom - disc.getBoundingClientRect().bottom) / disc.getBoundingClientRect().height
  })
  expect(padding).toBeLessThan(1)
  // Played through, each endpoint shows its own revision's facts.
  const active = await openRenderer(page, {renderer: 'architecture', before, after, progress: 0.75, options})
  const handler = active.frame.locator('.graph-node[data-entity-id$=".createOrder"]')
  await expect(handler.locator('.node-status')).toHaveCount(1)
  const bodyHeight =
    Number(await handler.locator('.node-surface').getAttribute('height')) -
    Number(await handler.locator('.node-footer-band').getAttribute('height'))
  const fact = (progress: number) => async () => {
    const played = await openRenderer(page, {renderer: 'architecture', before, after, progress, options})
    const unchanged = played.frame.locator('.graph-node[data-entity-id$=".authenticate"]')
    if (progress === 1) await expect(unchanged).toHaveAttribute('aria-label', /GET \/api\/orders\/\{id\}/u)
    else await expect(unchanged).not.toHaveAttribute('aria-label', /GET \/api\/orders\/\{id\}/u)
    const id = 'func:(*example.com/shop/internal/api.Handler).createOrder'
    const playedCard = played.frame.locator(`[data-entity-id="${id}"]`)
    await expect(playedCard.locator('.node-status')).toHaveCount(0)
    expect(Number(await playedCard.locator('.node-surface').getAttribute('height'))).toBeCloseTo(bodyHeight)
    return played.frame.locator(`[data-entity-id="${id}"] .node-disc`).filter({hasText: 'api.payments.example'}).count()
  }
  await expect.poll(fact(1)).toBe(1)
  await expect.poll(fact(0)).toBe(0)
  // Discs overlap deliberately; text never does.
  const boxes = await card.locator('.node-section text').evaluateAll(texts =>
    texts.map(text => {
      const {left, right, top, bottom} = text.getBoundingClientRect()
      return {left, right, top, bottom}
    }),
  )
  for (const [index, box] of boxes.entries()) {
    for (const other of boxes.slice(index + 1)) {
      const apart = box.right <= other.left || other.right <= box.left || box.bottom <= other.top || other.bottom <= box.top
      expect(apart, 'band text overlaps').toBe(true)
    }
  }
})

test("a modified card's status says only Modified when its body lists the change, and fits its own words whole", async ({page}) => {
  const service = (id: string, data: Record<string, string>) => ({id: `service:${id}`, kind: 'service', label: id, data})
  const before = schemaExtraction('architecture/v0', [service('api', {language: 'Python'}), service('web', {language: 'TypeScript'})])
  const after = schemaExtraction('architecture/v0', [service('api', {language: 'Go'}), service('web', {language: 'TypeScript'})])
  const card = (renderer: Awaited<ReturnType<typeof openRenderer>>) => renderer.frame.locator('.graph-node[data-entity-id="service:api"]')
  // The body shows `language Python → Go`: the band doesn't repeat it, and isn't cut short (#1192).
  const plain = await openRenderer(page, {renderer: 'architecture', before, after, comparisonMode: 'diff'})
  await expect(card(plain).locator('.node-status text')).toHaveText(['Modified'])
  // A comparator's words are kept, widening the card to the widest a label makes one, then broken between words.
  const comparison = await compare(before, after)
  const change = comparison.changes.find(entry => entry.id === 'service:api')
  if (!change) throw new Error('Expected the modified api service')
  change.summary = 'ported to Go, same API'
  const explained = await openRenderer(page, {renderer: 'architecture', before, after, comparison, comparisonMode: 'diff'})
  const status = card(explained).locator('.node-status')
  await expect(status.locator('text')).toHaveCount(2)
  const lines = await status.locator('text').allTextContents()
  expect(lines.join(' ')).toBe('Modified · ported to Go, same API')
  // The icon sits on the first line, its foot 2 below that line's baseline, as on a one-line status.
  const [iconY, firstBaseline] = await status.evaluate(node => [
    Number(node.querySelector('.pk-svg-icon rect')?.getAttribute('y')),
    Number(node.querySelector('text')?.getAttribute('y')),
  ])
  expect(iconY).toBe(firstBaseline - 12 + 2)
  // Played, the body lists no fields: the reason stays, and the card grows for its second line rather than cutting it.
  const region = (value: string) =>
    schemaExtraction('architecture/v0', [service('api', {deploymentRegion: value}), service('web', {language: 'TypeScript'})])
  const played = await openRenderer(page, {
    renderer: 'architecture',
    before: region('us-east-1'),
    after: region('eu-west-1'),
    comparisonMode: 'animated',
    progress: 1,
    highlighting: 1,
  })
  // Two lines are reserved; a narrower font than the estimate (WebKit, mobile) may fit it on one.
  const band = card(played).locator('.node-status text')
  await expect(band.first()).toBeVisible()
  expect((await band.allTextContents()).join(' ')).toBe('Field deploymentRegion changed')
  await expect(card(played).locator('.node-status title')).toHaveCount(0)
})
