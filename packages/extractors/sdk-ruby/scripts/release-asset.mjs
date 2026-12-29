// Builds the Ruby extractor SDK's gem as a release asset (.sdks/ruby.yaml): `githubnext-projections-<version>.gem`,
// with its .sha256, into a directory, by RubyGems' own `gem build`. Deterministic: every file in it and the gem itself
// are stamped with the commit's time (SOURCE_DATE_EPOCH, which RubyGems honors), so building a commit twice gives the
// same bytes. The release proof runs it, then check-gem.mjs proves the gem.
//
//   node packages/extractors/sdk-ruby/scripts/release-asset.mjs <directory>
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {basename, dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

/** The SDK's directory, where its gemspec is. */
export const sdk = resolve(dirname(fileURLToPath(import.meta.url)), '..')
/** The gem's name, as the gemspec gives it. */
export const name = 'githubnext-projections'
/** The file whose `VERSION` the gem has: the release version, which `tools version` writes. */
const versionFile = join(sdk, 'lib/githubnext/projections/version.rb')

/** The version the gem builds at. */
export function gemVersion() {
  const version = /^\s*VERSION = "([^"]+)"$/mu.exec(readFileSync(versionFile, 'utf8'))?.[1]
  if (!version) throw new Error(`${versionFile} has no VERSION = "…"`)
  return version
}

/** What `command` writes, run in `cwd`; throws, with what it wrote to stderr, when it fails. */
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {encoding: 'utf8', ...options})
  if (result.error) throw new Error(`${command} could not run: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status}:\n${result.stderr}${result.stdout}`)
  return result.stdout
}

/** The commit's time, in seconds since the epoch, which every entry of the gem is stamped with. */
export function commitTime() {
  return run('git', ['log', '-1', '--format=%ct', 'HEAD'], {cwd: sdk}).trim()
}

/** Builds the gem into `directory`, stamped with `epoch`: its path. */
export function buildGem(directory, epoch = commitTime()) {
  mkdirSync(directory, {recursive: true})
  const gem = join(resolve(directory), `${name}-${gemVersion()}.gem`)
  // `ruby -S gem`, so Windows needs no batch file; the gem's own warnings fail the build, as a lint would.
  const built = run('ruby', ['-S', 'gem', 'build', `${name}.gemspec`, '--strict', '--output', gem], {
    cwd: sdk,
    env: {...process.env, SOURCE_DATE_EPOCH: epoch},
  })
  if (/WARNING/u.test(built)) throw new Error(`gem build warned:\n${built}`)
  return gem
}

/** Writes `<file>.sha256`, as `sha256sum` writes it: its hash in hex, two spaces and its name. */
export function writeChecksum(file) {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
  writeFileSync(`${file}.sha256`, `${hash}  ${basename(file)}\n`)
  return hash
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const directory = process.argv[2]
  if (!directory) throw new Error('Usage: node packages/extractors/sdk-ruby/scripts/release-asset.mjs <directory>')
  const gem = buildGem(directory)
  writeChecksum(gem)
  writeFileSync(join(directory, 'asset-name'), basename(gem))
  console.log(`Built ${gem}`)
}
