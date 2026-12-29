// Installs the Swift toolchain the Swift extractor SDK builds with (packages/extractors/sdk-swift/README.md), Swift
// 6.4, its floor: swift.org's release for this platform, checked against its pinned digest, into the user cache. CI's
// check jobs run it before the swift gate, the SDK's tests and the conformance suite; a contributor can too.
//
//   node tools/scripts/swift-toolchain.mjs install    install it unless the swift on PATH is already this version, and
//                                                    print the directory of its `swift` (added to GITHUB_PATH in CI)
//   node tools/scripts/swift-toolchain.mjs --version  print the pinned version
import {createHash} from 'node:crypto'
import {spawnSync} from 'node:child_process'
import {
  appendFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs'
import {homedir} from 'node:os'
import {join} from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'

const version = '6.4.4'
const release = `swift-${version}-RELEASE`
const base = `https://download.swift.org/swift-${version}-release`
// Computed from swift.org's release files when the version was pinned.
const archives = {
  'linux-x64-ubuntu24.04': [
    `ubuntu2404/${release}/${release}-ubuntu24.04.tar.gz`,
    'd43c5cd756284117b617ffc7a2bfa262073c2777eb13c26ef5f2fc68b6e28ef6',
  ],
  'linux-arm64-ubuntu24.04': [
    `ubuntu2404-aarch64/${release}/${release}-ubuntu24.04-aarch64.tar.gz`,
    '7c3c966b31d94e26f526cf47d930b2915f7c1019e1090a84051b02eae689c211',
  ],
  'linux-x64-ubuntu26.04': [
    `ubuntu2604/${release}/${release}-ubuntu26.04.tar.gz`,
    '4d585ff0964a88f96e9fce4bda9a749b5256533d3353510f6246707099d2db57',
  ],
  'linux-arm64-ubuntu26.04': [
    `ubuntu2604-aarch64/${release}/${release}-ubuntu26.04-aarch64.tar.gz`,
    '04645491cee39843790ae611ad9d1e91734cd62ab26c3a387963926d704f63a6',
  ],
  darwin: [`xcode/${release}/${release}-osx.pkg`, '8ecb914aee986ea04776d845a1c9409293ff125e212945763bb6890756c005e1'],
  'win32-x64': [`windows10/${release}/${release}-windows10.exe`, 'ead2fd8269437d2fbb993f076f05d04824a93b685f0d290d0cedf4c35a51a525'],
  'win32-arm64': [
    `windows10-arm64/${release}/${release}-windows10-arm64.exe`,
    'c7865122918fb87849f0d941945552aef6ede12290d45c7d3dfe5256011c52c6',
  ],
}

/**
 * This machine's toolchain, as `archives` keys it: on Linux by its Ubuntu release, as swift.org builds one per release,
 * each linked to that release's libraries.
 */
function platform() {
  if (process.platform === 'darwin') return 'darwin'
  if (process.platform !== 'linux') return `${process.platform}-${process.arch}`
  const osRelease = existsSync('/etc/os-release') ? readFileSync('/etc/os-release', 'utf8') : ''
  const field = name => new RegExp(`^${name}="?([^"\\n]*)"?$`, 'mu').exec(osRelease)?.[1]
  return `linux-${process.arch}-${field('ID')}${field('VERSION_ID')}`
}

/** Where the toolchain is installed: the user cache, by version. */
function cacheDirectory() {
  const caches = {
    darwin: join(homedir(), 'Library', 'Caches'),
    win32: process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'),
  }
  const cache = caches[process.platform] ?? process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache')
  return join(cache, 'projections', 'swift', version, platform())
}

/** The version `swift` reports, when it runs. */
function versionOf(swift) {
  const output = spawnSync(swift, ['--version'], {encoding: 'utf8'}).stdout ?? ''
  return /Swift version (\d+\.\d+(?:\.\d+)?)/u.exec(output)?.[1]
}

/** The directory under `directory` holding `usr/bin/swift`, searched a few levels deep. */
function binIn(directory, depth = 0) {
  if (existsSync(join(directory, 'usr', 'bin', 'swift'))) return join(directory, 'usr', 'bin')
  if (depth > 3) return undefined
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    if (!entry.isDirectory()) continue
    const found = binIn(join(directory, entry.name), depth + 1)
    if (found) return found
  }
  return undefined
}

/** `command` run to the end, its output shown; throws when it fails. */
function run(command, args) {
  const ran = spawnSync(command, args, {stdio: 'inherit'})
  if (ran.status !== 0) throw new Error(`${command} ${args.join(' ')} failed`)
}

/** Downloads `url` to `file`, failing unless its SHA-256 is `digest`. */
async function download(url, file, digest) {
  const response = await fetch(url)
  if (!response.ok || !response.body) throw new Error(`Downloading ${url} failed: ${response.status}`)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file))
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  const actual = hash.digest('hex')
  if (actual !== digest) {
    rmSync(file, {force: true})
    throw new Error(`${url} has the SHA-256 ${actual}, not the pinned ${digest}`)
  }
}

/** Installs the pinned toolchain unless it is there, and returns the directory of its `swift`. */
async function install() {
  if (versionOf('swift') === version) return undefined
  const directory = cacheDirectory()
  const installed = existsSync(directory) ? binIn(directory) : undefined
  if (installed) return installed
  const archive = archives[platform()]
  if (!archive) {
    throw new Error(`No Swift ${version} toolchain is pinned for ${platform()}; these are: ${Object.keys(archives).join(', ')}`)
  }
  if (process.platform === 'win32') return installWindows(archive)
  const staging = `${directory}.partial`
  rmSync(staging, {recursive: true, force: true})
  mkdirSync(staging, {recursive: true})
  const file = join(staging, archive[0].split('/').at(-1))
  await download(`${base}/${archive[0]}`, file, archive[1])
  if (process.platform === 'darwin') {
    // The package's payload, expanded without installing it, so no administrator is needed.
    run('pkgutil', ['--expand-full', file, join(staging, 'toolchain')])
  } else {
    run('tar', ['-xzf', file, '-C', staging, '--strip-components=1'])
  }
  rmSync(file)
  renameSync(staging, directory)
  const bin = binIn(directory)
  if (!bin) throw new Error(`The Swift ${version} toolchain in ${directory} has no usr/bin/swift`)
  return bin
}

/**
 * A variable of the user's and the machine's environment, as the registry holds them (which this process may predate):
 * each value found, the user's first.
 */
function registered(name) {
  const keys = ['HKCU\\Environment', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment']
  return keys
    .map(key => spawnSync('reg', ['query', key, '/v', name], {encoding: 'utf8'}).stdout ?? '')
    .map(output => new RegExp(`^\\s*${name}\\s+REG_(?:EXPAND_)?SZ\\s+(.*)$`, 'mu').exec(output)?.[1]?.trim())
    .filter(Boolean)
    .map(value => value.replaceAll(/%([^%]+)%/gu, (whole, variable) => process.env[variable] ?? whole))
}

/**
 * Installs the toolchain on Windows with swift.org's installer, quietly, for this user, and returns the directory of
 * its `swift`; in CI the toolchain's and runtime's directories it adds to the user's `Path`, and its `SDKROOT`, carry to
 * the job's later steps.
 */
async function installWindows(archive) {
  const directory = cacheDirectory()
  mkdirSync(directory, {recursive: true})
  const file = join(directory, archive[0].split('/').at(-1))
  await download(`${base}/${archive[0]}`, file, archive[1])
  run(file, ['/quiet', '/norestart'])
  rmSync(file)
  const added = registered('Path')
    .flatMap(value => value.split(';'))
    .filter(entry => /swift/iu.test(entry))
  const [sdk] = registered('SDKROOT')
  const bin = added.find(entry => existsSync(join(entry, 'swift.exe')))
  if (!bin || !sdk) throw new Error(`The Swift ${version} installer set no Path to swift.exe or no SDKROOT`)
  if (process.env['GITHUB_PATH']) appendFileSync(process.env['GITHUB_PATH'], `${added.filter(entry => entry !== bin).join('\n')}\n`)
  if (process.env['GITHUB_ENV']) appendFileSync(process.env['GITHUB_ENV'], `SDKROOT=${sdk}\n`)
  return bin
}

const [command] = process.argv.slice(2)
if (command === '--version') {
  console.log(version)
} else if (command === 'install') {
  const bin = await install()
  if (bin) {
    if (process.env['GITHUB_PATH']) appendFileSync(process.env['GITHUB_PATH'], `${bin}\n`)
    console.log(bin)
  } else {
    console.log(`swift on PATH is already ${version}`)
  }
} else {
  console.error('Usage: node tools/scripts/swift-toolchain.mjs install | --version')
  process.exitCode = 2
}
