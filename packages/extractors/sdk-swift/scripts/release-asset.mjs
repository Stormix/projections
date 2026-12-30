// Packs the Swift extractor SDK as the source archive every release attaches, githubnext-projections-swift-VERSION.tar.gz
// (docs/design/proposals/extractor-sdks.md#per-ecosystem): the SwiftPM package that the mirror repository,
// githubnext/projections-swift, holds at its VERSION tag (sync-swift-mirror.yml), under one directory,
// projections-swift/, which a path dependency names as the mirror's URL does. It holds Package.swift at its root, the sources and tests, the repository's license, a
// .gitignore for SwiftPM's build output, and the README, its links into this repository pointed at the release's tag.
// The conformance driver and these scripts stay here. The archive is the same bytes for the same commit on every
// platform: a ustar archive with sorted entries and fixed owners, modes and times, gzipped without a name or time.
//
//   node packages/extractors/sdk-swift/scripts/release-asset.mjs OUTPUT
//
// Writes OUTPUT/githubnext-projections-swift-VERSION.tar.gz, its .sha256 and OUTPUT/asset-name (the file name, for the
// workflow). check-package.mjs proves the archive.
import {createHash} from 'node:crypto'
import {mkdirSync, readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {join, relative, resolve, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {constants, gzipSync} from 'node:zlib'

/** The SDK's directory. */
export const sdk = fileURLToPath(new URL('..', import.meta.url))

/** The repository's root. */
const root = resolve(sdk, '../../..')

/** The repository the README's relative links point into, at the release's tag. */
const repositoryUrl = 'https://github.com/githubnext/projections'

/** The package's identity: its directory's name in the archive, and the mirror repository's. */
export const packageName = 'projections-swift'

/** The library products a team depends on. */
export const products = ['ProjectionsExtractor', 'ProjectionsExtractorTesting']

/** The directories whose Swift files the archive holds: the package's targets. */
const targetDirectories = ['Sources', 'Tests']

/** The .gitignore the package ships with: SwiftPM's build output and state, and a library's resolved versions. */
const gitignore = '.build/\n.swiftpm/\nPackage.resolved\n'

/** A ustar block's size, in bytes: each header, and the unit a file's contents are padded to. */
const block = 512

/** Where each field a header sets lives in it: its offset and width, in bytes (POSIX's ustar format). */
const fields = {
  name: {offset: 0, width: 100},
  mode: {offset: 100, width: 8},
  uid: {offset: 108, width: 8},
  gid: {offset: 116, width: 8},
  size: {offset: 124, width: 12},
  mtime: {offset: 136, width: 12},
  checksum: {offset: 148, width: 8},
  type: {offset: 156, width: 1},
  magic: {offset: 257, width: 8},
}

/** The mode of every file in the archive: readable by all, written by its owner. */
const fileMode = 0o644

/** The offset of the OS byte in a gzip header, and the value that says the OS is unknown, so every platform agrees. */
const gzipOs = {offset: 9, unknown: 255}

/** The SDK's version: the CLI's, which every package shares (`version` in Cargo.toml's `[workspace.package]`). */
export function sdkVersion() {
  const manifest = readFileSync(join(root, 'Cargo.toml'), 'utf8')
  const section = /^\[workspace\.package\]$([\s\S]*?)(?=^\[|(?![\s\S]))/mu.exec(manifest)?.[1] ?? ''
  const found = /^version\s*=\s*"([^"]+)"/mu.exec(section)
  if (!found) throw new Error("Cargo.toml's [workspace.package] has no version")
  return found[1]
}

/** The archive's file name for `version`. */
export const assetName = version => `githubnext-${packageName}-${version}.tar.gz`

/** `path`, relative to the repository path `directory`, as a repository path; throws when it leaves the repository. */
function inRepository(directory, path) {
  const segments = []
  for (const segment of `${directory}/${path}`.split('/')) {
    if (segment === '..') {
      if (!segments.length) throw new Error(`The README links outside the repository: ${path}`)
      segments.pop()
    } else if (segment && segment !== '.') {
      segments.push(segment)
    }
  }
  return segments.join('/')
}

/** The README with its front matter dropped and each relative link pointed at its file in the repository at `tag`. */
export function releaseReadme(text, tag) {
  const directory = relative(root, sdk).split(sep).join('/')
  const body = text.replace(/^---\n[\s\S]*?\n---\n+/u, '')
  return body.replaceAll(/\]\((?!https?:|#|mailto:)([^)\s]+)\)/gu, (_, target) => {
    const [path, anchor] = target.split('#')
    return `](${repositoryUrl}/blob/${tag}/${inRepository(directory, path)}${anchor === undefined ? '' : `#${anchor}`})`
  })
}

/** Every file the archive holds: its path in the package and its bytes, sorted by path. */
export function packageFiles(version) {
  const sources = targetDirectories.flatMap(directory =>
    readdirSync(join(sdk, directory), {recursive: true, withFileTypes: true})
      .filter(entry => entry.isFile() && entry.name.endsWith('.swift'))
      .map(entry => relative(sdk, join(entry.parentPath, entry.name)).split(sep).join('/')),
  )
  const files = [
    {path: '.gitignore', bytes: Buffer.from(gitignore)},
    {path: 'LICENSE', bytes: readFileSync(join(root, 'LICENSE'))},
    {path: 'Package.swift', bytes: readFileSync(join(sdk, 'Package.swift'))},
    {path: 'README.md', bytes: Buffer.from(releaseReadme(readFileSync(join(sdk, 'README.md'), 'utf8'), `v${version}`))},
    ...sources.map(path => ({path, bytes: readFileSync(join(sdk, path))})),
  ]
  return files.toSorted((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
}

/** Writes `value` into a header's `field` as a zero-padded octal number, NUL-terminated. */
function octal(header, field, value) {
  header.write(value.toString(8).padStart(field.width - 1, '0'), field.offset, field.width - 1, 'ascii')
}

/** One regular file's ustar header, owned by root at the epoch. */
function ustarHeader(name, size) {
  if (Buffer.byteLength(name) > fields.name.width) throw new Error(`${name} is longer than a ustar name's ${fields.name.width} bytes`)
  const bytes = Buffer.alloc(block)
  bytes.write(name, fields.name.offset, fields.name.width, 'utf8')
  octal(bytes, fields.mode, fileMode)
  octal(bytes, fields.uid, 0)
  octal(bytes, fields.gid, 0)
  octal(bytes, fields.size, size)
  octal(bytes, fields.mtime, 0)
  bytes.write('0', fields.type.offset, fields.type.width, 'ascii')
  bytes.write('ustar\u000000', fields.magic.offset, fields.magic.width, 'ascii')
  // The checksum is the sum of the header's bytes with its own field as spaces: six octal digits, a NUL and a space.
  bytes.fill(' ', fields.checksum.offset, fields.checksum.offset + fields.checksum.width)
  const sum = bytes.reduce((total, byte) => total + byte, 0)
  bytes.write(`${sum.toString(8).padStart(fields.checksum.width - 2, '0')}\u0000 `, fields.checksum.offset, 'ascii')
  return bytes
}

/** The gzipped ustar archive of `files` under `directory`, ended by two empty blocks. */
export function tarGz(directory, files) {
  const parts = files.flatMap(({path, bytes}) => {
    const padding = Buffer.alloc((block - (bytes.length % block)) % block)
    return [ustarHeader(`${directory}/${path}`, bytes.length), bytes, padding]
  })
  const archive = gzipSync(Buffer.concat([...parts, Buffer.alloc(2 * block)]), {level: constants.Z_BEST_COMPRESSION})
  archive[gzipOs.offset] = gzipOs.unknown
  return archive
}

/** Packs the archive into `output`; returns its file name. */
export function packSwift(output) {
  const version = sdkVersion()
  const destination = resolve(output)
  mkdirSync(destination, {recursive: true})
  const filename = assetName(version)
  writeFileSync(join(destination, filename), tarGz(packageName, packageFiles(version)))
  return filename
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [output] = process.argv.slice(2)
  if (!output) throw new Error('Usage: release-asset.mjs OUTPUT')
  const filename = packSwift(output)
  const digest = createHash('sha256')
    .update(readFileSync(join(resolve(output), filename)))
    .digest('hex')
  writeFileSync(join(resolve(output), `${filename}.sha256`), `${digest}  ${filename}\n`)
  writeFileSync(join(resolve(output), 'asset-name'), filename)
  console.log(`${filename} (sha256 ${digest})`)
}
