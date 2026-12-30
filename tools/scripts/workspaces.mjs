import {execFileSync} from 'node:child_process'
import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const [task, ...options] = process.argv.slice(2)
if (!['build', 'test', 'test:browser', 'typecheck'].includes(task)) throw new Error('Expected build, test, test:browser or typecheck')
// `--except <directories>` (comma- or space-separated, relative to the root) leaves out workspaces that run elsewhere,
// such as the browser suites CI shards across jobs. Dependency order is unchanged. `--keep-going` runs every
// workspace's task after one fails and then fails naming each that did, as a CI job that reports every failure needs.
const keepGoing = options.includes('--keep-going')
const rest = options.filter(option => option !== '--keep-going')
if (rest.length && (rest.length !== 2 || rest[0] !== '--except')) throw new Error('Expected only --except <directories> and --keep-going')
const except = new Set(
  (rest[1] ?? '')
    .split(/[\s,]+/u)
    .filter(Boolean)
    .map(directory => resolve(root, directory)),
)
// PROJECTIONS_BROWSERS (comma-separated, such as `chromium`) limits test:browser to those browsers: a Playwright suite
// runs the projects named for them (CI's pull requests run Chromium alone, CONTRIBUTING.md#what-ci-runs); a suite that
// launches browsers itself reads the variable.
const browsers = (process.env.PROJECTIONS_BROWSERS ?? '').split(',').filter(Boolean)
// Whether a script's last command, which npm gives the arguments after `--`, is `playwright test`.
const playwright = script =>
  /^playwright test(?:\s|$)/u.test(
    script
      .trim()
      .split(/\s*&&\s*/u)
      .at(-1) ?? '',
  )
const npm = process.env.npm_execpath
if (!npm) throw new Error('Run workspace tasks through npm run build, test or typecheck')
// Workspace entries are literal directories or a single trailing `/*` level.
const directories = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).workspaces.flatMap(pattern => {
  if (!pattern.endsWith('/*')) return [resolve(root, pattern)]
  const parent = resolve(root, pattern.slice(0, -2))
  return existsSync(parent)
    ? readdirSync(parent, {withFileTypes: true})
        .filter(entry => entry.isDirectory())
        .map(entry => resolve(parent, entry.name))
    : []
})
const packages = new Map()
const unknown = [...except].filter(directory => !directories.includes(directory))
if (unknown.length) throw new Error(`Not workspaces: ${unknown.join(', ')}`)
for (const directory of directories) {
  const path = resolve(directory, 'package.json')
  if (!existsSync(path)) continue
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  if (packages.has(manifest.name)) throw new Error(`Duplicate workspace ${manifest.name}`)
  packages.set(manifest.name, {...manifest, directory})
}
// On Windows, Node 24 and 26 can abort a process that has finished its work, as it exits: a V8 thread frees an
// external Buffer (Rollup's parser makes one for each module a renderer's `vite build` reads) and wakes the handle Node
// is closing, `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`, which exits with 0xC0000409
// (nodejs/node#67417, fixed in no release yet). A build's output is complete by then and building again rewrites it,
// so a build that ends that way runs once more. Remove this once .node-version names a release with the fix.
const exitAssertion = 0xc0000409
/** Whether a workspace build ended in Node's exit assertion on Windows, so running it again is safe. */
const exitedByAssertion = error => task === 'build' && process.platform === 'win32' && error?.status === exitAssertion
const done = new Set()
const failed = []
const visiting = new Set()
function run(name) {
  if (done.has(name)) return
  if (visiting.has(name)) throw new Error(`Workspace dependency cycle at ${name}`)
  visiting.add(name)
  const manifest = packages.get(name)
  for (const dependency of Object.keys({...manifest.dependencies, ...manifest.devDependencies}).toSorted()) {
    if (packages.has(dependency)) run(dependency)
  }
  if (manifest.scripts?.[task] && !except.has(manifest.directory)) {
    try {
      const projects =
        task === 'test:browser' && browsers.length && playwright(manifest.scripts[task])
          ? ['--', ...browsers.map(browser => `--project=${browser}*`)]
          : []
      const argv = [npm, 'run', task, '--workspace', name, ...projects]
      try {
        execFileSync(process.execPath, argv, {cwd: root, stdio: 'inherit'})
      } catch (error) {
        if (!exitedByAssertion(error)) throw error
        console.warn(`${name}: Node aborted as the build exited (nodejs/node#67417); building it again`)
        execFileSync(process.execPath, argv, {cwd: root, stdio: 'inherit'})
      }
    } catch (error) {
      if (!keepGoing) throw error
      failed.push(name)
    }
  }
  visiting.delete(name)
  done.add(name)
}
for (const name of [...packages.keys()].toSorted()) run(name)
if (failed.length) throw new Error(`${task} failed in ${failed.join(', ')}`)
