// Writes the lists of look and behavior checks into off-system.md, beside the testing README, between its check-groups
// markers, from their one source, src/checks/groups.ts; the README and the renderer checks
// (docs/guides/renderer-checks.md) link to them. With --check, writes nothing and fails if they're out of date.
// Usage: node packages/renderers/testing/scripts/check-groups.mjs [--check]
import {spawnSync} from 'node:child_process'
import {readFileSync, writeFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join, relative, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {behaviorChecks, lookChecks} from '../src/checks/groups.ts'

const testing = join(dirname(fileURLToPath(import.meta.url)), '..')
const root = join(testing, '..', '..', '..')
const guides = [join(testing, 'off-system.md')]
const [start, end] = ['<!-- check-groups:start -->', '<!-- check-groups:end -->']

// The formatter's own script, run by this Node: npm's `.bin` shims aren't executables on Windows.
const oxfmt = join(dirname(createRequire(join(root, 'package.json')).resolve('oxfmt/package.json')), 'bin', 'oxfmt')

/** `text` as the repository's formatter writes the file at `path`. */
function formatted(path, text) {
  // Relative and with forward slashes, as oxfmt matches its configuration's paths on any platform.
  const file = relative(root, path).split(sep).join('/')
  const result = spawnSync(process.execPath, [oxfmt, `--stdin-filepath=${file}`], {input: text, encoding: 'utf8', cwd: root})
  if (result.status !== 0) throw new Error(`oxfmt couldn't format ${file}: ${result.stderr}`)
  return result.stdout
}

const listed = ids =>
  ids
    .toSorted()
    .map(id => `\`${id}\``)
    .join(', ')

const region = [
  start,
  '',
  `- **Look**, which pass a marked subtree by and list it: ${listed(lookChecks)}.`,
  `- **Behavior**, which hold a marked subtree too: ${listed(behaviorChecks)}.`,
  '',
  end,
].join('\n')

const written = guides.map(path => {
  const text = readFileSync(path, 'utf8')
  const [from, to] = [text.indexOf(start), text.indexOf(end)]
  if (from < 0 || to < from) throw new Error(`${relative(root, path)} has no ${start} … ${end} region`)
  return [path, formatted(path, text.slice(0, from) + region + text.slice(to + end.length))]
})
const stale = written.filter(([path, text]) => readFileSync(path, 'utf8') !== text).map(([path]) => relative(root, path))
if (process.argv.includes('--check')) {
  if (stale.length) {
    console.error(
      `Out of date with src/checks/groups.ts: ${stale.join(', ')}. Run node packages/renderers/testing/scripts/check-groups.mjs`,
    )
    process.exit(1)
  }
} else {
  for (const [path, text] of written) writeFileSync(path, text)
  console.log(stale.length ? `Wrote ${stale.join(', ')}` : 'Up to date')
}
