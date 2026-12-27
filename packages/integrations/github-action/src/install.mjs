// Installs the Projections CLI for the runner: a verified release asset, a source build, or one an earlier step installed.
// It uses no token on any host: the release is public on github.com, so it downloads the asset, its checksum and its
// attestation bundle from the release with no credential, and verifies the bundle locally, calling no GitHub API.
import {spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {githubOutput, sha256} from './lib.mjs'
import {
  attestationIdentityProblem,
  bundleAsset,
  compareTags,
  expectedDigest,
  isMajorTag,
  lastReleaseWithoutBundle,
  latestFloor,
  latestReleaseUrl,
  latestTagFromRedirect,
  majorFromCheckout,
  predatesBundles,
  projectionsRepository,
  projectionsRepositoryId,
  releaseAsset,
  releaseBefore,
  releaseDownloadUrl,
  releaseHost,
  releaseSignerIdentity,
  releaseSignerPattern,
  releaseTag,
} from './release.mjs'
import {ghEnvironment, tokenVariables, tool, toolEnvironment} from './tools.mjs'

// Attempts curl makes at a transient failure of a request.
const retries = 3
// Seconds curl waits to connect before a request fails, so an unreachable host fails the step quickly.
const connectTimeoutSeconds = 30
// Seconds one request may take in all, the CLI's download included, so a stalled one can't hang the job.
const requestTimeoutSeconds = 600
// Identifies the Action's requests to github.com.
const userAgent = 'githubnext-projections-action'

// No token reaches any process the install starts (gh, curl, cargo or the CLI), whatever the workflow set.
for (const name of tokenVariables) Reflect.deleteProperty(process.env, name)
const temporary = process.env.RUNNER_TEMP
if (!temporary) throw new Error('RUNNER_TEMP is not set; run this inside GitHub Actions')
const directory = path.join(temporary, 'projections-cli')

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {stdio: 'inherit', ...options})
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed with exit status ${result.status}`)
  return result
}
/** `text` as a workflow command's message, so a line break or `%` in it can't end the command or start another. */
const workflowCommandData = text => text.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
function output(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, githubOutput(name, value, `ghadelimiter_${randomUUID()}`))
}
/**
 * Runs `step`, turning its failure into one that names what works instead, for example where the job can't reach
 * github.com. The install never falls back to an unverified CLI.
 */
async function needed(what, step) {
  try {
    return await step()
  } catch (error) {
    throw new Error(
      `Couldn't ${what}: ${error.message}. The Action never installs an unverified CLI. ` +
        `Either let the job reach ${releaseHost} and Sigstore's trust roots, set build-from-source: true, ` +
        `or install and verify the CLI in an earlier step and pass its path as cli-path.`,
      {cause: error},
    )
  }
}
/**
 * A GET to github.com that carries no credential, written to `file`: a public repository serves its releases to anyone.
 * It runs curl, which every hosted runner image has, because curl honours the runner's HTTPS_PROXY and NO_PROXY, as
 * Node's fetch doesn't. `--disable` must come first: it stops curl reading a `.curlrc`, which could add credentials of
 * its own. With `missing`, a 404 is `false` rather than a failure.
 */
function download(url, file, {missing = false} = {}) {
  const status = Number(curl(url, ['--location', '--proto-redir', '=https', '--output', file, '--write-out', '%{http_code}']))
  if (status >= 200 && status < 300) return true
  rmSync(file, {force: true})
  if (missing && status === 404) return false
  throw new Error(`${url} answered HTTP ${status}`)
}
/** Runs curl for `url` with no credential, which `download` describes, and returns what `--write-out` wrote. */
function curl(url, args) {
  const common = ['--disable', '--silent', '--show-error', '--proto', '=https', '--retry', String(retries)]
  const limits = ['--connect-timeout', String(connectTimeoutSeconds), '--max-time', String(requestTimeoutSeconds)]
  const result = spawnSync(tool('curl'), [...common, ...limits, '--user-agent', userAgent, ...args, url], {
    cwd: temporary,
    env: toolEnvironment(),
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  })
  if (result.error) throw new Error(`curl couldn't run (${result.error.message})`)
  if (result.status !== 0) throw new Error(`${url} couldn't be reached (curl exit status ${result.status}: ${result.stderr.trim()})`)
  return result.stdout.trim()
}
/**
 * The tag of `repository`'s latest release, from where its `releases/latest` page redirects (not the REST API), so
 * every download and the verification's `--source-ref` pin that one release.
 */
function latestTag(repository) {
  const page = path.join(directory, 'latest-release.html')
  const [status, location] = curl(latestReleaseUrl(repository), ['--output', page, '--write-out', '%{http_code} %{redirect_url}']).split(
    ' ',
  )
  rmSync(page, {force: true})
  return latestTagFromRedirect(repository, Number(status), location)
}
/**
 * The Action's own version, from the `package.json` beside this script in the Action's checkout, which every command
 * (the project command, and compare from `compare/`) runs it from; `undefined` when it can't be read.
 */
function actionVersion() {
  const manifest = fileURLToPath(new URL('../package.json', import.meta.url))
  if (!existsSync(manifest)) return undefined
  return JSON.parse(readFileSync(manifest, 'utf8')).version
}
/**
 * The release tag to install: the one given, the Action's own version for a major tag (`@v0` installs the release
 * that Action release was cut with, read from its checkout), or the latest release from where `releases/latest`
 * redirects, never older than the Action itself (`latestFloor`) unless `previousRelease` allows it. No releases API
 * is asked.
 */
async function resolveTag(repository, asset) {
  const tag = releaseTag(process.env.INPUT_VERSION, process.env.ACTION_REF)
  if (isMajorTag(tag)) {
    const action = {ref: process.env.ACTION_REF, repository: process.env.ACTION_REPOSITORY, version: actionVersion()}
    const fromAction = majorFromCheckout(tag, action)
    if (!fromAction.tag) {
      const ownRelease = (process.env.ACTION_REPOSITORY ?? '').toLowerCase() === projectionsRepository
      const what =
        (process.env.INPUT_VERSION ?? '').trim() && ownRelease
          ? `Leave version empty to install the Action's own release, or set it to an exact release tag (vX.Y.Z) or to latest`
          : `Set version to an exact release tag (vX.Y.Z) or to latest`
      throw new Error(`${tag} is read from the Action's own release, but ${fromAction.reason}. ${what}`)
    }
    console.log(`${tag} is ${fromAction.tag}, the Action's own version`)
    return fromAction.tag
  }
  if (tag) return tag
  // latest (or an Action pinned to a commit or branch): one concrete release, so an older one can't be passed off as it.
  const latest = await needed(`find ${repository}'s latest release`, () => latestTag(repository))
  const floor = latestFloor(actionVersion())
  if (floor && compareTags(latest, floor) < 0) return previousRelease(repository, latest, floor, asset)
  console.log(`The latest release is ${latest}`)
  return latest
}
/**
 * `latest`, older than `floor` (the Action's own release), only where the workflow sets `allow-previous-release`,
 * `floor` isn't published yet and `latest` is no older than the version just before it (`releaseBefore`), as between
 * a version bump and its release; otherwise the install fails. The workflow, not the network, allows it: whoever can
 * rewrite the `releases/latest` redirect can answer the 404 too.
 */
async function previousRelease(repository, latest, floor, asset) {
  const refused = `${latestReleaseUrl(repository)} redirected to ${latest}, older than this Action's own release ${floor}, so the Action won't install it`
  if (process.env.INPUT_ALLOW_PREVIOUS_RELEASE !== 'true') {
    throw new Error(`${refused}. Set version to an exact release tag, or allow-previous-release: true while ${floor} isn't published`)
  }
  const before = releaseBefore(floor)
  if (compareTags(latest, before) < 0) {
    throw new Error(
      `${latestReleaseUrl(repository)} redirected to ${latest}, older than ${before}, the version just before this Action's own release ${floor}, so the Action won't install it, even with allow-previous-release. Set version to an exact release tag`,
    )
  }
  if (await needed(`check whether ${floor} is published`, () => published(repository, floor, asset))) {
    throw new Error(`${refused}: ${floor} is published. Set version to an exact release tag`)
  }
  console.log(
    `::notice title=Projections CLI older than the Action::${floor}, this Action's own release, isn't published yet, so the Action installs the latest release, ${latest} (allow-previous-release)`,
  )
  return latest
}
/**
 * Whether release `tag` is published, from whether its `asset`'s checksum downloads from the URL every install uses
 * (no API): a 404 says it isn't yet, as between a version bump and its release; any other failure fails the install.
 */
function published(repository, tag, asset) {
  const file = path.join(directory, `published-${asset}.sha256`)
  const found = download(releaseDownloadUrl(repository, tag, `${asset}.sha256`), file, {missing: true})
  rmSync(file, {force: true})
  return found
}
/**
 * Downloads release `tag`'s `asset`, checks its SHA-256, and verifies the release's attestation bundle for it locally
 * (`gh attestation verify --bundle`, which calls no GitHub API, only Sigstore's trust roots on their TUF CDNs). gh
 * checks the approved job's exact identity at this tag (`releaseSignerPattern`) and this tag's release; then every
 * verified certificate must name exactly that job at this tag, checked here as well, and githubnext/projections's
 * repository ID, which no renamed or impostor repository has.
 */
async function installRelease(repository, tag, asset, file) {
  console.log(`Downloading ${asset} from ${repository} ${tag}`)
  const bundle = path.join(directory, bundleAsset(asset))
  for (const name of [asset, `${asset}.sha256`]) {
    await needed(`download ${name}`, () => download(releaseDownloadUrl(repository, tag, name), path.join(directory, name)))
  }
  const actual = sha256(readFileSync(file))
  const expected = expectedDigest(readFileSync(`${file}.sha256`, 'utf8'), asset)
  if (actual !== expected) throw new Error(`${asset} has SHA-256 ${actual}, but ${asset}.sha256 lists ${expected}`)
  await needed(`verify the build provenance of ${asset}`, async () => {
    if (!download(releaseDownloadUrl(repository, tag, bundleAsset(asset)), bundle, {missing: true})) {
      throw new Error(
        predatesBundles(tag)
          ? `${tag} predates the attestation bundle the Action verifies (releases after ${lastReleaseWithoutBundle} attach ${bundleAsset(asset)}), so install a later release`
          : `${tag} has no ${bundleAsset(asset)}`,
      )
    }
    const policy = [
      '--repo',
      repository,
      '--cert-identity-regex',
      releaseSignerPattern(repository, tag),
      '--source-ref',
      `refs/tags/${tag}`,
    ]
    const verified = spawnSync(tool('gh'), ['attestation', 'verify', file, ...policy, '--bundle', bundle, '--format', 'json'], {
      cwd: temporary,
      stdio: ['ignore', 'pipe', 'inherit'],
      encoding: 'utf8',
      env: ghEnvironment({host: releaseHost, temporary}),
    })
    if (verified.error) throw verified.error
    if (verified.status !== 0) throw new Error(`gh attestation verify --bundle failed with exit status ${verified.status}`)
    const problem = attestationIdentityProblem(JSON.parse(verified.stdout || 'null'), {
      repository,
      tag,
      repositoryId: projectionsRepositoryId,
    })
    if (problem) throw new Error(problem)
    console.log(
      `Verified ${asset}'s attestation: signed by ${releaseSignerIdentity(repository, tag)} in repository ${repository} (ID ${projectionsRepositoryId})`,
    )
  })
}

const windows = process.env.RUNNER_OS === 'Windows'
let installed = path.join(directory, 'bin', windows ? 'projections.exe' : 'projections')
const given = (process.env.INPUT_CLI_PATH ?? '').trim()
// A cli-path CLI is left where it is, even when an earlier step put it in this directory.
if (!given) {
  rmSync(directory, {recursive: true, force: true})
  mkdirSync(path.join(directory, 'bin'), {recursive: true})
}

if (given) {
  // An earlier step installed (and, its own way, verified) the CLI. Verifying it here would need the very network access
  // this input avoids, so the Action runs it as it is: the workflow, not the Action, vouches for where it came from.
  if (process.env.INPUT_BUILD_FROM_SOURCE === 'true') throw new Error('Set cli-path or build-from-source, not both')
  installed = path.resolve(given)
  if (!existsSync(installed) || !statSync(installed).isFile()) throw new Error(`cli-path ${given} is not a file`)
  console.log(
    `::notice title=Projections CLI not verified::The Action did not download or verify the CLI at ${workflowCommandData(installed)}: cli-path uses it as the earlier step that put it there left it.`,
  )
} else if (process.env.INPUT_BUILD_FROM_SOURCE === 'true') {
  // The action's own checkout is the public workspace. Nothing from the examined repository is built.
  const root = process.env.GITHUB_ACTION_PATH
  if (!root) throw new Error('GITHUB_ACTION_PATH is not set')
  console.log('Building the Projections CLI from the action source (build-from-source: true)')
  run(process.execPath, ['packages/comparators/default/scripts/build.mjs'], {
    cwd: root,
  })
  // The rules interpreter, which enforces structural rules, is embedded too.
  run(process.execPath, ['packages/comparators/rules/scripts/build.mjs'], {
    cwd: root,
  })
  run('cargo', ['build', '--locked', '--release', '-p', 'projections-cli'], {
    cwd: root,
  })
  // Where Cargo built it: `target/`, unless CARGO_TARGET_DIR or the Cargo configuration moves it.
  const metadata = run('cargo', ['metadata', '--locked', '--format-version', '1', '--no-deps'], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'inherit'],
    encoding: 'utf8',
  })
  const targetDirectory = JSON.parse(metadata.stdout).target_directory
  copyFileSync(path.join(targetDirectory, 'release', windows ? 'projections.exe' : 'projections'), installed)
} else {
  const repository = projectionsRepository
  const asset = releaseAsset(process.env.RUNNER_OS, process.env.RUNNER_ARCH)
  const file = path.join(directory, asset)
  await installRelease(repository, await resolveTag(repository, asset), asset, file)
  copyFileSync(file, installed)
}
if (!given && !windows) chmodSync(installed, 0o755)
const version = spawnSync(installed, ['--version'], {encoding: 'utf8'})
if (version.status !== 0) throw new Error('The installed CLI did not run')
console.log(version.stdout.trim())
output('cli-path', installed)
output('cli-version', version.stdout.trim())
