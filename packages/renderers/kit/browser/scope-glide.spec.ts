import {expect, test, type Page} from '@playwright/test'
import {build} from 'vite'
import {fileURLToPath} from 'node:url'

/**
 * The page's glide across a switch between Changes and All (`useScopeGlide`) moves only what is its own: it waits for
 * every part still drawing the new scope, even one that starts as another finishes, stops under reduced motion, and
 * leaves a drawing that moves its own view (`ownViewChange`) to its own move. A block only the old scope drew fades out
 * where it was, drawn by the glide once the page has dropped it.
 */
const kit = fileURLToPath(new URL('../', import.meta.url))

let built: Promise<string> | undefined
/** The page: `scope-glide-page.ts` bundled. */
function glidePage() {
  built ??= (async () => {
    const output = await build({
      root: kit,
      configFile: false,
      logLevel: 'warn',
      define: {'process.env.NODE_ENV': '"production"'},
      build: {
        write: false,
        minify: true,
        lib: {entry: 'browser/scope-glide-page.ts', formats: ['iife'], name: 'scopeGlidePage', fileName: () => 'glide.js'},
      },
    })
    const chunks = (Array.isArray(output) ? output : [output]).flatMap(result => ('output' in result ? result.output : []))
    const script = chunks.flatMap(chunk => (chunk.type === 'chunk' ? [chunk.code] : [])).join('\n')
    return `<!doctype html><html><head><style>.striped > li:nth-child(even of .item) { background: rgb(200, 0, 0) } .moded[data-mode="all"] > div { color: rgb(0, 0, 200) } .page.all > [data-entity-id="leaves"] { color: rgb(0, 120, 0) }</style></head><body style="margin:0"><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>`
  })()
  return built
}

/** The host switches to the Changes scope: the glide measures the page as its filter arrives. */
async function switchToChanges(page: Page) {
  await page.evaluate(() => globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: true, ids: null, scope: null}))
}

/** How many animations play on the element `id`, once a microtask has run: running, or stepped a frame at a time (paused). */
async function playing(page: Page, id: string): Promise<number> {
  return page.evaluate(async element => {
    await Promise.resolve()
    return (
      document
        .getElementById(element)
        ?.getAnimations()
        .filter(animation => animation.playState === 'running' || animation.playState === 'paused').length ?? 0
    )
  }, id)
}

test.beforeEach(async ({page}) => {
  await page.setContent(await glidePage())
  // Painted, as a page is before the person switches its scope.
  await page.evaluate(
    () =>
      new Promise<void>(resolve => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            resolve()
          })
        })
      }),
  )
})

test('the glide waits for a part that starts drawing the new scope as another finishes', async ({page}) => {
  await switchToChanges(page)
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: true, b: false}}))
  expect(await playing(page, 'block'), 'waits while a part draws the new scope').toBe(0)
  // In one commit, one part is done and the other starts.
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: true}}))
  expect(await playing(page, 'block'), 'still waits for the part that started').toBe(0)
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}}))
  expect(await playing(page, 'block'), 'glides once every part has drawn it').toBe(1)
})

test('reduced motion stops a glide under way, and one still waiting never starts', async ({page}) => {
  await switchToChanges(page)
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}}))
  expect(await playing(page, 'block'), 'glides').toBe(1)
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: true, pending: {a: false, b: false}}))
  expect(await playing(page, 'block'), 'stopped under reduced motion').toBe(0)
  // Back to All with motion, a part still drawing it, then reduced motion before it lands.
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}}))
  await page.evaluate(() => globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: false, ids: null, scope: null}))
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: false, reducedMotion: false, pending: {a: true, b: false}}))
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: false, reducedMotion: true, pending: {a: true, b: false}}))
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: false, reducedMotion: true, pending: {a: false, b: false}}))
  expect(await playing(page, 'block'), 'lands at once').toBe(0)
})

/** How many paragraphs, and how tall, CSS px, fill the page past a screen for the reader to scroll into. */
const paragraphs = 25
const paragraphHeight = 100
/** How far down the reader scrolls, CSS px, and how tall the content loading above them is. */
const readerScroll = 1000
const loadedHeight = 80
/** How far, CSS px, what the reader looks at may move as content loads above it: rounding only. */
const anchoredSlack = 2

/** The glide root's inline `overflow-anchor`, and whether it is important. */
const anchorStyle = (page: Page) =>
  page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('.page')
    return {value: root?.style.getPropertyValue('overflow-anchor'), priority: root?.style.getPropertyPriority('overflow-anchor')}
  })

test('scroll anchoring is restored after a reversed glide stops', async ({page}) => {
  await page.evaluate(() => document.querySelector<HTMLElement>('.page')?.style.setProperty('overflow-anchor', 'auto', 'important'))
  await switchToChanges(page)
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}}))
  expect(await anchorStyle(page), 'the glide holds the page out of scroll anchoring').toEqual({value: 'none', priority: 'important'})
  // Reversed mid-glide: what the first glide draws leaving fades on as the second glides back.
  await page.evaluate(() => {
    globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: false, ids: null, scope: null})
    globalThis.scopeGlide.render({scoped: false, reducedMotion: false, pending: {a: false, b: false}})
  })
  expect(await anchorStyle(page), 'still held while either glide plays').toEqual({value: 'none', priority: 'important'})
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: false, reducedMotion: true, pending: {a: false, b: false}}))
  await expect
    .poll(() => anchorStyle(page), 'the page anchors as it did once both are stopped')
    .toEqual({value: 'auto', priority: 'important'})
})

test('ordinary content loading anchors the reader once a glide finishes', async ({page}) => {
  await switchToChanges(page)
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}}))
  expect(await anchorStyle(page), 'held while the glide plays').toEqual({value: 'none', priority: 'important'})
  await expect.poll(() => anchorStyle(page), 'the hold is gone once the glide finishes').toEqual({value: '', priority: ''})
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.page') ?? document.body).overflowAnchor)).toBe('auto')
  const moved = await page.evaluate(
    async ({count, height, scrolled, loaded}) => {
      const root = document.querySelector('.page')
      if (!root) return Number.NaN
      const paragraph = (tall: number) => {
        const added = document.createElement('p')
        added.style.cssText = `height: ${tall}px; margin: 0`
        return added
      }
      for (let index = 0; index < count; index++) root.append(paragraph(height))
      const frame = () =>
        new Promise(resolve => {
          requestAnimationFrame(resolve)
        })
      document.scrollingElement?.scrollTo(0, scrolled)
      await frame()
      const read = [...root.querySelectorAll(':scope > p')].find(added => added.getBoundingClientRect().top >= 0)
      const before = read?.getBoundingClientRect().top ?? Number.NaN
      // Content loading above the reader, as an image or a late part does.
      root.prepend(paragraph(loaded))
      await frame()
      return Math.abs((read?.getBoundingClientRect().top ?? Number.NaN) - before)
    },
    {count: paragraphs, height: paragraphHeight, scrolled: readerScroll, loaded: loadedHeight},
  )
  expect(moved, 'what the reader looks at stays where it was').toBeLessThan(anchoredSlack)
})

test("the glide leaves a drawing's own move playing", async ({page}) => {
  await switchToChanges(page)
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}}))
  expect(await playing(page, 'block'), 'the page glides').toBe(1)
  expect(await playing(page, 'own'), 'the drawing moves its own view').toBe(1)
})

for (const scale of [0.75, 1, 1.25]) {
  test(`a ghost layer under a fractional-width root at scale ${scale} does not widen the document`, async ({page}) => {
    const {before, after, ghost} = await page.evaluate(scaleFactor => {
      const root = document.querySelector<HTMLElement>('.page')
      if (!root) throw new Error('The glide page is missing')
      root.style.width = '199.5px'
      root.style.transform = `scale(${scaleFactor})`
      root.style.transformOrigin = '0 0'
      const beforeWidth = document.documentElement.scrollWidth
      globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: true, ids: null, scope: null})
      globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
      return {
        before: beforeWidth,
        after: document.documentElement.scrollWidth,
        ghost: document.querySelector('[data-projections-glide-ghosts]') !== null,
      }
    }, scale)
    expect(ghost, 'the departing blocks draw in a ghost layer').toBe(true)
    expect(after, 'the ghost layer does not increase horizontal scroll').toBe(before)
  })
}

test('a block only the old scope drew fades out where it was, then is gone', async ({page}) => {
  const was = await page.evaluate(() => document.getElementById('leaves')?.getBoundingClientRect().top ?? Number.NaN)
  await switchToChanges(page)
  // Read in the task that draws the new scope, and a frame later: the page has dropped it; the glide draws it leaving.
  const {start, later} = await page.evaluate(async () => {
    const ghost = () => {
      const drawn = document.querySelector('[data-projections-glide-ghosts] [data-entity-id="leaves"]')
      if (!drawn) return undefined
      const animations = drawn.getAnimations()
      return {
        top: drawn.getBoundingClientRect().top,
        opacity: Number(getComputedStyle(drawn).opacity),
        id: drawn.id,
        inert: drawn.closest('[inert]') !== null,
        animations: animations.length,
      }
    }
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    const first = ghost()
    // Read once the glide has stepped a third of its way, frame by frame, however few frames a slow machine paints in
    // a given time: by then it is fading.
    const [animation] = document.querySelector('[data-projections-glide-ghosts] [data-entity-id="leaves"]')?.getAnimations() ?? []
    const third = Number(animation?.effect?.getTiming().duration) / 3
    await new Promise<void>(resolve => {
      const step = () => {
        if (!animation || animation.playState === 'finished' || Number(animation.currentTime) >= third) resolve()
        else requestAnimationFrame(step)
      }
      requestAnimationFrame(step)
    })
    return {start: first, later: ghost()}
  })
  expect(await page.locator('#leaves').count(), 'the page no longer draws it').toBe(0)
  expect(start, 'drawn leaving').toBeDefined()
  expect(Math.abs((start?.top ?? Number.NaN) - was), 'where it was').toBeLessThan(2)
  expect(start?.opacity, 'whole as the move starts').toBeGreaterThan(0.99)
  expect(start?.id, 'not the page’s own element').toBe('')
  expect(start?.inert, 'out of reach of focus and pointer').toBe(true)
  expect(later?.opacity ?? 0, 'fading on the way').toBeLessThan(0.99)
  await expect(page.locator('[data-projections-glide-ghosts]'), 'gone once the glide ends').toHaveCount(0, {timeout: 5000})
})

test('what leaves is drawn as it was: through a wrapper, at its scale, in its place in a list, as faint, clipped, styled', async ({
  page,
}) => {
  const read = (id: string) =>
    page.evaluate(entity => {
      const element = document.querySelector(`[data-entity-id="${entity}"]`)
      return element ? {width: element.getBoundingClientRect().width, background: getComputedStyle(element).backgroundColor} : undefined
    }, id)
  const was = {shrunk: await read('shrunk'), striped: await read('striped')}
  await switchToChanges(page)
  const ghosts = await page.evaluate(() => {
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    const ghost = (id: string) => document.querySelector(`[data-projections-glide-ghosts] [data-entity-id="${id}"]`)
    const shrunk = ghost('shrunk')?.getBoundingClientRect()
    const striped = ghost('striped')
    const faint = ghost('faint')
    const clipped = ghost('clipped')
    const moded = ghost('moded')
    const ownClip = ghost('own-clip')
    const leaves = ghost('leaves')
    const ownMask = ghost('own-mask')
    return {
      ownMask: ownMask
        ? [
            getComputedStyle(ownMask).clipPath,
            getComputedStyle(ownMask).maskImage,
            getComputedStyle(ownMask).maskSize,
            getComputedStyle(ownMask).maskPosition,
          ]
        : undefined,
      named: document.querySelectorAll('[data-renderer="glide"]').length,
      ownClip: ownClip ? [getComputedStyle(ownClip).clipPath, getComputedStyle(ownClip).maskSize] : undefined,
      leaves: leaves ? getComputedStyle(leaves).color : undefined,
      clipped: clipped ? getComputedStyle(clipped).clipPath : undefined,
      moded: moded ? getComputedStyle(moded).color : undefined,
      wrapped: ghost('wrapped') !== null,
      shrunk: shrunk?.width,
      striped: striped ? getComputedStyle(striped).backgroundColor : undefined,
      faint: faint ? Number(getComputedStyle(faint).opacity) : undefined,
    }
  })
  expect(ghosts.wrapped, 'a block whose wrapper drew no box').toBe(true)
  expect(Math.abs((ghosts.shrunk ?? 0) - (was.shrunk?.width ?? Number.NaN)), 'at the scale it was drawn').toBeLessThan(1)
  expect(was.striped?.background, 'striped as the second of its list').toBe('rgb(200, 0, 0)')
  expect(ghosts.striped, 'still the second of its list').toBe('rgb(200, 0, 0)')
  expect(ghosts.faint, 'no more present than it was').toBeLessThanOrEqual(0.51)
  expect(ghosts.clipped, 'clipped as what it sat in clipped it').toContain('150px')
  expect(ghosts.moded, 'styled by what it sat in as that was then').toBe('rgb(0, 0, 200)')
  expect(ghosts.ownClip?.[0], 'its own clip kept').toBe('inset(0px 0px 5px)')
  expect(ghosts.ownClip?.[1], 'and clipped as what held it clipped it').toBe('50px 20px')
  expect(ghosts.leaves, 'styled through the page root, as it was').toBe('rgb(0, 120, 0)')
  expect(ghosts.named, 'the layer names nothing the root names it by').toBe(1)
  expect(ghosts.ownMask?.[0], 'its own clip kept beside its mask').toBe('inset(0px 0px 5px)')
  expect
    .soft(ghosts.ownMask?.[1], 'its own mask kept, under the mask of what held it')
    .toMatch(/^linear-gradient\(.*\), linear-gradient\(.*rgba\(0, 0, 0, 0\)\)$/u)
  expect(ghosts.ownMask?.[2]?.split(',')[0], 'clipped as what held it clipped it').toBe('50px 20px')
  expect(ghosts.ownMask?.[3], 'its own mask where it was').toBe('0px 0px, 5px 0px')
})

test('what leaves keeps what it refers to inside it, and a block inside a scaled one keeps its size', async ({page}) => {
  const part = () => page.evaluate(() => document.querySelector('[data-entity-id="halved-part"]')?.getBoundingClientRect().width)
  const was = await part()
  await switchToChanges(page)
  const ghost = await page.evaluate(() => {
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    const layer = document.querySelector('[data-projections-glide-ghosts]')
    const arc = layer?.querySelector('[data-entity-id="arced"] textPath')?.getAttribute('href') ?? ''
    return {
      arc: arc.startsWith('#') && layer?.querySelector(`[id="${arc.slice(1)}"]`)?.tagName === 'path',
      pageArc: document.querySelectorAll('[id="arc"]').length,
      part: layer?.querySelector('[data-entity-id="halved-part"]')?.getBoundingClientRect().width,
    }
  })
  expect(ghost.arc, 'its name still runs along its own arc').toBe(true)
  expect(ghost.pageArc, 'the page has no second element of an ID').toBe(0)
  expect(Math.abs((ghost.part ?? 0) - (was ?? Number.NaN)), 'drawn as wide as it was').toBeLessThan(1)
})

test('a block closing into its fold is clipped where what held it clipped it, however far it moves', async ({page}) => {
  await switchToChanges(page)
  const frames = await page.evaluate(() => {
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    const ghost = document.querySelector('[data-projections-glide-ghosts] [data-entity-id="folded"]')
    const [animation] = ghost?.getAnimations() ?? []
    const keyframes = animation?.effect instanceof KeyframeEffect ? animation.effect.getKeyframes() : []
    return keyframes.map(frame => [String(frame.translate), String(frame.maskPosition)])
  })
  expect(frames.length, 'drawn leaving').toBeGreaterThan(1)
  expect(frames[0], 'where it was').toEqual(['0px', '0px 0px'])
  // The box that held it glides with the page; the ghost moves with it and 20 px further, into its fold. Its mask goes
  // 20 px up on it, so the clip moves as the box does, not as the ghost does.
  // Read as numbers: an engine may draw a hair off a whole pixel.
  const [maskX = Number.NaN, maskY = Number.NaN] = (frames.at(-1)?.[1] ?? '').split(' ').map(Number.parseFloat)
  expect(maskX, 'the clip moving with what made it, across').toBeCloseTo(0, 2)
  expect(maskY, 'the clip moving with what made it, down').toBeCloseTo(-20, 2)
  expect(frames.at(-1)?.[0], 'into its fold').not.toBe('0px')
})

test('past the limit of blocks drawn leaving, those in view are drawn first', async ({page}) => {
  await page.evaluate(() => globalThis.scopeGlide.render({scoped: false, reducedMotion: false, pending: {a: false, b: false}, many: true}))
  await switchToChanges(page)
  const near = await page.evaluate(() => {
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}, many: true})
    // Drawn leaving: a copy of it that fades out, not a hidden stand-in for its place.
    return (document.querySelector('[data-projections-glide-ghosts] [data-entity-id="near"]')?.getAnimations().length ?? 0) > 0
  })
  expect(near, 'the block in view, after 400 out of it, is drawn leaving').toBe(true)
})

test('a page with more elements than a glide measures still glides each item, both ways', async ({page}) => {
  // 4,500 elements holding no item below the rest: past the limit, each such block is measured without what it holds.
  const drawn = (scoped: boolean) => ({scoped, reducedMotion: false, pending: {a: false, b: false}, crowded: true})
  await page.evaluate(all => globalThis.scopeGlide.render(all), drawn(false))
  await switchToChanges(page)
  const leaving = await page.evaluate(changes => {
    globalThis.scopeGlide.render(changes)
    return (document.querySelector('[data-projections-glide-ghosts] [data-entity-id="leaves"]')?.getAnimations().length ?? 0) > 0
  }, drawn(true))
  expect(await playing(page, 'block'), 'glides to Changes').toBe(1)
  expect(leaving, 'what only All drew fades out').toBe(true)
  // Landed, so the switch back starts from Changes: an engine that hasn't drawn a frame of the glide still draws the
  // block where All had it, with nowhere to move.
  await page.evaluate(() => {
    for (const animation of document.getAnimations()) animation.finish()
  })
  await page.evaluate(() => globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: false, ids: null, scope: null}))
  // The striped list held no item in Changes, so the glide measured it without what it holds, room allowing; in All it
  // holds one again, which fades in, while what it held in both stays, the row below gliding down to make room.
  const back = await page.evaluate(all => {
    globalThis.scopeGlide.render(all)
    const list = document.querySelector('.page .striped')
    const plays = (element: Element | null | undefined, property: string) =>
      element
        ?.getAnimations()
        .some(
          animation => animation.effect instanceof KeyframeEffect && animation.effect.getKeyframes().some(frame => property in frame),
        ) ?? false
    const late = document.querySelector('.page .late')
    return {
      late: plays(late?.querySelector('[data-entity-id="late"]'), 'opacity'),
      // Each row the late list held in Changes, pushed down a row by the item at its top: whether it moves or fades.
      lateRows: [...(late?.querySelectorAll('li:not([data-entity-id])') ?? [])].filter(
        item => plays(item, 'opacity') || plays(item, 'translate'),
      ).length,
      returning: plays(list?.querySelector('[data-entity-id="striped"]'), 'opacity'),
      kept: [...(list?.querySelectorAll('li:not([data-entity-id])') ?? [])].map(item => [plays(item, 'opacity'), plays(item, 'translate')]),
    }
  }, drawn(false))
  expect(await playing(page, 'block'), 'glides back to All').toBe(1)
  expect(back.returning, 'what the list holds again fades in').toBe(true)
  // The crowd left too little room to look inside the late list in Changes, so it was measured whole: the item All
  // gives it fades in, and what it held moves with it, neither fading in nor moving on its own.
  expect(back.late, 'the item the list measured whole gains fades in').toBe(true)
  expect(back.lateRows, 'what that list held moves with it').toBe(0)
  expect(back.kept, 'what the list held in both stays, the row below it gliding down').toEqual([
    [false, false],
    [false, false],
    [false, true],
  ])
})

test('a switch reversed mid-fade takes away the ghost of what comes back, and only that', async ({page}) => {
  await switchToChanges(page)
  const drawn = await page.evaluate(() => {
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: false, ids: null, scope: null})
    globalThis.scopeGlide.render({scoped: false, reducedMotion: false, pending: {a: false, b: false}})
    const visible = (id: string) =>
      [...document.querySelectorAll(`[data-entity-id="${id}"]`)].filter(element => element.checkVisibility({visibilityProperty: true}))
        .length
    return {leaves: visible('leaves'), regioned: visible('regioned')}
  })
  expect(drawn.leaves, 'drawn once, not with its ghost too').toBe(1)
  expect(drawn.regioned, 'an item in a region drawn leaving, drawn once').toBe(1)
})

test('a block drawn leaving stays gone once its fade ends, until the glide takes it away', async ({page}) => {
  await switchToChanges(page)
  const ended = await page.evaluate(async () => {
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    const drawn = document.querySelector('[data-projections-glide-ghosts] [data-entity-id="leaves"]')
    const [animation] = drawn?.getAnimations() ?? []
    if (!drawn || !animation) return undefined
    await animation.finished
    // Read as soon as its fade ends, before the glide removes it: a frame drawn now would draw it so.
    return {opacity: Number(getComputedStyle(drawn).opacity), drawn: drawn.isConnected}
  })
  expect(ended, 'drawn leaving').toBeDefined()
  expect(ended?.drawn ? ended.opacity : 0, 'gone, not whole again').toBe(0)
})

test('a scope that arrives before the page is first painted lands at once', async ({page}) => {
  // In one task, as a host replays its scope just after its first message: mounted, then switched, nothing painted.
  await page.evaluate(() => {
    globalThis.scopeGlide.remount({scoped: false, reducedMotion: false, pending: {a: false, b: false}})
    globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: true, ids: null, scope: null})
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
  })
  expect(await playing(page, 'block'), 'lands at once').toBe(0)
})

test('a scope that arrives once only the placeholder is painted lands at once, and the opened view then glides', async ({page}) => {
  // The shell paints a placeholder while its first document is modeled; a browser may paint it between the host's
  // first message and its scope, replayed after it.
  await page.evaluate(async () => {
    globalThis.scopeGlide.remount({scoped: false, reducedMotion: false, pending: {a: false, b: false}, opened: false})
    for (let frame = 0; frame < 3; frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }
    globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: true, ids: null, scope: null})
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}, opened: true})
  })
  expect(await playing(page, 'block'), 'lands at once').toBe(0)
  // Once the view itself is painted, a switch is one the person saw.
  await page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame++) {
      await new Promise(resolve => {
        requestAnimationFrame(resolve)
      })
    }
    globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: false, ids: null, scope: null})
    globalThis.scopeGlide.render({scoped: false, reducedMotion: false, pending: {a: false, b: false}, opened: true})
  })
  expect(await playing(page, 'block'), 'glides').toBeGreaterThan(0)
})

test('a block drawn at its own scale starts its glide where it was, not part of the way', async ({page}) => {
  const top = () => page.evaluate(() => document.getElementById('scaled')?.getBoundingClientRect().top ?? Number.NaN)
  const was = await top()
  await switchToChanges(page)
  // Read in the task that draws the new scope: a slow machine may draw frames of the glide before a later read.
  const started = await page.evaluate(() => {
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    return document.getElementById('scaled')?.getBoundingClientRect().top ?? Number.NaN
  })
  expect(Math.abs(started - was), 'drawn where it was as the glide starts').toBeLessThan(2)
})

test('a glide starts where the block was and moves on a step a frame, however long a frame takes', async ({page}) => {
  // Read in the frames themselves: a test reading between frames would see however many more a slow machine drew.
  const {was, first, next} = await page.evaluate(async () => {
    const top = () => document.getElementById('block')?.getBoundingClientRect().top ?? Number.NaN
    const start = top()
    globalThis.scopeGlide.send({type: 'filter', query: '', changesOnly: true, ids: null, scope: null})
    globalThis.scopeGlide.render({scoped: true, reducedMotion: false, pending: {a: false, b: false}})
    const inFrame = () =>
      new Promise<number>(resolve => {
        requestAnimationFrame(() => {
          resolve(top())
        })
      })
    const drawn = await inFrame()
    // A frame 400 ms late, as on a busy machine, whose frame clock then leaps: on that clock the glide would be all but
    // over in the next frame; it goes on a step.
    await new Promise<void>(resolve => {
      setTimeout(() => {
        const until = performance.now() + 400
        while (performance.now() < until);
        resolve()
      })
    })
    return {was: start, first: drawn, next: await inFrame()}
  })
  expect(Math.abs(first - was), 'drawn where it was in its first frame').toBeLessThan(2)
  // The block goes 200 px up.
  expect(was - next, 'part of the way in the next frame').toBeLessThan(100)
})
