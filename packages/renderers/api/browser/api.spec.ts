import {readFileSync} from 'node:fs'
import {expect, test, type Locator} from '@playwright/test'
import {compareWithComparator, extraction, openRenderer} from '@githubnext/projections-renderer-harness/playwright'
import {compareIds} from '@githubnext/projections-renderer-kit'

const declaration = (id: string, signature: string, kind = 'function') => ({id, kind, label: id, data: {signature}})
const before = extraction('api/v0', [
  declaration('hello', 'hello(): string'),
  declaration('parse', 'parse(text: string): Node'),
  declaration('legacy', 'legacy(): void'),
  declaration('stable', 'stable(): void'),
])
const after = extraction('api/v0', [
  declaration('hello', 'hello(name: string): string'),
  declaration('parse', 'tokenize(input: Buffer): Token[]'),
  declaration(
    'added',
    'added(options: {readonly verbose: boolean; readonly retries: number; readonly timeoutMilliseconds: number}): Promise<void>',
  ),
  declaration('stable', 'stable(): void'),
])
/** A declaration's signature, which every one here has. */
function signatureOf(entity: (typeof before)['entities'][number]): string {
  const signature = entity.data?.signature
  if (typeof signature !== 'string') throw new TypeError(`${entity.id} has no signature`)
  return signature
}
const signatures = (document: typeof before) =>
  document.entities.map(entity => [entity.id, signatureOf(entity)] as const).toSorted(([a], [b]) => compareIds(a, b))

/** Each row as a sighted reader sees it: the status in its footer and its signature lines, with the runs marked in them. */
function rows(root: Locator) {
  return root.evaluate(element =>
    [...element.querySelectorAll<HTMLElement>('[data-entity-id]')].map(row => ({
      id: row.dataset.entityId!,
      status: [...row.querySelectorAll('.api-declaration-footer .pk-status-part')].map(part => part.textContent),
      lines: [...row.querySelectorAll<HTMLElement>('pre')].map(
        pre =>
          `${pre.className.replace('api-signature', '').replace('pk-label', '').trim() || 'plain'}:${pre.textContent.replace(/^[−+]/u, '')}`,
      ),
      runs: [...row.querySelectorAll('del, ins, mark')].map(run => `${run.localName}:${run.textContent}`),
    })),
  )
}

const overflow = (root: Locator) => root.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
const paint = (row: Locator) =>
  row.evaluate(element =>
    [element, ...element.querySelectorAll('*')]
      .map(node => {
        const style = getComputedStyle(node)
        // The row's own background is its stripe, which follows its place in the list, not its change.
        const background = node === element ? 'row' : style.backgroundColor
        return `${node.localName}:${style.color}|${background}|${style.textDecorationLine}`
      })
      .join(';'),
  )

test('a nested parameter reports its selection and its visible change', async ({page}) => {
  const document = (type: string) =>
    extraction(
      'api/v0',
      [
        {...declaration('operation:list', 'list(filter)', 'operation'), label: 'GET /items'},
        {...declaration('parameter:filter', `query filter?: ${type}`, 'parameter'), label: 'filter'},
      ],
      [{id: 'contains:filter', kind: 'contains', from: 'operation:list', to: 'parameter:filter'}],
    )
  const request = {renderer: 'api', before: document('string'), after: document('number'), comparisonMode: 'diff'} as const
  const renderer = await openRenderer(page, request)
  const parameter = renderer.frame.locator('[data-entity-id="parameter:filter"]')
  await expect(parameter).toBeVisible()
  await expect.poll(async () => (await renderer.state()).drawn?.changes).toBe(1)
  await parameter.locator('button').click()
  await expect.poll(async () => (await renderer.state()).selection).toBe('parameter:filter')
  await renderer.frame.locator('.api-route-parts summary').click()
  await expect.poll(async () => (await renderer.state()).drawn?.changes).toBe(0)
  const readonly = await openRenderer(page, {...request, selectable: false})
  const button = readonly.frame.locator('[data-entity-id="parameter:filter"] button')
  await expect(button).toHaveAttribute('aria-disabled', 'true')
  await expect(button).toHaveAttribute('tabindex', '-1')
})

test('selecting a part again after closing its disclosure opens it again', async ({page}) => {
  const document = (type: string) =>
    extraction(
      'api/v0',
      [
        {...declaration('operation:list', 'list(filter)', 'operation'), label: 'GET /items'},
        {...declaration('parameter:filter', `query filter?: ${type}`, 'parameter'), label: 'filter'},
        declaration('other', 'other(): void'),
      ],
      [{id: 'contains:filter', kind: 'contains', from: 'operation:list', to: 'parameter:filter'}],
    )
  const renderer = await openRenderer(page, {
    renderer: 'api',
    before: document('string'),
    after: document('number'),
    comparisonMode: 'diff',
  })
  const details = renderer.frame.locator('.api-route-parts')
  await renderer.select('parameter:filter')
  await expect(details).toHaveAttribute('open', '')
  await details.locator('summary').click()
  await expect(details).not.toHaveAttribute('open', '')
  await renderer.select('other')
  await renderer.select('parameter:filter')
  await expect(details).toHaveAttribute('open', '')
  await expect(renderer.frame.locator('[data-entity-id="parameter:filter"]')).toBeVisible()
})

test('every host selection of a part opens its closed disclosure, even of the same part or with others in one task', async ({page}) => {
  const document = (type: string) =>
    extraction(
      'api/v0',
      [
        {...declaration('operation:list', 'list(filter)', 'operation'), label: 'GET /items'},
        {...declaration('parameter:filter', `query filter?: ${type}`, 'parameter'), label: 'filter'},
        declaration('other', 'other(): void'),
      ],
      [{id: 'contains:filter', kind: 'contains', from: 'operation:list', to: 'parameter:filter'}],
    )
  const renderer = await openRenderer(page, {
    renderer: 'api',
    before: document('string'),
    after: document('number'),
    comparisonMode: 'diff',
  })
  const details = renderer.frame.locator('.api-route-parts')
  await renderer.select('parameter:filter')
  await expect(details).toHaveAttribute('open', '')
  await details.locator('summary').click()
  await expect(details).not.toHaveAttribute('open', '')
  await renderer.select('parameter:filter')
  await expect(details).toHaveAttribute('open', '')
  await details.locator('summary').click()
  await expect(details).not.toHaveAttribute('open', '')
  // Both reach the frame before it draws either, so it draws them once, with the last.
  await page.evaluate(() => {
    globalThis.projectionsStage.select('other')
    globalThis.projectionsStage.select('parameter:filter')
  })
  await expect(details).toHaveAttribute('open', '')
})

test('collapsed parameters have no hover targets and opened changes state their status', async ({page}) => {
  const document = (signature: string, name: string) =>
    extraction(
      'api/v0',
      [
        {...declaration('operation:photo', signature, 'operation'), label: 'POST /pets/{petId}/photo'},
        {...declaration(`parameter:${name}`, `header ${name}: string`, 'parameter'), label: name},
      ],
      [{id: `contains:${name}`, kind: 'contains', from: 'operation:photo', to: `parameter:${name}`}],
    )
  const beforePhoto = document('photo(X-Request-ID)', 'X-Request-ID')
  const afterPhoto = document('photo(X-New-ID)', 'X-New-ID')
  for (const [view, options, statuses] of [
    [
      'diff',
      {comparisonMode: 'diff'},
      [
        ['X-Request-ID', 'Removed'],
        ['X-New-ID', 'Added'],
      ],
    ],
    ['before', {comparisonMode: 'side-by-side', progress: 0, pane: 'before', highlighting: 1}, [['X-Request-ID', 'Removed']]],
    ['after', {comparisonMode: 'side-by-side', progress: 1, pane: 'after', highlighting: 1}, [['X-New-ID', 'Added']]],
  ] as const) {
    const renderer = await openRenderer(page, {renderer: 'api', before: beforePhoto, after: afterPhoto, ...options})
    const details = renderer.frame.locator('.api-route-parts')
    await expect(details, view).not.toHaveAttribute('open', '')
    await expect(details.locator('.api-route-part'), view).toHaveCount(0)
    await details.locator('summary').click()
    for (const [name, status] of statuses) {
      const parameter = renderer.frame.locator(`[data-entity-id="parameter:${name}"]`)
      await expect(parameter.locator('.pk-status-part'), view).toHaveText(status)
      await renderer.hover(`parameter:${name}`)
      await expect.poll(() => parameter.getAttribute('data-projections-hovered')).not.toBeNull()
      expect(await renderer.measure('affordances'), `${view}: hover ${name}`).toEqual([])
      await renderer.hover(null)
    }
    await details.locator('summary').click()
    await renderer.select(`parameter:${statuses[0][0]}`)
    await expect(details, view).toHaveAttribute('open', '')
    await expect(renderer.frame.locator(`[data-entity-id="parameter:${statuses[0][0]}"]`), view).toBeVisible()
  }
})

test("a closed route's row presents its parts, and a still draws its disclosure as text, never a control", async ({page}) => {
  const route = {...declaration('operation:delete', 'delete(petId)', 'operation'), label: 'DELETE /pets/{petId}'}
  const parameter = {...declaration('parameter:petId', 'path petId: string', 'parameter'), label: 'petId'}
  const contains = {id: 'contains:petId', kind: 'contains', from: 'operation:delete', to: 'parameter:petId'}
  const request = {
    renderer: 'api',
    before: extraction('api/v0', [declaration('other', 'other(): void')]),
    after: extraction('api/v0', [declaration('other', 'other(): void'), route, parameter], [contains]),
    comparisonMode: 'diff',
  } as const
  const renderer = await openRenderer(page, request)
  const row = renderer.frame.locator('[data-entity-id="operation:delete"]')
  const details = row.locator('.api-route-parts')
  await expect(details).not.toHaveAttribute('open', '')
  await expect(row).toHaveAttribute('data-entity-aliases', JSON.stringify(['parameter:petId']))
  await details.locator('summary').click()
  await expect(renderer.frame.locator('[data-entity-id="parameter:petId"]')).toBeVisible()
  await expect(row).not.toHaveAttribute('data-entity-aliases')
  for (const filter of [undefined, {query: '', changesOnly: true, ids: null}]) {
    const still = await openRenderer(page, {...request, medium: 'static', ...(filter ? {filter} : {})})
    await expect(still.frame.locator('.api-route-parts-summary')).toHaveText('Parameters (1 changed)')
    await expect(still.frame.locator('summary')).toHaveCount(0)
    expect(await still.measure('stillControls')).toEqual([])
  }
})

test("a route's parts nest as contained and never overflow its row, at desktop and narrow widths", async ({page}) => {
  const long = 'X-Correlation-Identifier-For-Distributed-Tracing-Across-Every-Service'
  const document = (type: string) =>
    extraction(
      'api/v0',
      [
        {...declaration('operation:get', 'get() → 200: {…}', 'operation'), label: 'GET /items/{itemId}'},
        {...declaration('parameter:id', 'path itemId: string', 'parameter'), label: 'itemId'},
        {...declaration('response:200', '200: {…}', 'response'), label: '200'},
        {...declaration('header:long', `${long}: ${type}`, 'header'), label: long},
      ],
      [
        {id: 'contains:id', kind: 'contains', from: 'operation:get', to: 'parameter:id'},
        {id: 'contains:200', kind: 'contains', from: 'operation:get', to: 'response:200'},
        {id: 'contains:long', kind: 'contains', from: 'response:200', to: 'header:long'},
      ],
    )
  for (const width of [1280, 390]) {
    const renderer = await openRenderer(page, {
      renderer: 'api',
      before: document('string'),
      after: document('number'),
      comparisonMode: 'diff',
      width,
    })
    await expect(renderer.frame.locator('[data-entity-id]').first()).toBeVisible()
    expect(
      await renderer.frame.locator('section[data-entity-id]').evaluateAll(sections => sections.map(section => section.dataset.entityId)),
    ).toEqual(['operation:get'])
    const details = renderer.frame.locator('.api-route-parts')
    await expect(details.locator('summary')).toHaveText('Parameters and responses (1 changed)')
    await expect(details).toHaveAttribute('open', '')
    await expect(
      renderer.frame.locator('[data-entity-id="response:200"] .api-route-part-inside [data-entity-id="header:long"]'),
    ).toBeVisible()
    const overflows = await renderer.frame.locator('section[data-entity-id="operation:get"]').evaluate(row => {
      const edge = row.getBoundingClientRect().right
      return [...row.querySelectorAll<HTMLElement>('.api-route-parts *')]
        .filter(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().right > edge + 1)
        .map(element => `${element.className}: ${element.textContent}`)
    })
    expect(overflows, `${width}px`).toEqual([])
  }
})

test('changed data fields align with signature text at desktop and narrow widths', async ({page}) => {
  const document = (version: string) =>
    extraction('api/v0', [{id: 'version', kind: 'constant', label: 'VERSION', data: {signature: 'VERSION', version}}])
  for (const width of [1280, 390]) {
    const renderer = await openRenderer(page, {
      renderer: 'api',
      before: document('"1.0.0"'),
      after: document('"1.0.1"'),
      comparisonMode: 'diff',
      width,
    })
    const row = renderer.frame.locator('[data-entity-id="version"]')
    const signature = await row.locator('.api-signature .pk-breakable').first().boundingBox()
    const field = await row.locator('.api-data-changes dt').boundingBox()
    if (!signature || !field) throw new Error('Signature or changed field is missing')
    expect(Math.abs(signature.x - field.x)).toBeLessThanOrEqual(1)
  }
})

test('the diff lists every declaration once, with its status as text and inline signature changes', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'api', before, after, comparisonMode: 'diff'})
  const state = await renderer.state()
  expect(state.capabilities?.comparisonModes).toEqual(['side-by-side', 'diff'])
  expect(state.steps).toEqual([])
  const view = renderer.frame.locator('.api-view')
  expect(await rows(view)).toEqual([
    {id: 'added', status: ['Added'], lines: [`added:${signatureOf(after.entities[2]!)}`], runs: []},
    {id: 'hello', status: ['Modified'], lines: ['plain:hello(name: string): string'], runs: ['ins:name: string']},
    {id: 'legacy', status: ['Removed'], lines: ['removed:legacy(): void'], runs: []},
    {id: 'parse', status: ['Modified'], lines: ['removed:parse(text: string): Node', 'added:tokenize(input: Buffer): Token[]'], runs: []},
    {id: 'stable', status: [], lines: ['plain:stable(): void'], runs: []},
  ])
  expect(await overflow(view)).toBeLessThanOrEqual(0)
  // Every row, unchanged ones too, reserves a footer of one height.
  const footers = await view
    .locator('.api-declaration-footer')
    .evaluateAll(nodes => [...new Set(nodes.map(node => node.getBoundingClientRect().height))])
  expect(footers).toHaveLength(1)
  await expect(view.locator('.api-declaration-footer')).toHaveCount(5)
  // The changed signature reads as both revisions to assistive technology.
  await expect(renderer.frame.locator('[data-entity-id="hello"] .sr-only')).toHaveText(
    'Signature changed from “hello(): string” to “hello(name: string): string”.',
  )
  // Change emphasis is tinted; an unchanged declaration is painted exactly as in an unchanged comparison.
  const tint = await renderer.frame.locator('[data-entity-id="legacy"] pre').evaluate(element => getComputedStyle(element).backgroundColor)
  expect(tint).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/u)
  const stable = await paint(renderer.frame.locator('[data-entity-id="stable"]'))
  await openRenderer(page, {renderer: 'api', before: after, after, comparisonMode: 'diff'})
  expect(await paint(page.locator('iframe').first().contentFrame().locator('[data-entity-id="stable"]'))).toBe(stable)
})

/**
 * A whole added or removed signature's box hugs its text: its `+`/`−` marker, the signature and the box's inset, not
 * the column's width. Its text starts where unchanged signatures' does, and a long one wraps inside the column.
 */
test("a whole added or removed signature's box is as wide as its text, aligned with the others, wrapping in the column", async ({page}) => {
  for (const width of [1280, 390]) {
    const renderer = await openRenderer(page, {renderer: 'api', before, after, comparisonMode: 'diff', width})
    const measured = await renderer.frame.locator('.api-view').evaluate(view => {
      const of = (id: string) => {
        const pre = view.querySelector<HTMLElement>(`[data-entity-id="${id}"] pre`)
        const column = pre?.parentElement
        if (!pre || !column) throw new Error(`${id} has no signature`)
        // The signature's text, beside its marker: in the kit's `BreakableText`, or bare.
        const text = pre.querySelector(':scope > .pk-breakable') ?? [...pre.childNodes].find(node => node.nodeType === Node.TEXT_NODE)
        const range = document.createRange()
        if (text) range.selectNodeContents(text)
        const box = pre.getBoundingClientRect()
        const lines = text ? [...range.getClientRects()].filter(line => line.width > 0) : []
        return {
          box: {left: box.left, right: box.right},
          column: column.getBoundingClientRect().right,
          textLeft: Math.min(...lines.map(line => line.left)),
          textRight: Math.max(...lines.map(line => line.right)),
          lines: new Set(lines.map(line => Math.round(line.top))).size,
          inset: Number.parseFloat(getComputedStyle(pre).paddingRight),
        }
      }
      return {legacy: of('legacy'), added: of('added'), stable: of('stable')}
    })
    const {legacy, added, stable} = measured
    // A short line ends its inset past its text, well short of the column.
    expect(legacy.box.right - legacy.textRight, `${width}: legacy's box ends its inset past its text`).toBeCloseTo(legacy.inset, 0)
    expect(legacy.box.right, `${width}: legacy's box`).toBeLessThan(legacy.column - 40)
    // Text starts where an unchanged signature's does.
    expect(Math.abs(legacy.textLeft - stable.textLeft), `${width}: aligned`).toBeLessThan(0.5)
    expect(Math.abs(added.textLeft - stable.textLeft), `${width}: aligned`).toBeLessThan(0.5)
    // Every box stays in its column; at a phone's width the long one wraps there.
    expect(added.box.right).toBeLessThanOrEqual(added.column + 0.5)
    if (width === 390) expect(added.lines, 'the long signature wraps').toBeGreaterThan(1)
  }
})

test('without highlighting the diff keeps its content and layout and drops only the change tint and status words', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'api', before, after, comparisonMode: 'diff', highlighting: 'off'})
  const view = renderer.frame.locator('.api-view')
  /** Background tints of signature lines and runs, status colors, and every row's and footer's box. */
  const tints = () =>
    view.evaluate(element => ({
      backgrounds: [...element.querySelectorAll('pre, del, ins, mark')]
        .map(node => getComputedStyle(node).backgroundColor)
        .filter(color => !/^(?:transparent|rgba\(0, 0, 0, 0\))$/u.test(color)),
      status: [...new Set([...element.querySelectorAll('.pk-status-part')].map(part => getComputedStyle(part).color))],
      boxes: [...element.querySelectorAll('[data-entity-id], .api-declaration-footer')].map(node => {
        const box = node.getBoundingClientRect()
        return [box.x, box.y, box.width, box.height].join(',')
      }),
    }))
  await expect(view).toHaveAttribute('data-highlighting', 'off')
  const quiet = await rows(view)
  expect(quiet.map(row => row.status)).toEqual([[], [], [], [], []])
  const off = await tints()
  expect(off).toMatchObject({backgrounds: [], status: []})
  // Changed runs keep a non-color cue either way: added runs underlined, removed runs struck.
  expect(
    await renderer.frame
      .locator('ins')
      .first()
      .evaluate(element => getComputedStyle(element).textDecorationLine),
  ).toBe('underline')

  await renderer.seek(1, {highlighting: 1})
  await expect(view).toHaveAttribute('data-highlighting', 'on')
  expect((await rows(view)).map(row => ({...row, status: []}))).toEqual(quiet)
  expect((await rows(view)).map(row => row.status)).toEqual([['Added'], ['Modified'], ['Removed'], ['Modified'], []])
  const emphasized = await tints()
  expect(emphasized.backgrounds.length).toBeGreaterThan(0)
  expect(emphasized.status.length).toBe(3)
  expect(emphasized.boxes, 'status words appear without moving anything').toEqual(off.boxes)
  expect(
    await renderer.frame
      .locator('ins')
      .first()
      .evaluate(element => getComputedStyle(element).textDecorationLine),
  ).toBe('underline')

  await renderer.seek(1, {highlighting: 'off'})
  await expect(view).toHaveAttribute('data-highlighting', 'off')
  expect((await tints()).backgrounds).toEqual([])
})

test("side-by-side panes list each revision; with highlighting each marks its own side's changes in their hue, with no sign", async ({
  page,
}) => {
  for (const [progress, document] of [
    [0, before],
    [1, after],
  ] as const) {
    const renderer = await openRenderer(page, {
      renderer: 'api',
      before,
      after,
      comparisonMode: 'side-by-side',
      progress,
      pane: progress === 0 ? 'before' : 'after',
      highlighting: 'off',
    })
    const view = renderer.frame.locator('.api-view')
    expect(await rows(view)).toEqual(
      signatures(document).map(([id, signature]) => ({id, status: [], lines: [`plain:${signature}`], runs: []})),
    )
    expect(await overflow(view)).toBeLessThanOrEqual(0)
  }
  // As a host presents a held pane: at its endpoint, with its side (`pane`).
  const start = await openRenderer(page, {
    renderer: 'api',
    before,
    after,
    comparisonMode: 'side-by-side',
    progress: 0,
    pane: 'before',
    highlighting: 1,
  })
  expect(await rows(start.frame.locator('.api-view'))).toEqual([
    {id: 'hello', status: ['Modified'], lines: ['modified:hello(): string'], runs: []},
    {id: 'legacy', status: ['Removed'], lines: ['removed:legacy(): void'], runs: []},
    {id: 'parse', status: ['Modified'], lines: ['modified:parse(text: string): Node'], runs: []},
    {id: 'stable', status: [], lines: ['plain:stable(): void'], runs: []},
  ])
  const end = await openRenderer(page, {
    renderer: 'api',
    before,
    after,
    comparisonMode: 'side-by-side',
    progress: 1,
    pane: 'after',
    highlighting: 1,
  })
  const hello = (await rows(end.frame.locator('.api-view'))).find(row => row.id === 'hello')
  expect(hello).toEqual({id: 'hello', status: ['Modified'], lines: ['modified:hello(name: string): string'], runs: ['mark:name: string']})
  // A pane draws no sign in its gutter.
  await expect(end.frame.locator('.api-line-mark')).toHaveCount(0)
})

test('selecting a declaration reports it and reflects the host selection', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'api', before, after, comparisonMode: 'diff'})
  const button = renderer.frame.getByRole('button', {name: 'parse'})
  await button.click()
  await expect.poll(async () => (await renderer.state()).selections.at(-1)).toBe('parse')
  await expect(button).toHaveAttribute('aria-pressed', 'true')
  await renderer.select('legacy')
  await expect(renderer.frame.getByRole('button', {name: 'legacy'})).toHaveAttribute('aria-pressed', 'true')
  await expect(button).toHaveAttribute('aria-pressed', 'false')
})

test('an extraction lists declarations with no change decoration', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'api', extraction: after})
  const view = renderer.frame.locator('.api-view')
  expect(await rows(view)).toEqual(signatures(after).map(([id, signature]) => ({id, status: [], lines: [`plain:${signature}`], runs: []})))
  await expect(view.locator('.api-declaration-footer')).toHaveCount(0)
  expect(await overflow(view)).toBeLessThanOrEqual(0)
})

/** A schema of `count` properties, each a row it contains. */
const schemaOf = (count: number) =>
  extraction(
    'api/v0',
    [
      {...declaration('Pet', 'object', 'schema'), label: 'Pet'},
      ...Array.from({length: count}, (_, index) => ({
        ...declaration(`Pet field${index}`, `field${index}: string`, 'property'),
        label: `field${index}`,
      })),
    ],
    Array.from({length: count}, (_, index) => ({
      id: `c${index}`,
      kind: 'contains',
      from: 'Pet',
      to: `Pet field${index}`,
      confidence: 'authoritative' as const,
    })),
  )

test('a long list draws each nested row on one line, closer together', async ({page}) => {
  const height = async (count: number) => {
    const renderer = await openRenderer(page, {renderer: 'api', extraction: schemaOf(count)})
    const row = renderer.frame.locator('[data-entity-id="Pet field3"]')
    await expect(row).toBeVisible()
    const box = await row.boundingBox()
    if (!box) throw new Error('the row has no box')
    return box.height
  }
  const short = await height(5)
  const long = await height(40)
  // A short list's nested row has its qualified name on a second line; a long list's names it on one.
  expect(long).toBeLessThan(short * 0.75)
})

test('a compact name wraps where its row has room, and is a density cut only where wrapping would grow a one-line row', async ({page}) => {
  const prefix = 'Aspire.Hosting.Redis.RedisBuilderExtensions'
  const long = (name: string) => `${prefix}.${name}(IResourceBuilder<RedisCommanderResource>, Int32?, CancellationToken)`
  const tall = Array.from({length: 6}, (_, index) => `System.Int32? port${index}`).join(', ')
  const surface = extraction('api/v0', [
    {id: 'tall', kind: 'method', label: long('WithHostPort'), data: {signature: `public static void WithHostPort(${tall}, ${tall})`}},
    {id: 'flat', kind: 'method', label: long('WithDataVolume'), data: {signature: 'void WithDataVolume()'}},
    ...Array.from({length: 35}, (_, index) => declaration(`filler${index}`, `filler${index}(): void`)),
  ])
  await page.setViewportSize({width: 1280, height: 900})
  const renderer = await openRenderer(page, {renderer: 'api', extraction: surface})
  const name = (id: string) => renderer.frame.locator(`[data-entity-id="${id}"] .entity-link`)
  const lines = (id: string) =>
    name(id).evaluate(button => Math.round(button.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(button).lineHeight)))
  await expect(name('tall')).toBeVisible()
  // Beside a signature of several lines, the name wraps whole: no cut, on more than one line.
  await expect(name('tall')).not.toHaveAttribute('data-projections-cut')
  expect(await lines('tall')).toBeGreaterThan(1)
  expect(await name('tall').evaluate(button => button.scrollWidth <= button.clientWidth)).toBe(true)
  // Beside a one-line signature, wrapping would grow the row: one line, cut on purpose, whole in its title.
  await expect(name('flat')).toHaveAttribute('data-projections-cut', 'density')
  await expect(name('flat')).toHaveAttribute('title', long('WithDataVolume'))
  expect(await lines('flat')).toBe(1)
  // The cut is the button's own ellipsis, where its room ends: its text is one run, no long segment clipped on its own.
  expect(
    await name('flat').evaluate(
      button =>
        button.scrollWidth > button.clientWidth &&
        button.querySelector('.pk-unbreakable-text') !== null &&
        [...button.querySelectorAll('.pk-unbreakable-text')].every(segment => getComputedStyle(segment).display === 'inline'),
    ),
  ).toBe(true)
  // It is cut at its start: its last character is in view, at the button's right edge, and its first is past its left.
  const ends = await name('flat').evaluate(button => {
    const text = button.querySelector('.pk-breakable')
    const nodes = document.createTreeWalker(text ?? button, NodeFilter.SHOW_TEXT)
    const texts: Text[] = []
    for (let node = nodes.nextNode(); node; node = nodes.nextNode()) if (node instanceof Text && node.length) texts.push(node)
    const character = (node: Text | undefined, at: number) => {
      const range = document.createRange()
      if (node) {
        range.setStart(node, at)
        range.setEnd(node, at + 1)
      }
      return range.getBoundingClientRect()
    }
    const first = character(texts[0], 0)
    const lastText = texts.at(-1)
    const last = character(lastText, (lastText?.length ?? 1) - 1)
    const box = button.getBoundingClientRect()
    return {firstHidden: first.left < box.left, lastShown: last.right <= box.right + 1 && last.left >= box.left}
  })
  expect(ends).toEqual({firstHidden: true, lastShown: true})
  // Stacked under its name in a narrow frame, a row is more than a line anyway: the name wraps.
  await page.setViewportSize({width: 390, height: 900})
  await expect(name('flat')).not.toHaveAttribute('data-projections-cut')
  expect(await lines('flat')).toBeGreaterThan(1)
  // Wide again, it is one line again.
  await page.setViewportSize({width: 1280, height: 900})
  await expect(name('flat')).toHaveAttribute('data-projections-cut', 'density')
  // Drawn at a host's scale (a stage zoomed to fit its frame), rows are measured in their own pixels: nothing flips.
  await renderer.frame.locator('body').evaluate(body => {
    body.style.transform = 'scale(0.5)'
    body.style.transformOrigin = '0 0'
  })
  await page.setViewportSize({width: 1240, height: 900})
  await expect(name('tall')).not.toHaveAttribute('data-projections-cut')
  await expect(name('flat')).toHaveAttribute('data-projections-cut', 'density')
})

test("a focus on a declaration past the list's limit opens on the declaration that contains it", async ({page}) => {
  const name = (index: number) => `fn${String(index).padStart(3, '0')}`
  const declarations = Array.from({length: 600}, (_, index) => declaration(name(index), `${name(index)}(): void`))
  // `fn590` is past the 500 the list draws; `fn400`, which contains it, is drawn far below the opening view.
  const holds = {id: 'holds', kind: 'contains', from: name(400), to: name(590), confidence: 'authoritative' as const}
  const inView = (renderer: Awaited<ReturnType<typeof openRenderer>>) =>
    renderer.frame.locator(`[data-entity-id="${name(400)}"]`).evaluate(row => {
      const box = row.getBoundingClientRect()
      const scroller = row.closest('[data-projections-scroll]')?.getBoundingClientRect()
      const [top, bottom] = scroller ? [Math.max(0, scroller.top), Math.min(innerHeight, scroller.bottom)] : [0, innerHeight]
      return box.bottom > top && box.top < bottom
    })
  // A frame of a fixed height, as a host that sizes it gives it: the list scrolls inside it.
  const loose = await openRenderer(page, {
    renderer: 'api',
    extraction: extraction('api/v0', declarations),
    focus: {id: name(590)},
    height: 600,
  })
  expect(await inView(loose), 'with nothing containing it, the view stays where it opens').toBe(false)
  const held = await openRenderer(page, {
    renderer: 'api',
    extraction: extraction('api/v0', declarations, [holds]),
    focus: {id: name(590)},
    height: 600,
  })
  await expect(held.frame.locator(`[data-entity-id="${name(590)}"]`)).toHaveCount(0)
  await expect.poll(() => inView(held)).toBe(true)
})

const renamedBefore = extraction('api/v0', [
  declaration('ClientOptions.retries', 'retries?: number', 'property'),
  declaration('fetchJson', 'export function fetchJson<T>(url: string): Promise<T>'),
  declaration('RequestConfiguration.maximumRedirectsBeforeFailing', 'maximumRedirectsBeforeFailing?: number', 'property'),
])
const renamedAfter = extraction('api/v0', [
  declaration('ClientOptions.retries', 'retries?: number | RetryPolicy', 'property'),
  {...declaration('getJson', 'export function getJson<T>(url: string, signal?: AbortSignal): Promise<T>'), previousIds: ['fetchJson']},
  declaration('RequestConfiguration.maximumRedirectsBeforeFailing', 'maximumRedirectsBeforeFailing?: number | null', 'property'),
])

/** Each declaration's name line as drawn: its name, whether it shows an ellipsis, and where its status parts sit against the row and the frame. */
function nameLines(root: Locator) {
  return root.evaluate(element =>
    [...element.querySelectorAll<HTMLElement>('.api-declaration')].map(row => {
      const name = row.querySelector<HTMLElement>('.entity-link')!
      const box = name.getBoundingClientRect(),
        frame = row.getBoundingClientRect()
      const footer = row.querySelector<HTMLElement>('.api-declaration-footer')!,
        text = footer.querySelector<HTMLElement>('.pk-status-text')
      return {
        id: row.dataset.entityId!,
        title: name.title,
        ellipsis: name.scrollWidth > name.clientWidth + 0.5,
        status: [...footer.querySelectorAll('.pk-status-part')].map(part => {
          const rect = part.getBoundingClientRect()
          return {
            text: part.textContent,
            belowName: rect.top >= box.bottom - 0.5,
            inside: rect.right <= Math.min(frame.right, document.documentElement.clientWidth) + 0.5 && rect.bottom <= frame.bottom + 0.5,
            whole: !text || text.scrollWidth <= text.clientWidth + 0.5,
          }
        }),
      }
    }),
  )
}

test('declaration names, IDs and signatures are drawn in the code font', async ({page}) => {
  const renderer = await openRenderer(page, {renderer: 'api', before: renamedBefore, after: renamedAfter, comparisonMode: 'diff'})
  const {count, proportional} = await renderer.measure<{count: number; proportional: string[]}>('identifiers')
  expect(count).toBeGreaterThan(0)
  expect(proportional).toEqual([])
  const fonts = await renderer.frame.locator('[data-entity-id="getJson"]').evaluate(row => ({
    name: getComputedStyle(row.querySelector('.entity-link')!).fontFamily,
    previous: getComputedStyle(row.querySelector('.api-previous-label del')!).fontFamily,
    signature: getComputedStyle(row.querySelector('pre')!).fontFamily,
    status: getComputedStyle(row.querySelector('.pk-status-part')!).fontFamily,
  }))
  expect(fonts.name).toBe(fonts.signature)
  expect(fonts.previous).toBe(fonts.signature)
  expect(fonts.status).not.toBe(fonts.signature)
})

for (const [mode, width] of [
  ['diff', 390],
  ['diff', 480],
  ['side-by-side', 390],
  ['side-by-side', 480],
] as const) {
  test(`in a ${width}px ${mode} frame status stays whole in each row's footer and long names end in an ellipsis only without room`, async ({
    page,
  }) => {
    const renderer = await openRenderer(page, {
      renderer: 'api',
      before: renamedBefore,
      after: renamedAfter,
      comparisonMode: mode,
      progress: 1,
      highlighting: 1,
      width,
    })
    const lines = await nameLines(renderer.frame.locator('.api-view'))
    expect(lines.map(line => line.id).toSorted()).toEqual([
      'ClientOptions.retries',
      'RequestConfiguration.maximumRedirectsBeforeFailing',
      'getJson',
    ])
    for (const line of lines) {
      expect(line.status.length, line.id).toBeGreaterThan(0)
      for (const part of line.status) {
        expect(part, `${line.id} ${part.text}`).toEqual({text: part.text, belowName: true, inside: true, whole: true})
      }
    }
    expect(lines.find(line => line.id === 'getJson')!.status.map(part => part.text)).toEqual(['Renamed and modified'])
    const long = lines.find(line => line.id === 'RequestConfiguration.maximumRedirectsBeforeFailing')!
    // With status in the footer the name has its line to itself; at 390px it still has no room and truncates.
    expect(long.title).toBe('RequestConfiguration.maximumRedirectsBeforeFailing')
    if (width === 390) expect(long.ellipsis).toBe(true)
    expect(await overflow(renderer.frame.locator('.api-view'))).toBeLessThanOrEqual(0)
  })
}

test("a renamed declaration's long mixed previous label is struck through and ends in an ellipsis before the current name", async ({
  page,
}) => {
  const path = '/v1/organizations/{organization}/members/{member}/permissions'
  const operation = (id: string, label: string, labelParts?: {text: string; format: 'text' | 'code'}[]) => ({
    id,
    kind: 'operation',
    label,
    ...(labelParts ? {labelParts} : {}),
    data: {signature: `${label}(): Permissions`},
  })
  const renamedFrom = extraction('api/v0', [
    operation('GET', `GET ${path}`, [
      {text: 'GET ', format: 'text'},
      {text: path, format: 'code'},
    ]),
  ])
  const renamedTo = extraction('api/v0', [{...operation('listMemberPermissions', 'listMemberPermissions'), previousIds: ['GET']}])
  const renderer = await openRenderer(page, {renderer: 'api', before: renamedFrom, after: renamedTo, comparisonMode: 'diff', width: 390})
  const head = await renderer.frame.locator('[data-entity-id="listMemberPermissions"] .api-declaration-head').evaluate(element => {
    // The previous label's flex item: what shrinks, beside the screen reader's words and the arrow.
    const previous = element.querySelector<HTMLElement>('.api-previous-label > :not(.sr-only, [aria-hidden])')
    const name = element.querySelector('.entity-link')
    if (!previous || !name) return undefined
    return {
      title: previous.title,
      cut: previous.scrollWidth > previous.clientWidth + 0.5,
      apart: previous.getBoundingClientRect().right <= name.getBoundingClientRect().left + 0.5,
      // The strike is inside the box that cuts the label, around its runs, so it reaches them.
      struck: [...previous.querySelectorAll('del')].flatMap(del =>
        [...del.querySelectorAll('[data-projections-label-run]')].map(
          run => `${run.getAttribute('data-projections-label-run')}:${getComputedStyle(del).textDecorationLine}`,
        ),
      ),
    }
  })
  expect(head).toEqual({title: `GET ${path}`, cut: true, apart: true, struck: ['text:line-through', 'code:line-through']})
  expect(await overflow(renderer.frame.locator('.api-view'))).toBeLessThanOrEqual(0)
})

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../fixtures/${name}.json`, import.meta.url), 'utf8')) as typeof before

for (const [mode, width] of [
  ['diff', 1280],
  ['diff', 1100],
  ['side-by-side', 660],
] as const) {
  test(`in a ${width}px ${mode} frame the name column fits every name in full, status in its column or footer`, async ({page}) => {
    const renderer = await openRenderer(page, {
      renderer: 'api',
      before: fixture('http-client-v1'),
      after: fixture('http-client-v2'),
      comparisonMode: mode,
      progress: 1,
      highlighting: 1,
      width,
    })
    const lines = await nameLines(renderer.frame.locator('.api-view'))
    expect(lines.length).toBeGreaterThan(10)
    // Unclassified, a diff wide enough states each row's status in a column after its signature; a pane, or a narrow
    // frame, in the row's footer.
    const column = await renderer.frame
      .locator('.api-declarations')
      .first()
      .evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length > 2)
    if (mode === 'diff' && (page.viewportSize()?.width ?? 0) >= width) expect(column).toBe(true)
    expect(lines.filter(line => line.ellipsis).map(line => line.id)).toEqual([])
    for (const line of lines) {
      for (const part of line.status) {
        expect(part, `${line.id} ${part.text}`).toEqual({text: part.text, belowName: !column, inside: true, whole: true})
      }
    }
    const previous = await renderer.frame
      .locator('.api-previous-label [data-projections-identifier]')
      .evaluateAll(names => names.map(name => name.scrollWidth > name.clientWidth + 0.5))
    expect(previous).not.toContain(true)
  })
}

const compatibilityRules = new URL('../../../comparators/api-compatibility/api-compatibility.comparator.yaml', import.meta.url)

test('a classified comparison states compatibility as text, lists breaking changes first and filters to them', async ({page}) => {
  const [dotnetBefore, dotnetAfter] = [fixture('dotnet-before'), fixture('dotnet-after')]
  const comparison = await compareWithComparator(dotnetBefore, dotnetAfter, compatibilityRules)
  const renderer = await openRenderer(page, {renderer: 'api', before: dotnetBefore, after: dotnetAfter, comparison, comparisonMode: 'diff'})
  const view = renderer.frame.locator('.api-view')
  // The levels are the host's summary bar's facts, each filtering to its changes, with the rules that classified them.
  await expect(view.locator('.api-compatibility-counts, .pk-diff-summary')).toHaveCount(0)
  await expect
    .poll(async () =>
      ((await renderer.state()).summary ?? []).flatMap(item =>
        item.type === 'fact' ? [[item.id, item.count, item.ids?.length, item.description]] : [],
      ),
    )
    .toEqual([
      ['breaking', 8, 8, 'Rules: ApiCompat (default mode), reproduced'],
      ['additive', 8, 8, 'Rules: ApiCompat (default mode), reproduced'],
      ['compatible', 1, 1, 'Rules: ApiCompat (default mode), reproduced'],
    ])
  const levels = () =>
    view
      .locator('[data-entity-id]')
      .evaluateAll(elements => elements.map(row => row.querySelector('.api-compatibility')?.getAttribute('data-compatibility') ?? 'none'))
  const listed = await levels()
  expect(listed.slice(0, 8)).toEqual(Array.from({length: 8}, () => 'breaking'))
  expect(listed.slice(8)).not.toContain('breaking')
  const breaking = view.locator('[data-entity-id]').first()
  await expect(breaking.locator('.api-compatibility')).toHaveText('Breaking')
  await expect(breaking.locator('.api-compatibility [data-icon="breaking"]')).toHaveAttribute('aria-hidden', 'true')
  await expect(breaking.locator('.api-compatibility-reason')).toBeVisible()
  // Code in reasons is marked by the comparator and drawn in the code font; prose stays sans.
  const pay = view.locator('[data-entity-id$="Payments.Client.Pay(System.Decimal,System.String)"] .api-compatibility-reason')
  await expect(pay).toHaveText('Source: Parameter currency was renamed to currencyCode, breaking named arguments')
  expect(
    await pay.evaluate(reason => ({
      code: [...reason.querySelectorAll('code[data-projections-identifier]')].map(code => [
        code.textContent,
        getComputedStyle(code).fontFamily,
      ]),
      prose: getComputedStyle(reason).fontFamily,
    })),
  ).toEqual({
    code: [
      ['currency', expect.stringMatching(/mono/iu)],
      ['currencyCode', expect.stringMatching(/mono/iu)],
    ],
    prose: expect.not.stringMatching(/mono/iu),
  })
  expect(await overflow(view)).toBe(0)

  await renderer.setOptions({breakingOnly: true})
  await expect(view.locator('[data-entity-id]')).toHaveCount(8)
  expect(await levels()).toEqual(Array.from({length: 8}, () => 'breaking'))
})

test("a modified declaration's status takes the modified hue whatever changed, its signature or only its other data", async ({page}) => {
  const tool = (id: string, signature: string, description: string) => ({id, kind: 'function', label: id, data: {signature, description}})
  const renderer = await openRenderer(page, {
    renderer: 'api',
    before: extraction('api/v0', [tool('signature', 'signature(): void', 'Same'), tool('data', 'data(): void', 'Before')]),
    after: extraction('api/v0', [tool('signature', 'signature(force: boolean): void', 'Same'), tool('data', 'data(): void', 'After')]),
    comparisonMode: 'diff',
  })
  const status = (id: string) =>
    renderer.frame.locator(`[data-entity-id="${id}"] .pk-status-part.modified`).evaluate(part => getComputedStyle(part).color)
  await expect(renderer.frame.locator('[data-entity-id="data"] .api-data-changes')).toBeVisible()
  expect(await status('data')).toBe(await status('signature'))
  const muted = await renderer.frame.locator('.api-view').evaluate(view => {
    const probe = view.ownerDocument.createElement('span')
    probe.style.color = 'var(--muted)'
    view.append(probe)
    const color = getComputedStyle(probe).color
    probe.remove()
    return color
  })
  expect(await status('data')).not.toBe(muted)
})

/**
 * A signature's first token too long to break (`pk-unbreakable`) starts its first line, set back by the indent, and has
 * that line's room: it is never cut where it fits there, plain, in the diff's runs or marked in a pane. The signature is
 * narrowed so the token fits its first line, with the indent, but not a further line.
 */
test("a signature's long first token is never cut where its first line fits it", async ({page}) => {
  const route = (signature: string) =>
    extraction('api/v0', [{id: 'route:/reviews POST', kind: 'route', label: 'POST /reviews', data: {signature}}])
  const [was, now] = [route('reviews#create_entry'), route('reviews#create_entry as product_reviews_create_entry')]
  for (const [request, label] of [
    [{before: was, after: now, comparisonMode: 'diff'}, 'diff'],
    [{before: was, after: now, comparisonMode: 'side-by-side', progress: 1}, 'pane'],
    [{extraction: was}, 'plain'],
  ] as const) {
    const renderer = await openRenderer(page, {renderer: 'api', ...request})
    const cut = await renderer.frame
      .locator('.api-signature')
      .last()
      .evaluate(pre => {
        const token = pre.querySelector<HTMLElement>('.pk-unbreakable')
        if (!token) return -1
        const style = getComputedStyle(pre)
        const indent = -Number.parseFloat(style.textIndent)
        const chrome = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight)
        // Room for the token on the first line (content and indent), less than it on a further line.
        pre.style.maxWidth = `${chrome + token.scrollWidth - indent / 2}px`
        return token.scrollWidth - token.clientWidth
      })
    expect(cut, `${label}: has a long first token`).toBeGreaterThanOrEqual(0)
    expect(cut, `${label}: its first token is cut`).toBeLessThanOrEqual(0.5)
  }
})

/**
 * A signature's first token of several segments (the kit's `pk-token`, such as `protocolVersion:`) starts its first line,
 * set back by the indent, and has that line's room, as a long first token does: it never wraps inside where its first
 * line holds it, at its own width or narrowed so it fits that line only with the indent, plain, in the diff and in a
 * pane. Wrapped inside, its second line would hang below the signature's last line, which the label trims, and be drawn
 * over the next row.
 */
test("a signature's first token of several segments never wraps where its first line holds it", async ({page}) => {
  // The row changes in its other data, so its signature is drawn as it is, as an unchanged row's is.
  const field = (deprecated: boolean) =>
    extraction('api/v0', [
      {id: 'extraction:protocolVersion', kind: 'field', label: 'protocolVersion', data: {signature: 'protocolVersion: 0', deprecated}},
    ])
  const [was, now] = [field(false), field(true)]
  for (const [request, label] of [
    [{before: was, after: now, comparisonMode: 'diff'}, 'diff'],
    [{before: was, after: now, comparisonMode: 'side-by-side', progress: 1}, 'pane'],
    [{extraction: was}, 'plain'],
  ] as const) {
    const renderer = await openRenderer(page, {renderer: 'api', ...request})
    const signature = renderer.frame.locator('.api-signature').last()
    for (const width of ['natural', 'first line only'] as const) {
      const lines = await signature.evaluate((pre, narrowed) => {
        const token = pre.querySelector<HTMLElement>('.pk-token')
        if (!token) return -1
        const style = getComputedStyle(pre)
        if (narrowed) {
          const indent = -Number.parseFloat(style.textIndent)
          const chrome = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight)
          token.style.width = 'max-content'
          const whole = token.getBoundingClientRect().width
          token.style.width = ''
          // Room for the token on the first line (content and indent), less than it on a further line.
          pre.style.maxWidth = `${chrome + whole - indent / 2}px`
        }
        return token.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(token).lineHeight)
      }, width === 'first line only')
      expect(lines, `${label}, ${width}: has a first token of several segments`).toBeGreaterThan(0)
      expect(lines, `${label}, ${width}: its first token is on one line`).toBeLessThanOrEqual(1)
    }
  }
})

/**
 * A token longer than its line (a .NET constructor's qualified name and its first parameter's type) breaks at its own
 * break opportunities, inline with the text around it, never as a box of its own: what follows it (`name)`) shares its
 * last line, the signature takes no more lines than its text needs, and every further line, a part's included, starts
 * at the signature's hanging indent.
 */
test('a token longer than its line breaks inline with the text around it, and its further lines keep the hanging indent', async ({
  page,
}) => {
  const [was, now] = [fixture('aspire-redis-before'), fixture('aspire-redis-after')]
  const renderer = await openRenderer(page, {renderer: 'api', before: was, after: now, comparisonMode: 'diff', width: 1280})
  const lines = (id: string) =>
    renderer.frame.locator(`[data-entity-id="${id}"] .api-signature`).evaluate(pre => {
      // Each line's text and where its first character starts, read off the screen.
      const found = new Map<number, {text: string; left: number}>()
      const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? ''
        for (let index = 0; index < text.length; index++) {
          const character = text.charAt(index)
          if (!character.trim() || character === '\u200b' || (pre.querySelector('.api-line-mark')?.contains(node) ?? false)) continue
          const range = document.createRange()
          range.setStart(node, index)
          range.setEnd(node, index + 1)
          const box = range.getBoundingClientRect()
          if (!box.width) continue
          const top = Math.round(box.top)
          const line = found.get(top) ?? {text: '', left: box.left}
          found.set(top, {text: `${line.text}${character}`, left: Math.min(line.left, box.left)})
        }
      }
      const indent = -Number.parseFloat(getComputedStyle(pre).textIndent)
      const start = pre.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(pre).paddingLeft)
      return [...found.entries()]
        .toSorted(([a], [b]) => a - b)
        .map(([, line], index) => ({text: line.text.trim(), at: Math.round(line.left - start + (index === 0 ? indent : 0))}))
    })
  const ctor = 'api:Aspire.Hosting.Redis:M:Aspire.Hosting.ApplicationModel.RedisResource.#ctor'
  const one = await lines(`${ctor}(System.String)`)
  const two = await lines(`${ctor}(System.String,Aspire.Hosting.ApplicationModel.ParameterResource)`)
  for (const [label, drawn] of [
    ['one parameter', one],
    ['two parameters', two],
  ] as const) {
    expect(
      drawn.filter(line => Math.abs(line.at) > 1),
      `${label}: every line starts at the signature's start or its hanging indent`,
    ).toEqual([])
  }
  // Read without its spaces, which draw nothing.
  expect(one.find(line => line.text.endsWith('name)'))?.text, 'what follows the long token shares its last line').toMatch(/Stringname\)$/u)
  // No taller than its text needs: in a desktop's 1280px frame, as many lines as it drew before tokens were kept whole.
  if ((page.viewportSize()?.width ?? 0) >= 1280) {
    expect(one.length, 'one parameter').toBeLessThanOrEqual(2)
    expect(two.length, 'two parameters').toBeLessThanOrEqual(3)
  }
})

/**
 * A changed signature's runs read in source order, each insert in place: read off the screen line by line, left to
 * right, its text is the after signature (the diff, and the After pane), at a desktop's and a phone's width. A short last
 * part (`s, r` gaining `r`) leaves the first part less room than the hanging indent, which it still fills (the first
 * part fills its first line), so its last run never wraps under the inserted one. Each overload of a signature of
 * several, one per line, starts its own line: no part spans a line break.
 */
test("a changed signature's runs read in source order, with each insert in place", async ({page}) => {
  const parameter = (signature: string) =>
    extraction('api/v0', [{id: 'Get-Item.-Recurse', kind: 'parameter', label: '-Recurse', data: {signature}}])
  const overloads = (gained: string) =>
    [
      `def make(name: str, /, *, config: Config | None = None, base: None = None, ${gained}**fields: Any) -> type[Model]`,
      `def make(name: str, /, *, config: Config | None = None, base: type[T], ${gained}**fields: Any) -> type[T]`,
    ].join('\n')
  const cases = [
    ['end', '-Recurse <switch> · alias s', '-Recurse <switch> · alias s, r'],
    ['start', '-Recurse <switch> · alias s', '-Recurse <switch> · alias r, s'],
    ['middle', '-Recurse <switch> · alias s, t', '-Recurse <switch> · alias s, r, t'],
    // Two overloads, one per line, each gaining a parameter: the second starts its own line, `/, *,` and all.
    ['overloads', overloads(''), overloads('validators: dict[str, Callable[..., Any]] | None = None, ')],
  ] as const
  for (const width of [1280, 390]) {
    for (const [where, was, now] of cases) {
      // The diff's merged runs, and a held After pane's runs marked where Before lacks them (as a host presents it).
      for (const [view, request, run] of [
        ['diff', {comparisonMode: 'diff'}, 'ins'],
        ['pane', {comparisonMode: 'side-by-side', progress: 1, pane: 'after', highlighting: 1}, 'mark'],
      ] as const) {
        const renderer = await openRenderer(page, {renderer: 'api', before: parameter(was), after: parameter(now), width, ...request})
        const signature = renderer.frame.locator('.api-signature').last()
        await expect(signature.locator(run), `${where}, ${view}, ${width}px: marks its inserted runs`).not.toHaveCount(0)
        const read = await signature.evaluate(pre => {
          // Each drawn character and where it is, in the order a reader takes them: line by line, then left to right.
          const characters: {text: string; top: number; left: number; height: number}[] = []
          const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const text = node.textContent ?? ''
            for (let index = 0; index < text.length; index++) {
              const character = text.charAt(index)
              if (!character.trim() || character === '\u200b') continue
              const range = document.createRange()
              range.setStart(node, index)
              range.setEnd(node, index + 1)
              const box = range.getBoundingClientRect()
              characters.push({text: character, top: box.top, left: box.left, height: box.height})
            }
          }
          const sameLine = (a: (typeof characters)[number], b: (typeof characters)[number]) =>
            Math.abs(a.top - b.top) < Math.min(a.height, b.height) / 2
          return characters
            .toSorted((a, b) => (sameLine(a, b) ? a.left - b.left : a.top - b.top))
            .map(character => character.text)
            .join('')
        })
        expect(read, `${where}, ${view}, ${width}px`).toBe(now.replaceAll(/\s/gu, ''))
      }
    }
  }
})

/**
 * A string-literal union, as a schema's enum writes it, gaining members: at a desktop's and a phone's width, each run
 * the diff marks is a whole member, never part of an unchanged member nor the `|` beside it, and, at every width its row
 * narrows to, a member's text wraps only between its words, never inside a code such as `4C8P`.
 */
test("a union's added members are marked whole, and its members wrap between their words", async ({page}) => {
  const [was, now] = [fixture('union-members-before'), fixture('union-members-after')]
  for (const width of [1280, 390]) {
    const renderer = await openRenderer(page, {renderer: 'api', before: was, after: now, comparisonMode: 'diff', width})
    const row = (id: string) => renderer.frame.locator(`[data-entity-id="${id}"] .api-signature`)
    const runs = await row('schema:HarnessRequest profile')
      .locator('ins')
      .evaluateAll(marks => marks.map(mark => mark.textContent.trim()))
    // The `|` beside each is only a separator, drawn plain.
    expect(runs, `${width}px`).toEqual(['"trunk-3c8p"', '"trunk-3c12p"', '"trunk-4c12p"'])
    // Every line break across the label union as its row narrows: the two characters either side of each.
    const inside = await row('schema:Harness profile').evaluate(pre => {
      const found = new Set<string>()
      const word = /[\p{L}\p{N}]/u
      for (let room = pre.clientWidth; room >= pre.clientWidth / 4; room -= 8) {
        pre.style.maxWidth = `${room}px`
        const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT)
        let last: {text: string; top: number; height: number} | undefined
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const text = node.textContent ?? ''
          for (let index = 0; index < text.length; index++) {
            const range = document.createRange()
            range.setStart(node, index)
            range.setEnd(node, index + 1)
            const box = range.getBoundingClientRect()
            const character = text.charAt(index)
            if (!box.width || !character.trim()) {
              last = undefined
              continue
            }
            if (last && box.top > last.top + last.height / 2 && word.test(last.text) && word.test(character)) {
              found.add(`${last.text}|${character}`)
            }
            last = {text: character, top: box.top, height: box.height}
          }
        }
      }
      return [...found]
    })
    expect(inside, `${width}px: breaks inside a word`).toEqual([])
  }
})

test("an added or marked run's tokens are underlined like the rest of it, so the change never rests on color alone", async ({page}) => {
  const operation = (signature: string, security: string) => ({
    ...declaration('operation:get', signature, 'operation'),
    data: {signature, attributes: [{name: 'security', value: security}]},
  })
  const [was, now] = [
    extraction('api/v0', [operation('get(itemId) → 200: Item', 'oauth(items:read)')]),
    extraction('api/v0', [operation('get(itemId, includeArchived: ArchiveFilterOptions) → 200: Item', 'oauth(items:read, items:write)')]),
  ]
  // The diff's added runs, and the After pane's marked ones, as a host holds that pane.
  for (const comparisonMode of ['diff', 'side-by-side'] as const) {
    const pane = comparisonMode === 'side-by-side' ? ({pane: 'after', highlighting: 1} as const) : {}
    const renderer = await openRenderer(page, {renderer: 'api', before: was, after: now, comparisonMode, progress: 1, ...pane})
    const words = renderer.frame.locator(':is(.api-attribute-value, .api-signature) :is(ins, mark) :is(.pk-token, .pk-unbreakable-text)')
    // A word's underline is its own where it is a box of its own, or, where it is an inline box, that of the element
    // between it and its run that draws one, which reaches it.
    const drawn = await words.evaluateAll(nodes =>
      nodes.map(node => {
        const run = node.closest('ins, mark')
        const decorated = (element: Element | null) => (element ? getComputedStyle(element).textDecorationLine : 'none')
        let line = decorated(node)
        if (getComputedStyle(node).display === 'inline') {
          for (let element = node.parentElement; element && line === 'none'; element = element === run ? null : element.parentElement) {
            line = decorated(element)
          }
        }
        return `${node.textContent}:${line}`
      }),
    )
    expect(drawn.length, comparisonMode).toBeGreaterThan(0)
    expect(
      drawn.filter(word => !word.endsWith(':underline')),
      comparisonMode,
    ).toEqual([])
  }
})
