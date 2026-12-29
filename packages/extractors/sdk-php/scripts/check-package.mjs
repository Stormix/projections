// Proves the PHP SDK's Composer package archive as the release ships it: its files where Composer looks, its
// composer.json at the release's version, nothing a team doesn't need (tests, the conformance driver, these scripts, the
// built-ins' programs and libraries beside it), the same bytes when packed again, and an extractor run on it, through
// the archive's own autoload.php and, with Composer on PATH, installed from an `artifact` repository with no network.
//
//   node packages/extractors/sdk-php/scripts/check-package.mjs              pack the archive and prove it
//   node packages/extractors/sdk-php/scripts/check-package.mjs --zip FILE  prove an archive already packed
//
// PROJECTIONS_REQUIRE_COMPOSER=1 makes a missing Composer a failure, as the release proof wants; elsewhere the
// Composer install is skipped without it.
import {spawnSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {crc32} from 'node:zlib'
import {packComposer, sdkVersion} from './release-asset.mjs'

/** ZIP record signatures and sizes, as release-asset.mjs writes them. */
const localHeader = 0x04034b50
const directoryEntry = 0x02014b50
const endOfDirectory = 0x06054b50
const directoryEntryBytes = 46
const localHeaderBytes = 30
const endRecordBytes = 22

/** The files every archive holds, and the directories none may. */
const required = [
  'composer.json',
  'README.md',
  'LICENSE',
  'autoload.php',
  'src/Extractor.php',
  'src/Request.php',
  'src/Schema/Extraction.php',
]
const excluded = ['tests/', 'conformance/', 'scripts/', 'cmd/', 'php-api/', 'laravel/']

/** Whether `name` is a relative path of `/`-separated segments, none empty, `.` or `..`: one unpacking keeps within. */
const packageRelative = name =>
  !name.includes('\\') &&
  !/^[A-Za-z]:/u.test(name) &&
  name.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')

/** An archive's files, by name, from its central directory: stored entries, each checked against its CRC. */
export function entries(archive) {
  const end = archive.length - endRecordBytes
  if (archive.readUInt32LE(end) !== endOfDirectory) throw new Error('The archive has no end record where release-asset.mjs writes it')
  const count = archive.readUInt16LE(end + 10)
  let at = archive.readUInt32LE(end + 16)
  const files = new Map()
  for (let index = 0; index < count; index++) {
    if (archive.readUInt32LE(at) !== directoryEntry) throw new Error(`Entry ${index} of the archive isn't a central directory entry`)
    const method = archive.readUInt16LE(at + 10)
    const checksum = archive.readUInt32LE(at + 16)
    const compressedSize = archive.readUInt32LE(at + 20)
    const size = archive.readUInt32LE(at + 24)
    const nameLength = archive.readUInt16LE(at + 28)
    const extraLength = archive.readUInt16LE(at + 30)
    const commentLength = archive.readUInt16LE(at + 32)
    const offset = archive.readUInt32LE(at + 42)
    const name = archive.subarray(at + directoryEntryBytes, at + directoryEntryBytes + nameLength).toString('utf8')
    if (!packageRelative(name)) throw new Error(`${JSON.stringify(name)} isn't a path within the package`)
    if (method !== 0) throw new Error(`${name} is compressed; the archive stores its files`)
    if (compressedSize !== size) throw new Error(`${name} is stored in ${compressedSize} bytes, not its ${size}`)
    if (archive.readUInt32LE(offset) !== localHeader) throw new Error(`${name}'s local header isn't where the central directory says`)
    const localNameLength = archive.readUInt16LE(offset + 26)
    const localName = archive.subarray(offset + localHeaderBytes, offset + localHeaderBytes + localNameLength).toString('utf8')
    if (localName !== name) throw new Error(`${name}'s local header names ${localName}`)
    const start = offset + localHeaderBytes + localNameLength + archive.readUInt16LE(offset + 28)
    const bytes = archive.subarray(start, start + size)
    if (crc32(bytes) !== checksum) throw new Error(`${name}'s bytes don't match its checksum`)
    files.set(name, bytes)
    at += directoryEntryBytes + nameLength + extraLength + commentLength
  }
  return files
}

/** What's wrong with the archive's files: a missing one, one it mustn't hold, or a manifest not at `version`. */
export function problems(files, version) {
  const found = []
  for (const name of required.filter(file => !files.has(file))) found.push(`The archive has no ${name}`)
  for (const name of [...files.keys()].filter(file => excluded.some(directory => file.startsWith(directory)))) {
    found.push(`The archive holds ${name}, which the package doesn't ship`)
  }
  const manifest = files.has('composer.json') ? JSON.parse(files.get('composer.json').toString('utf8')) : {}
  if (manifest.name !== 'githubnext/projections-php') found.push(`composer.json names ${manifest.name}, not githubnext/projections-php`)
  if (manifest.version !== version) found.push(`composer.json is ${manifest.version}, not the release version ${version}`)
  if (manifest.autoload?.['psr-4']?.['GitHubNext\\Projections\\Extractor\\'] !== 'src/') {
    found.push('composer.json autoloads GitHubNext\\Projections\\Extractor\\ from somewhere other than src/')
  }
  return found
}

/** `text` as a PHP single-quoted string, which interpolates nothing. */
const phpString = text => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`

/** An extractor on the SDK: the files of its revision as entities. */
const extractor = autoload => `<?php
require ${phpString(autoload)};
use GitHubNext\\Projections\\Extractor\\{Extractor, Request};
use GitHubNext\\Projections\\Extractor\\Schema\\{Entity, Extraction};
Extractor::run(fn (Request $request): Extraction => new Extraction(
    entities: array_map(fn (string $path) => new Entity(id: "file:{$path}", kind: 'file', label: $path), $request->files()),
));
`

/** Runs `program` on a request for the revision `revision`, which holds `a.txt`; fails unless it extracts it. */
function runExtractor(program, revision, how) {
  const request = {
    protocolVersion: 0,
    projection: {id: 'package', definition: {id: 'package'}},
    repository: {mode: 'materialized', root: revision, revision: {kind: 'commit', ref: 'HEAD', commit: '0'.repeat(40), dirty: false}},
    capabilities: {trusted: false, network: false},
  }
  const ran = spawnSync('php', ['-n', program], {input: JSON.stringify(request), encoding: 'utf8'})
  const want = '{"protocolVersion":0,"schema":"graph/v0","entities":[{"id":"file:a.txt","kind":"file","label":"a.txt"}],"relationships":[]}'
  if (ran.status !== 0 || ran.stdout !== want) {
    throw new Error(`An extractor ${how} exited with ${ran.status ?? ran.error}: ${ran.stdout}${ran.stderr}`)
  }
}

/** Whether Composer, on PATH, can read an artifact repository: it needs PHP's zip extension. */
const zipExtension = () => /^zip$/mu.test(spawnSync('php', ['-m'], {encoding: 'utf8'}).stdout ?? '')

/**
 * Installs the archive with Composer in a project under `scratch`, with no network: from an `artifact` repository
 * holding the zip when PHP has its zip extension, else from a `path` repository holding it unpacked in `unpacked`, as
 * a team without the extension installs it. Its autoloader, or false when there's no Composer.
 */
function composerInstall(scratch, archive, unpacked, version) {
  if (spawnSync('composer', ['--version'], {stdio: 'ignore'}).status !== 0) {
    if (process.env.PROJECTIONS_REQUIRE_COMPOSER === '1') throw new Error('No Composer on PATH, which proving the archive needs')
    return false
  }
  const artifacts = join(scratch, 'artifacts')
  const project = join(scratch, 'project')
  mkdirSync(artifacts, {recursive: true})
  mkdirSync(project, {recursive: true})
  writeFileSync(join(artifacts, `githubnext-projections-php-${version}.zip`), archive)
  const repository = zipExtension() ? {type: 'artifact', url: artifacts} : {type: 'path', url: unpacked, options: {symlink: false}}
  writeFileSync(
    join(project, 'composer.json'),
    JSON.stringify({repositories: [repository, {'packagist.org': false}], require: {'githubnext/projections-php': version}}),
  )
  const environment = {
    ...process.env,
    COMPOSER_HOME: join(scratch, 'composer-home'),
    COMPOSER_DISABLE_NETWORK: '1',
    COMPOSER_NO_INTERACTION: '1',
    XDEBUG_MODE: 'off',
  }
  const installed = spawnSync('composer', ['install', '--no-progress', '--no-plugins', '--no-scripts'], {
    cwd: project,
    env: environment,
    encoding: 'utf8',
  })
  if (installed.status !== 0) throw new Error(`Composer couldn't install the archive: ${installed.stdout}${installed.stderr}`)
  return {autoload: join(project, 'vendor/autoload.php'), from: repository.type}
}

function main() {
  const {values} = parseArgs({options: {zip: {type: 'string'}}})
  const version = sdkVersion()
  const scratch = mkdtempSync(join(tmpdir(), 'projections-php-package-'))
  try {
    let archive
    if (values.zip) archive = readFileSync(values.zip)
    else {
      archive = readFileSync(join(scratch, packComposer(scratch)))
      const again = readFileSync(join(scratch, 'again', packComposer(join(scratch, 'again'))))
      if (!archive.equals(again)) throw new Error('The archive packed twice differs: packing must be deterministic')
    }
    const files = entries(archive)
    const found = problems(files, version)
    if (found.length) throw new Error(found.join('\n'))
    const unpacked = join(scratch, 'unpacked')
    for (const [name, bytes] of files) {
      mkdirSync(dirname(join(unpacked, name)), {recursive: true})
      writeFileSync(join(unpacked, name), bytes)
    }
    const revision = join(scratch, 'revision')
    mkdirSync(revision)
    writeFileSync(join(revision, 'a.txt'), '')
    writeFileSync(join(scratch, 'standalone.php'), extractor(join(unpacked, 'autoload.php')))
    runExtractor(join(scratch, 'standalone.php'), revision, "through the archive's autoload.php")
    const installed = composerInstall(scratch, archive, unpacked, version)
    if (installed) {
      writeFileSync(join(scratch, 'composer.php'), extractor(installed.autoload))
      runExtractor(join(scratch, 'composer.php'), revision, `installed by Composer (a ${installed.from} repository)`)
    }
    const how = installed ? `, and installed by Composer (a ${installed.from} repository)` : ' (no Composer on PATH)'
    console.log(`githubnext-projections-php-${version}.zip: ${files.size} files, an extractor ran on it${how}`)
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main()
