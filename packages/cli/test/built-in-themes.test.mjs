// The CLI's copy of the built-in themes (src/view/built-in-themes.generated.json), which scripts/built-in-themes.mjs
// writes from host core's registry: it must be current, so the CLI and the pages name the same themes.
import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {test} from 'node:test'
import {fileURLToPath} from 'node:url'

test("the CLI's copy of the built-in themes is current", () => {
  const script = fileURLToPath(new URL('../scripts/built-in-themes.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, '--check'], {encoding: 'utf8'})
  assert.equal(result.status, 0, result.stderr)
})
