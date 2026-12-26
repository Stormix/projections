// The released CLI the upgrade test extracts with: the release release.json pins, downloaded once per tag and target
// from its GitHub Release, checked against the pinned SHA-256 and cached. `--pin-latest` moves the pin to the newest
// release that is neither a draft nor a prerelease (GitHub's "latest"); the nightly run's `--check-latest` fails while
// the pin is behind it, so a release can't go untested for long and never changes an unrelated pull request's result.
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs'
import {homedir, tmpdir} from 'node:os'
import {join, resolve as resolvePath} from 'node:path'

/** The Rust target of each platform and architecture the release has a `.tar.xz` archive for. */
const TARGETS = {
  'darwin arm64': 'aarch64-apple-darwin',
  'darwin x64': 'x86_64-apple-darwin',
  'linux arm64': 'aarch64-unknown-linux-musl',
  'linux x64': 'x86_64-unknown-linux-musl',
}

/** This machine's release target, or an error naming what the release has. */
export function hostTarget(platform = process.platform, arch = process.arch) {
  const target = TARGETS[`${platform} ${arch}`]
  if (target === undefined) {
    throw new Error(`No released CLI archive for ${platform} ${arch}: pass --from <projections executable> instead`)
  }
  return target
}

const archive = target => `projections-cli-${target}.tar.xz`

const download = (repository, tag, name) => `https://github.com/${repository}/releases/download/${tag}/${name}`

/** Where downloaded releases are kept: PROJECTIONS_UPGRADE_CACHE, else the user's cache directory. */
export function cacheDirectory(env = process.env) {
  // Absolute, since the cases run the executable from their own directories.
  if (env.PROJECTIONS_UPGRADE_CACHE) return resolvePath(env.PROJECTIONS_UPGRADE_CACHE)
  const base = env.XDG_CACHE_HOME || join(homedir(), '.cache')
  return join(base, 'projections-upgrade')
}

async function fetchBytes(url) {
  const response = await fetch(url, {redirect: 'follow'})
  if (!response.ok) throw new Error(`GET ${url}: ${response.status} ${response.statusText}`)
  return Buffer.from(await response.arrayBuffer())
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

/** Where an unpacked release records what it was checked against: the pinned archive's SHA-256 and its executable's. */
const MARKER = 'verified.json'

/** Whether `directory` holds the release unpacked from the archive `expected` pins, its executable unchanged since. */
function verified(directory, executable, expected) {
  if (!existsSync(join(directory, MARKER)) || !existsSync(executable)) return false
  const marker = JSON.parse(readFileSync(join(directory, MARKER), 'utf8'))
  return marker.archive === expected && marker.executable === sha256(readFileSync(executable))
}

/**
 * The pinned release's executable for `target`: from the cache when it was unpacked from the pinned archive and is
 * unchanged since, else downloaded, checked against the pinned SHA-256 and unpacked into the cache.
 */
export async function releasedExecutable(pin, target, cache = cacheDirectory()) {
  const expected = pin.assets[target]
  if (expected === undefined) throw new Error(`release.json pins no archive for ${target}`)
  const directory = join(cache, pin.tag, target)
  const inner = join(`projections-cli-${target}`, 'projections')
  const executable = join(directory, inner)
  if (verified(directory, executable, expected)) return executable
  const bytes = await fetchBytes(download(pin.repository, pin.tag, archive(target)))
  const actual = sha256(bytes)
  if (actual !== expected) {
    throw new Error(`${archive(target)} of ${pin.tag} has SHA-256 ${actual}, but release.json pins ${expected}`)
  }
  mkdirSync(cache, {recursive: true})
  const staging = mkdtempSync(join(cache, '.staging-'))
  try {
    writeFileSync(join(staging, archive(target)), bytes)
    const unpacked = spawnSync('tar', ['-xJf', archive(target)], {cwd: staging, stdio: 'inherit'})
    if (unpacked.status !== 0) throw new Error(`tar couldn't unpack ${archive(target)}`)
    rmSync(join(staging, archive(target)))
    const marker = {archive: expected, executable: sha256(readFileSync(join(staging, inner)))}
    writeFileSync(join(staging, MARKER), `${JSON.stringify(marker)}\n`)
    mkdirSync(join(cache, pin.tag), {recursive: true})
    rmSync(directory, {recursive: true, force: true})
    renameSync(staging, directory)
  } finally {
    rmSync(staging, {recursive: true, force: true})
  }
  return executable
}

/** The tag of the repository's latest release: the newest that is neither a draft nor a prerelease. */
export async function latestTag(repository) {
  const headers = {accept: 'application/vnd.github+json'}
  if (process.env.GH_TOKEN || process.env.GITHUB_TOKEN) {
    headers.authorization = `Bearer ${process.env.GH_TOKEN || process.env.GITHUB_TOKEN}`
  }
  const response = await fetch(`https://api.github.com/repos/${repository}/releases/latest`, {headers})
  if (!response.ok) throw new Error(`The latest release of ${repository}: ${response.status} ${response.statusText}`)
  return (await response.json()).tag_name
}

/** A pin of `repository`'s release `tag`: the SHA-256 of each target's archive, from the release's `.sha256` files. */
export async function pinOf(repository, tag) {
  const assets = {}
  for (const target of Object.values(TARGETS).toSorted()) {
    const text = (await fetchBytes(download(repository, tag, `${archive(target)}.sha256`))).toString('utf8')
    assets[target] = text.trim().split(/\s+/u)[0]
  }
  return {repository, tag, assets}
}

export const readPin = path => JSON.parse(readFileSync(path, 'utf8'))

export const writePin = (path, pin) => writeFileSync(path, `${JSON.stringify(pin, null, 2)}\n`)

/** A fresh scratch directory for one run's repositories and documents. */
export const scratch = () => mkdtempSync(join(tmpdir(), 'projections-upgrade-'))
