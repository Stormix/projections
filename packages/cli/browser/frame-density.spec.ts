// A renderer frame in a process of its own lays itself out at its own width under this suite's browser setup. From
// Chromium 159, such a frame lays itself out at its size times the browser's own density divided by the density the
// page emulates (`deviceScaleFactor`), so at 2× in headless Chromium, which draws at 1×, an `--html` page's renderer
// frame lays itself out at half its width and draws only its left half (microsoft/playwright#44446). The renderer
// frames of an `--html` page, a sandboxed Blob document opened from disk, are such frames; the harness's and the
// Storybook hosts' are in the page's process. This fails when a project here emulates a density its browser doesn't
// draw at: emulate 1×, as `Desktop Chrome` does, or launch Chromium at the density the page emulates
// (`--force-device-scale-factor`), as the CLI's `--png` does.
import {test, expect} from '@playwright/test'
import {writeFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'

/** The smallest such page: opened from disk, with one sandboxed frame made from a Blob document. */
const framed = `<!doctype html><body style="margin:0"><script>
const frame = document.createElement('iframe')
frame.sandbox = 'allow-scripts'
frame.style.cssText = 'display:block;width:100%;height:200px;border:0'
frame.src = URL.createObjectURL(new Blob(['<!doctype html><p>A renderer</p>'], {type: 'text/html'}))
document.body.append(frame)
</script></body>`

test('a sandboxed frame in a process of its own lays itself out at its own width', async ({page, browserName}, info) => {
  const file = info.outputPath('framed.html')
  writeFileSync(file, framed)
  await page.goto(pathToFileURL(file).href)
  await expect.poll(() => page.frames().length).toBe(2)
  if (browserName === 'chromium') {
    // Out of process, as Chromium runs it today; if it stops, this checks nothing and says so.
    const session = await page.context().newCDPSession(page)
    const outOfProcess = async () =>
      (await session.send('Target.getTargets')).targetInfos.some(target => target.type === 'iframe' && target.url.startsWith('blob:'))
    await expect.poll(outOfProcess, 'Chromium runs the frame in a process of its own').toBe(true)
  }
  const frame = page.frames()[1]
  const width = await page.locator('iframe').evaluate(element => element.clientWidth)
  await expect.poll(() => frame?.evaluate(() => innerWidth), `the frame is ${width} CSS px wide`).toBe(width)
})
