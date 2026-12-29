// Builds the Python distributions as release assets, a team's to install until PyPI publishing is configured
// (docs/maintainers/pypi-publishing.md): the extractor SDK, githubnext-projections, and the built-ins' libraries,
// githubnext-projections-django and githubnext-projections-python
// (.decisions/0102-built-ins-bundled-until-their-package-publishes.md), each as a wheel and an sdist, by the Python Packaging
// Authority's own `build` and the setuptools each pyproject.toml names, installed through the package proxy pip is
// configured with (PIP_INDEX_URL in CI). Deterministic: each distribution builds from a copy of the files Git tracks in
// its directory, every file in it and the archives stamped with the commit's time (SOURCE_DATE_EPOCH, which setuptools
// honors), so building a commit twice gives the same bytes. The release proof runs it, then check-dists.mjs proves the
// files.
//
//   node packages/extractors/sdk-python/scripts/release-asset.mjs OUTPUT
//
// Writes each distribution's wheel and sdist into OUTPUT, each with its .sha256.
import {spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {chmodSync, copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename, dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

/** The repository's root. */
export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..')

/** The most a command may write before it is cut off: pip and setuptools are verbose. */
const OUTPUT_BYTES = 64 * 1024 * 1024
/** Every staged file's mode, as a checkout gives a file that isn't executable: none of theirs is. */
const FILE_MODE = 0o644

/**
 * The distributions, in the order they install and publish (the libraries depend on the SDK): each one's name on PyPI,
 * its directory and the import package it ships.
 */
export const distributions = [
  {name: 'githubnext-projections', directory: 'packages/cli/python', module: 'projections'},
  {name: 'githubnext-projections-django', directory: 'packages/extractors/sdk-python/django', module: 'projections_django'},
  {name: 'githubnext-projections-python', directory: 'packages/extractors/sdk-python/python', module: 'projections_python'},
]

/** The Python that builds: PYTHON, else `python3`, which the release proof's runner has. */
export const python = () => process.env.PYTHON || 'python3'

/** What `command` writes, run in `cwd`; throws, with what it wrote, when it fails. */
export function run(command, args, options = {}) {
  const result = spawnSync(command, args, {encoding: 'utf8', maxBuffer: OUTPUT_BYTES, ...options})
  if (result.error) throw new Error(`${command} could not run: ${result.error.message}`)
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status}:\n${result.stderr}${result.stdout}`)
  return result.stdout + result.stderr
}

/** A distribution's `[project] version`, which `tools version` writes: the release version. */
export function projectVersion({directory}) {
  const lines = readFileSync(join(root, directory, 'pyproject.toml'), 'utf8').split(/\r?\n/u)
  const start = lines.findIndex(line => line.trim() === '[project]') + 1
  const end = lines.findIndex((line, at) => at >= start && line.startsWith('['))
  const table = start ? lines.slice(start, end < 0 ? undefined : end) : []
  const version = table.map(line => /^version\s*=\s*"([^"]+)"/u.exec(line)?.[1]).find(Boolean)
  if (!version) throw new Error(`${directory}/pyproject.toml has no [project] version`)
  return version
}

/** The release version every distribution has; throws when they differ. */
export function releaseVersion() {
  const versions = [...new Set(distributions.map(projectVersion))]
  if (versions.length !== 1) throw new Error(`The Python distributions' versions differ: ${versions.join(', ')}`)
  return versions[0]
}

/** PEP 440's spelling of a prerelease's label (https://packaging.python.org/specifications/version-specifiers/). */
const prereleaseLabels = {alpha: 'a', a: 'a', beta: 'b', b: 'b', rc: 'rc', c: 'rc', pre: 'rc', preview: 'rc'}

/** `version` as PEP 440 normalizes it, as the files are named: `0.7.0-rc.4` is `0.7.0rc4`. */
export function pep440(version) {
  const found = /^(\d+\.\d+\.\d+)(?:-([a-z]+)\.?(\d+))?$/u.exec(version)
  if (!found) throw new Error(`${version} has no PEP 440 spelling: a release is X.Y.Z, or X.Y.Z-rc.N (alpha, beta or rc)`)
  const [, release, label, number] = found
  if (label === undefined) return release
  else if (Object.hasOwn(prereleaseLabels, label)) return `${release}${prereleaseLabels[label]}${number}`
  else throw new Error(`${version} has no PEP 440 spelling: its prerelease is alpha, beta or rc`)
}

/** A distribution's name as its files spell it: lowercase, each run of `-`, `_` and `.` one `_`. */
export const fileStem = name => name.toLowerCase().replaceAll(/[-_.]+/gu, '_')

/** The wheel and sdist a distribution builds at `version` (the release's spelling). */
export function assetNames({name}, version) {
  const stem = `${fileStem(name)}-${pep440(version)}`
  return {wheel: `${stem}-py3-none-any.whl`, sdist: `${stem}.tar.gz`}
}

/**
 * The files Git tracks in `directory` (relative to the root), relative to it, less those deleted from the working tree
 * and not yet staged, which `git ls-files` still lists.
 */
export function trackedFiles(directory, repository = root) {
  const cwd = join(repository, directory)
  const deleted = new Set(run('git', ['ls-files', '-z', '--deleted', '--', '.'], {cwd}).split('\0'))
  return run('git', ['ls-files', '-z', '--', '.'], {cwd})
    .split('\0')
    .filter(file => file && !deleted.has(file))
    .toSorted()
}

/** The commit's time, in seconds since the epoch, which every file and archive is stamped with. */
export function commitTime() {
  return run('git', ['log', '-1', '--format=%ct', 'HEAD'], {cwd: root}).trim()
}

/** A new virtual environment's Python, made by `base` in `directory`. */
export function virtualEnvironment(directory, base = python()) {
  run(base, ['-m', 'venv', directory])
  return process.platform === 'win32' ? join(directory, 'Scripts', 'python.exe') : join(directory, 'bin', 'python')
}

/** Copies the files Git tracks in a distribution's directory to `staging`, with the mode a checkout gives them. */
function stage({directory}, staging) {
  for (const file of trackedFiles(directory)) {
    const target = join(staging, file)
    mkdirSync(dirname(target), {recursive: true})
    copyFileSync(join(root, directory, file), target)
    chmodSync(target, FILE_MODE)
  }
}

/** A setuptools warning, which fails a build as a lint would: a deprecated pyproject.toml field among them. */
const buildWarning = /^\s*WARNING\b|\b(?:SetuptoolsDeprecationWarning|SetuptoolsWarning|UserWarning)\b/u

/**
 * Rewrites the sdist `argv[1]` as setuptools would were it reproducible, which it isn't: its members in order of name,
 * each stamped with `argv[2]`, owned by root, a directory or executable 0755 and any other file 0644, gzipped with no
 * name or time. The bytes of every member stay as they are. setuptools stamps the files it writes (PKG-INFO,
 * setup.cfg, the egg-info) with the time it ran, names the builder's user and group, and gzips with the time.
 */
const normalizeSdist = `
import gzip, io, sys, tarfile
path, epoch = sys.argv[1], int(sys.argv[2])
with tarfile.open(path, "r:gz") as source:
    members = [(member, source.extractfile(member).read() if member.isfile() else None) for member in source.getmembers()]
buffer = io.BytesIO()
with tarfile.open(fileobj=buffer, mode="w", format=tarfile.PAX_FORMAT) as target:
    for member, data in sorted(members, key=lambda pair: pair[0].name):
        member.mtime = epoch
        member.uid = member.gid = 0
        member.uname = member.gname = "root"
        member.mode = 0o755 if member.isdir() or member.mode & 0o100 else 0o644
        member.pax_headers = {}
        target.addfile(member, io.BytesIO(data) if data is not None else None)
with open(path, "wb") as out, gzip.GzipFile(filename="", mode="wb", fileobj=out, mtime=0, compresslevel=9) as zipped:
    zipped.write(buffer.getvalue())
`

/**
 * Builds every distribution's sdist and, from it, its wheel into `output`, stamped with `epoch`: their paths, in the
 * distributions' order, each wheel before its sdist. `build` comes through the package proxy, as each build's setuptools
 * does.
 */
export function buildDistributions(output, epoch = commitTime()) {
  const destination = resolve(output)
  mkdirSync(destination, {recursive: true})
  const scratch = mkdtempSync(join(tmpdir(), 'projections-python-build-'))
  try {
    const builder = virtualEnvironment(join(scratch, 'build-env'))
    run(builder, ['-m', 'pip', 'install', '--quiet', '--disable-pip-version-check', 'build'])
    const version = releaseVersion()
    return distributions.flatMap(distribution => {
      const staging = join(scratch, fileStem(distribution.name))
      stage(distribution, staging)
      const built = join(scratch, `${fileStem(distribution.name)}-dist`)
      // With neither --sdist nor --wheel, build makes the sdist, then the wheel from it, so the sdist is proved whole.
      const said = run(builder, ['-m', 'build', '--outdir', built, staging], {env: {...process.env, SOURCE_DATE_EPOCH: epoch}})
      const warning = said.split('\n').find(line => buildWarning.test(line))
      if (warning) throw new Error(`Building ${distribution.name} warned: ${warning.trim()}\n${said}`)
      const names = assetNames(distribution, version)
      const found = readdirSync(built).toSorted()
      const wanted = [names.sdist, names.wheel].toSorted()
      if (JSON.stringify(found) !== JSON.stringify(wanted)) {
        throw new Error(`Building ${distribution.name} gave ${found.join(', ')}, not ${wanted.join(', ')}`)
      }
      run(builder, ['-c', normalizeSdist, join(built, names.sdist), epoch])
      return [names.wheel, names.sdist].map(name => {
        copyFileSync(join(built, name), join(destination, name))
        return join(destination, name)
      })
    })
  } finally {
    rmSync(scratch, {recursive: true, force: true})
  }
}

/** Writes `<file>.sha256`, as `sha256sum` writes it: its hash in hex, two spaces and its name. */
export function writeChecksum(file) {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex')
  writeFileSync(`${file}.sha256`, `${hash}  ${basename(file)}\n`)
  return hash
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [output] = process.argv.slice(2)
  if (!output) throw new Error('Usage: node packages/extractors/sdk-python/scripts/release-asset.mjs OUTPUT')
  for (const file of buildDistributions(output)) console.log(`${basename(file)} (sha256 ${writeChecksum(file)})`)
}
