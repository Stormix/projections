// Packs the Elixir extractor SDK as a Hex package, the release asset a team installs until Hex publishing is
// configured (docs/design/proposals/extractor-sdks.md#per-ecosystem): githubnext_projections-VERSION.tar, in Hex's
// package tarball format (https://github.com/hexpm/specifications/blob/main/package_tarball.md), built as that
// specification recommends for reproducible tarballs, so the same sources give the same bytes. It needs neither Elixir
// nor Hex: the files are the ones mix.exs's `package` lists, and its metadata comes from mix.exs. `mix hex.build` would
// need Hex, and writes the files in the order the file system lists them.
//
//   node packages/extractors/sdk-elixir/scripts/release-asset.mjs OUTPUT
//
// Writes OUTPUT/githubnext_projections-VERSION.tar, its .sha256 and OUTPUT/asset-name (the file name, for the
// workflow). check-hex.mjs proves the tarball.
import {createHash} from 'node:crypto'
import {mkdirSync, readdirSync, readFileSync, statSync, writeFileSync} from 'node:fs'
import {join, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {gzipSync} from 'node:zlib'

const sdk = fileURLToPath(new URL('..', import.meta.url))

/** The package's name on Hex, and its OTP application's (.decisions/0087-elixir-sdk-elixir-and-otp-alone.md). */
export const packageName = 'githubnext_projections'

/** The package tarball format's version, its VERSION file. */
const TARBALL_VERSION = '3'
/** Every entry's modification time, as the specification recommends: 2000-01-01T00:00:00Z, in seconds. */
const ENTRY_TIME = 946_684_800
/** A regular file's mode in the tarball, as the specification recommends. */
const FILE_MODE = 0o644
/** A tar block's size, in bytes. */
const BLOCK = 512
/** The longest name a ustar header's name field holds, and the longest its prefix field holds. */
const NAME_BYTES = 100
const PREFIX_BYTES = 155
/** The offset of the gzip header's OS byte, which the specification sets to 0 (Node's zlib names the platform). */
const GZIP_OS_OFFSET = 9

/** mix.exs's text. */
const mixText = () => readFileSync(join(sdk, 'mix.exs'), 'utf8')

/** The SDK's version, which `tools version` sets: mix.exs's `@version`. */
export function sdkVersion(text = mixText()) {
  const found = /^\s*@version "([^"]+)"$/mu.exec(text)
  if (!found) throw new Error('packages/extractors/sdk-elixir/mix.exs has no @version "…"')
  return found[1]
}

/** A string field of mix.exs's project, `key: "…"`. */
function projectString(text, key) {
  const found = new RegExp(`^\\s*${key}: "([^"]+)"`, 'mu').exec(text)
  if (!found) throw new Error(`packages/extractors/sdk-elixir/mix.exs has no ${key}: "…"`)
  return found[1]
}

/** The paths mix.exs's `package` lists in `files: ~w(…)`: files, and directories whose every file ships. */
export function listedPaths(text = mixText()) {
  const found = /^\s*files: ~w\(([^)]*)\)/mu.exec(text)
  if (!found) throw new Error('packages/extractors/sdk-elixir/mix.exs has no package files: ~w(…)')
  return found[1].trim().split(/\s+/u)
}

/** `a` before `b` by their UTF-8 bytes. */
const byBytes = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))

/** The package's files, as Hex expands the listed paths: each one's name in the package (NFC), in order of name. */
export function packageFiles(text = mixText()) {
  const names = listedPaths(text).flatMap(path => {
    const absolute = join(sdk, path)
    if (!statSync(absolute).isDirectory()) return [path]
    return readdirSync(absolute, {recursive: true, withFileTypes: true})
      .filter(entry => entry.isFile())
      .map(entry => relative(sdk, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
  })
  return [...new Set(names)].map(name => name.normalize('NFC')).toSorted(byBytes)
}

/** `value` in octal, zero-padded to fill `width` bytes with a terminating NUL, as a ustar header's numbers are. */
const octal = (value, width) => `${value.toString(8).padStart(width - 1, '0')}\0`

/** The ustar header of a regular file `name` of `size` bytes, owned by 0:0 at the fixed time. */
function header(name, size) {
  const block = Buffer.alloc(BLOCK)
  let [prefix, rest] = ['', name]
  if (Buffer.byteLength(name) > NAME_BYTES) {
    const at = name.lastIndexOf('/')
    prefix = name.slice(0, at)
    rest = name.slice(at + 1)
    if (at < 0 || Buffer.byteLength(prefix) > PREFIX_BYTES || Buffer.byteLength(rest) > NAME_BYTES) {
      throw new Error(`${name} is too long for a tar header`)
    }
  }
  block.write(rest, 0)
  block.write(octal(FILE_MODE, 8), 100, 'ascii')
  block.write(octal(0, 8), 108, 'ascii')
  block.write(octal(0, 8), 116, 'ascii')
  block.write(octal(size, 12), 124, 'ascii')
  block.write(octal(ENTRY_TIME, 12), 136, 'ascii')
  block.write(' '.repeat(8), 148, 'ascii')
  block.write('0', 156, 'ascii')
  block.write('ustar\u000000', 257, 'ascii')
  block.write(prefix, 345)
  const checksum = block.reduce((sum, byte) => sum + byte, 0)
  block.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii')
  return block
}

/** A tar archive of `files` (`[name, bytes]` pairs), in their order, with no directory entries. */
export function tar(files) {
  const parts = files.flatMap(([name, bytes]) => [
    header(name, bytes.length),
    bytes,
    Buffer.alloc((BLOCK - (bytes.length % BLOCK)) % BLOCK),
  ])
  return Buffer.concat([...parts, Buffer.alloc(2 * BLOCK)])
}

/** `bytes` gzipped as the specification recommends: no file name, and MTIME and OS 0. */
export function gzip(bytes) {
  const compressed = gzipSync(bytes, {level: 9})
  compressed[GZIP_OS_OFFSET] = 0
  return compressed
}

/** `text` as an Erlang binary: its UTF-8 bytes, quoted when they're all printable ASCII. */
function binary(text) {
  if (/^[\x20-\x7e]*$/u.test(text)) return `<<"${text.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}">>`
  return `<<${[...Buffer.from(text)].join(',')}>>`
}

/** A metadata value as an Erlang term: a string a binary, an array a list, an object a key-value list. */
function term(value) {
  if (typeof value === 'string') return binary(value)
  else if (Array.isArray(value)) return `[${value.map(term).join(',')}]`
  else {
    return `[${Object.entries(value)
      .map(([key, item]) => `{${binary(key)},${term(item)}}`)
      .join(',')}]`
  }
}

/** The package's metadata (https://github.com/hexpm/specifications/blob/main/package_metadata.md), from mix.exs. */
export function metadata(version, files, text = mixText()) {
  return {
    app: packageName,
    build_tools: ['mix'],
    description: projectString(text, 'description'),
    elixir: projectString(text, 'elixir'),
    files,
    licenses: ['MIT'],
    links: {GitHub: 'https://github.com/githubnext/projections'},
    name: packageName,
    requirements: {},
    version,
  }
}

/** metadata.config: a `{Key, Value}.` term a line, the keys in order, as `file:consult/1` reads it. */
export function metadataConfig(fields) {
  return Object.keys(fields)
    .toSorted(byBytes)
    .map(key => `{${binary(key)},${term(fields[key])}}.\n`)
    .join('')
}

/** The package tarball: VERSION, CHECKSUM, metadata.config and contents.tar.gz, in that order. */
export function packageTarball(version = sdkVersion()) {
  const files = packageFiles()
  const versionFile = Buffer.from(TARBALL_VERSION)
  const config = Buffer.from(metadataConfig(metadata(version, files)))
  const contents = gzip(tar(files.map(name => [name, readFileSync(join(sdk, name))])))
  // The inner checksum Hex still verifies: of VERSION, metadata.config and contents.tar.gz, in uppercase hex.
  const checksum = createHash('sha256')
    .update(Buffer.concat([versionFile, config, contents]))
    .digest('hex')
    .toUpperCase()
  return tar([
    ['VERSION', versionFile],
    ['CHECKSUM', Buffer.from(checksum)],
    ['metadata.config', config],
    ['contents.tar.gz', contents],
  ])
}

/** Packs the package into `output`; returns the tarball's file name. */
export function packHex(output) {
  const version = sdkVersion()
  const destination = resolve(output)
  mkdirSync(destination, {recursive: true})
  const filename = `${packageName}-${version}.tar`
  writeFileSync(join(destination, filename), packageTarball(version))
  return filename
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [output] = process.argv.slice(2)
  if (!output) throw new Error('Usage: release-asset.mjs OUTPUT')
  const filename = packHex(output)
  const digest = createHash('sha256')
    .update(readFileSync(join(resolve(output), filename)))
    .digest('hex')
  writeFileSync(join(resolve(output), `${filename}.sha256`), `${digest}  ${filename}\n`)
  writeFileSync(join(resolve(output), 'asset-name'), filename)
  console.log(`${filename} (sha256 ${digest})`)
}
