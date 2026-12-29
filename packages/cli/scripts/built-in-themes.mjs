#!/usr/bin/env node
// Writes the CLI's copy of the built-in themes (host core's src/built-in-themes.ts), which it embeds to check `--theme`
// and to name the themes in its help, so the CLI and the pages share one registry (decision 0079).
//
//   node packages/cli/scripts/built-in-themes.mjs          write it
//   node packages/cli/scripts/built-in-themes.mjs --check  fail when it is stale
import {readFileSync, writeFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {builtInThemes} from '../../host/core/src/built-in-themes.ts'

const out = fileURLToPath(new URL('../src/view/built-in-themes.generated.json', import.meta.url))
const text = `${JSON.stringify(builtInThemes, null, 2)}\n`

if (process.argv.includes('--check')) {
  let current = ''
  try {
    current = readFileSync(out, 'utf8')
  } catch {
    // Missing: stale.
  }
  if (current !== text) {
    console.error(`${out} is stale: run node packages/cli/scripts/built-in-themes.mjs`)
    process.exit(1)
  }
} else {
  writeFileSync(out, text)
}
