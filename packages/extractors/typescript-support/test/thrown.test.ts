import assert from 'node:assert/strict'
import {mkdir, mkdtemp, realpath, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import test from 'node:test'
import {thrownAt} from '../src/nestjs/thrown.ts'

/** A repository whose files exist, as a stack names them, and an error thrown with `frames` as its stack. */
async function repository(t: test.TestContext, files: string[]) {
  const root = path.join(await realpath(await mkdtemp(path.join(tmpdir(), 'thrown-'))), 'app (copy)')
  t.after(() => rm(path.dirname(root), {recursive: true, force: true}))
  for (const file of files) {
    await mkdir(path.dirname(path.join(root, file)), {recursive: true})
    await writeFile(path.join(root, file), '')
  }
  const thrown = (message: string, frames: string[]): Error => {
    const error = new TypeError(message)
    error.stack = [`TypeError: ${message}`, ...frames].join('\n')
    return error
  }
  return {root, at: (file: string) => path.join(root, file), thrown}
}

test('a load failure is placed at the first frame in the repository, however the frame is written', async t => {
  const {root, at, thrown} = await repository(t, ['node_modules/pkg/index.js', 'src/modern.mjs', 'src/broken.ts'])
  const message = "Cannot read properties of undefined (reading 'prototype')"
  const cases: [string, object][] = [
    [`    at Object.<anonymous> (${at('node_modules/pkg/index.js')}:37:35)`, {path: 'node_modules/pkg/index.js', line: 37, column: 35}],
    // A path that holds " (", bare and named.
    [`    at ${at('node_modules/pkg/index.js')}:4:18`, {path: 'node_modules/pkg/index.js', line: 4, column: 18}],
    [`    at async ${pathToFileURL(at('src/modern.mjs')).href}:3:7`, {path: 'src/modern.mjs', line: 3, column: 7}],
    [`    at async load (${pathToFileURL(at('src/modern.mjs')).href}:5:1)`, {path: 'src/modern.mjs', line: 5, column: 1}],
    // Node ran a TypeScript source compiled, so its line isn't the source's.
    [`    at Object.<anonymous> (${at('src/broken.ts')}:2:30)`, {path: 'src/broken.ts'}],
  ]
  for (const [frame, place] of cases) {
    const error = thrown(message, [
      '    at node:internal/modules/cjs/loader:1:1',
      `    at Module._compile (/elsewhere/loader.js:9:9)`,
      frame,
    ])
    assert.deepEqual(thrownAt(error, [root]), place, frame)
  }
  // Nothing in the repository, or not an Error: no place.
  assert.deepEqual(thrownAt(thrown(message, ['    at node:internal/main:1:1']), [root]), {})
  assert.deepEqual(thrownAt('not an error', [root]), {})
})

test('text in a message shaped like a frame is never read as one', async t => {
  const {root, at, thrown} = await repository(t, ['pj-canary-token.js', 'node_modules/pkg/index.js'])
  const forged = `oops\n    at ${at('pj-canary-token.js')}:1:1`
  assert.deepEqual(thrownAt(thrown(forged, [`    at ${at('node_modules/pkg/index.js')}:2:3`]), [root]), {
    path: 'node_modules/pkg/index.js',
    line: 2,
    column: 3,
  })
  // A library read the stack, then changed the message: the stack no longer says where the message ends.
  const error = thrown(forged, [])
  error.message = `While loading: ${error.message}`
  assert.deepEqual(thrownAt(error, [root]), {})
})
