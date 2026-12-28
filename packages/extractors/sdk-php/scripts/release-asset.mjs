// Packs the PHP extractor SDK as a Composer package archive, the release asset a team installs from an `artifact`
// repository until Packagist reads the mirror repository (docs/design/proposals/extractor-sdks.md#per-ecosystem):
// `composer.json` at its root, `autoload.php`, `src/`, the README and the license, as Composer's `archive.exclude`
// leaves them, zipped as githubnext-projections-php-VERSION.zip. Deterministic: its entries in byte order, stored
// rather than compressed, each with the same time and mode, so the same sources give the same bytes on every machine.
//
//   node packages/extractors/sdk-php/scripts/release-asset.mjs OUTPUT
//
// Writes OUTPUT/githubnext-projections-php-VERSION.zip, its .sha256 and OUTPUT/asset-name (the file name, for the
// workflow). check-package.mjs proves the zip.
import {createHash} from 'node:crypto'
import {mkdirSync, readFileSync, readdirSync, writeFileSync} from 'node:fs'
import {join, relative, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {crc32} from 'node:zlib'

const sdk = fileURLToPath(new URL('..', import.meta.url))
const repository = join(sdk, '../../..')

/** The package's files, as the archive holds them: each path in the SDK, or the file it is taken from. */
const files = () => ({
  'composer.json': join(sdk, 'composer.json'),
  'README.md': join(sdk, 'README.md'),
  LICENSE: join(repository, 'LICENSE'),
  'autoload.php': join(sdk, 'autoload.php'),
  ...Object.fromEntries(
    readdirSync(join(sdk, 'src'), {recursive: true, withFileTypes: true})
      .filter(entry => entry.isFile())
      .map(entry => join(entry.parentPath, entry.name))
      .map(file => [relative(sdk, file).replaceAll('\\', '/'), file]),
  ),
})

/** ZIP record signatures. */
const localHeader = 0x04034b50
const directoryEntry = 0x02014b50
const endOfDirectory = 0x06054b50

/** The fixed parts of a local file header, a central directory entry and the end record. */
const localHeaderBytes = 30
const directoryEntryBytes = 46
const endRecordBytes = 22

/** The version a ZIP reader needs and the writer made it with: 2.0, MS-DOS, for stored files. */
const zipVersion = 20

/** UTF-8 names (general purpose bit 11). */
const utf8Names = 0x800

/** Every entry's time and date, in MS-DOS form: 1980-01-01 00:00, the earliest it holds. */
const dosTime = 0
const dosDate = (0 << 9) | (1 << 5) | 1

/** Every entry's mode, a regular file readable by all (`0644`), in a Unix-made entry's external attributes. */
const unixMode = 0o100644
const madeOnUnix = 3

/** `entries` (`[[name, bytes], …]`, in their order) as a ZIP archive of stored files. */
export function zip(entries) {
  const locals = []
  const directory = []
  let offset = 0
  for (const [name, bytes] of entries) {
    const encoded = Buffer.from(name, 'utf8')
    const checksum = crc32(bytes)
    const local = Buffer.alloc(localHeaderBytes)
    local.writeUInt32LE(localHeader, 0)
    local.writeUInt16LE(zipVersion, 4)
    local.writeUInt16LE(utf8Names, 6)
    local.writeUInt16LE(dosTime, 10)
    local.writeUInt16LE(dosDate, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(bytes.length, 18)
    local.writeUInt32LE(bytes.length, 22)
    local.writeUInt16LE(encoded.length, 26)
    const entry = Buffer.alloc(directoryEntryBytes)
    entry.writeUInt32LE(directoryEntry, 0)
    entry.writeUInt16LE((madeOnUnix << 8) | zipVersion, 4)
    entry.writeUInt16LE(zipVersion, 6)
    entry.writeUInt16LE(utf8Names, 8)
    entry.writeUInt16LE(dosTime, 12)
    entry.writeUInt16LE(dosDate, 14)
    entry.writeUInt32LE(checksum, 16)
    entry.writeUInt32LE(bytes.length, 20)
    entry.writeUInt32LE(bytes.length, 24)
    entry.writeUInt16LE(encoded.length, 28)
    entry.writeUInt32LE((unixMode << 16) >>> 0, 38)
    entry.writeUInt32LE(offset, 42)
    locals.push(local, encoded, bytes)
    directory.push(entry, encoded)
    offset += local.length + encoded.length + bytes.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(endRecordBytes)
  end.writeUInt32LE(endOfDirectory, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}

/** The SDK's version: its composer.json's `version`, which `tools version` sets. */
export function sdkVersion() {
  const {version} = JSON.parse(readFileSync(join(sdk, 'composer.json'), 'utf8'))
  if (typeof version !== 'string') throw new TypeError('The PHP SDK\'s composer.json has no "version"')
  return version
}

/** Packs the SDK into `output`; returns the zip's file name. */
export function packComposer(output) {
  const destination = resolve(output)
  mkdirSync(destination, {recursive: true})
  const entries = Object.entries(files())
    .map(([name, file]) => [name, readFileSync(file)])
    .toSorted(([a], [b]) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  const filename = `githubnext-projections-php-${sdkVersion()}.zip`
  writeFileSync(join(destination, filename), zip(entries))
  return filename
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [output] = process.argv.slice(2)
  if (!output) throw new Error('Usage: release-asset.mjs OUTPUT')
  const filename = packComposer(output)
  const digest = createHash('sha256')
    .update(readFileSync(join(resolve(output), filename)))
    .digest('hex')
  writeFileSync(join(resolve(output), `${filename}.sha256`), `${digest}  ${filename}\n`)
  writeFileSync(join(resolve(output), 'asset-name'), filename)
  console.log(`${filename} (sha256 ${digest})`)
}
