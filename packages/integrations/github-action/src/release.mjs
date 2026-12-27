// Which CLI release the Action installs, and how it checks the download. No dependencies; Node 20 or later.

/** The release asset for a runner, following GitHub CLI's precompiled extension names. */
export function releaseAsset(runnerOs, runnerArch) {
  const os = {Linux: 'linux', macOS: 'darwin', Windows: 'windows'}[runnerOs]
  const arch = {X64: 'amd64', ARM64: 'arm64'}[runnerArch]
  if (!os || !arch) throw new Error(`Projections publishes no CLI for ${runnerOs} ${runnerArch}. Set build-from-source: true to build it.`)
  return `gh-projections-${os}-${arch}${os === 'windows' ? '.exe' : ''}`
}

const versionTag = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u
const majorTag = /^v\d+$/u

/**
 * The release tag to install: an explicit version, the action's own version tag, or the latest release (`undefined`).
 * A major tag such as `v0` (`uses: githubnext/projections@v0`, or `version: v0`) is returned as it is, for
 * `newestInMajor` to resolve to that major version's newest stable release, never a later major's.
 */
export function releaseTag(version, actionRef) {
  const explicit = (version ?? '').trim()
  if (explicit && explicit !== 'latest') {
    const tag = explicit.startsWith('v') ? explicit : `v${explicit}`
    if (!versionTag.test(tag) && !majorTag.test(tag)) {
      throw new Error(`version must be latest, a major version such as v0 or a release tag such as v0.1.0, not ${explicit}`)
    }
    return tag
  }
  if (!explicit && (versionTag.test(actionRef ?? '') || majorTag.test(actionRef ?? ''))) return actionRef
  return undefined
}

/** Whether `tag` is a major version tag, such as `v0`, that `newestInMajor` resolves. */
export const isMajorTag = tag => majorTag.test(tag ?? '')

/**
 * The newest stable release of the major version `major` (such as `v0`) among `releases`, as `gh release list --json
 * tagName,isDraft,isPrerelease` lists them: `v0.3.1` rather than `v0.10.0-beta.1` or `v1.0.0`.
 */
export function newestInMajor(releases, major) {
  const wanted = Number(major.slice(1))
  const stable = releases
    .filter(release => !release.isDraft && !release.isPrerelease)
    .map(release => ({
      tag: release.tagName,
      parts: /^v(\d+)\.(\d+)\.(\d+)$/u
        .exec(release.tagName ?? '')
        ?.slice(1)
        .map(Number),
    }))
    .filter(release => release.parts?.[0] === wanted)
    .toSorted((a, b) => b.parts[1] - a.parts[1] || b.parts[2] - a.parts[2])
  if (!stable.length) throw new Error(`No stable ${major}.x.y release to install`)
  return stable[0].tag
}

/** Where the CLI's releases and their attestation bundles are published. */
export const releaseHost = 'github.com'

/** The repository whose releases publish the CLI: the only one the Action installs from. */
export const projectionsRepository = 'githubnext/projections'

/**
 * The release a major tag such as `v0` installs, read from the Action's own checkout with no API request: at
 * `uses: githubnext/projections@v0`, the checkout is the commit `v0` points to, the newest stable v0 release's, and
 * its `package.json` carries that release's version (`tools version --tag` holds every shipped manifest to the tag
 * when the release is cut). That holds only for an Action from githubnext/projections, whose releases publish the CLI.
 * `{reason}` says why the checkout can't tell, and the install fails then rather than ask the releases API: an Action
 * from another repository, or an explicit `version: v0` on an Action pinned to a branch, a commit or another version.
 */
export function majorFromCheckout(major, action) {
  const {ref, repository, version} = action
  if ((repository ?? '').toLowerCase() !== projectionsRepository) {
    return {reason: `the Action comes from ${repository || 'an unknown repository'}, not ${projectionsRepository}`}
  }
  if (ref !== major) return {reason: `the Action runs from ${ref || 'an unknown ref'}, not ${major}`}
  const tag = `v${version ?? ''}`
  if (!/^v\d+\.\d+\.\d+$/u.test(tag) || !tag.startsWith(`${major}.`)) {
    return {reason: `the Action's version ${version ?? '(unreadable)'} is not a stable ${major}.x.y release`}
  }
  return {tag}
}

/**
 * The repository ID of githubnext/projections (`gh api repos/githubnext/projections --jq .id`). A bundle attached to a
 * release is checked only against the names in its signing certificate, which a renamed repository, or another one that
 * took its name, would also carry; the certificate's repository ID can't be reused. See
 * https://docs.github.com/en/actions/how-tos/secure-your-work/use-artifact-attestations/verify-attestations-offline
 */
export const projectionsRepositoryId = '1457238537'

/** The workflow whose attestation the release's bundle holds: the approved job (release-approval.yml) signs every asset. */
export const releaseSignerWorkflow = repository => `${repository}/.github/workflows/release-approval.yml`

/** The OIDC issuer of every GitHub Actions signing certificate on github.com. */
export const actionsIssuer = 'https://token.actions.githubusercontent.com'

/**
 * The exact identity (the certificate's subject alternative name) of the approved job that signed release `tag`:
 * `https://github.com/<repository>/.github/workflows/release-approval.yml@refs/tags/<tag>`.
 */
export const releaseSignerIdentity = (repository, tag) => `https://${releaseHost}/${releaseSignerWorkflow(repository)}@refs/tags/${tag}`

/** `text` with every regular-expression metacharacter escaped, for RE2 (gh's Go regexp) and JavaScript alike. */
const escapeRegex = text => text.replaceAll(/[.*+?^${}()|[\]\\/]/gu, '\\$&')

/**
 * `releaseSignerIdentity(repository, tag)` as an anchored pattern for `gh attestation verify --cert-identity-regex`,
 * matching the owner and name without case, as GitHub compares them, and the rest exactly. Unlike gh's own
 * `--signer-workflow`, which up to gh 2.101.0 matched a prefix (GHSA-wjmr-j3rp-mh2g).
 */
export const releaseSignerPattern = (repository, tag) =>
  `^${escapeRegex(`https://${releaseHost}/`)}(?i:${escapeRegex(repository)})${escapeRegex(`/.github/workflows/release-approval.yml@refs/tags/${tag}`)}$`

/**
 * Whether the certificate identity `actual` is `releaseSignerIdentity(repository, tag)`: the whole of it, with only the
 * repository's owner and name compared without case, as GitHub compares them. gh up to 2.101.0 matched
 * `--signer-workflow` as a prefix (GHSA-wjmr-j3rp-mh2g), so another workflow whose path begins with the approval
 * workflow's would pass it; this comparison doesn't depend on gh's.
 */
function isReleaseSigner(actual, repository, tag) {
  const expected = releaseSignerIdentity(repository, tag)
  const repositoryPart = `https://${releaseHost}/${repository}/`.length
  return (
    typeof actual === 'string' &&
    actual.length === expected.length &&
    actual.slice(0, repositoryPart).toLowerCase() === expected.slice(0, repositoryPart).toLowerCase() &&
    actual.slice(repositoryPart) === expected.slice(repositoryPart)
  )
}

/**
 * Why `gh attestation verify --format json`'s results don't prove that the approved job of `repository` signed release
 * `tag`'s asset, or `undefined` when every verified attestation's certificate says exactly that: issued to GitHub
 * Actions, for `releaseSignerIdentity(repository, tag)`, from the source ref `refs/tags/<tag>`, in the repository with
 * ID `repositoryId`.
 */
export function attestationIdentityProblem(results, {repository, tag, repositoryId}) {
  if (!Array.isArray(results) || !results.length) return 'gh attestation verify reported no verified attestation'
  for (const result of results) {
    const certificate = result?.verificationResult?.signature?.certificate ?? {}
    const id = String(certificate.sourceRepositoryIdentifier ?? '')
    if (id !== repositoryId) {
      return `an attestation comes from repository ID ${id || '(none)'}, not ${repositoryId}`
    }
    if (certificate.issuer !== actionsIssuer) {
      return `an attestation's certificate was issued by ${certificate.issuer ?? '(none)'}, not ${actionsIssuer}`
    }
    if (!isReleaseSigner(certificate.subjectAlternativeName, repository, tag)) {
      return `an attestation was signed by ${certificate.subjectAlternativeName ?? '(none)'}, not ${releaseSignerIdentity(repository, tag)}`
    }
    if (certificate.sourceRepositoryRef !== `refs/tags/${tag}`) {
      return `an attestation was made for ${certificate.sourceRepositoryRef ?? '(none)'}, not refs/tags/${tag}`
    }
  }
  return undefined
}

/**
 * The last release published without `<asset>.sigstore.json` beside its assets. Every later release, prereleases
 * included, has one; the Action can't install this release or an earlier one, whose attestations only the API serves.
 */
export const lastReleaseWithoutBundle = 'v0.6.0'

/**
 * Whether release `tag` predates the attached attestation bundle: `lastReleaseWithoutBundle` or older, including that
 * release's prereleases. A tag that isn't a release tag doesn't.
 */
export const predatesBundles = tag => versionTag.test(tag ?? '') && compareTags(tag, lastReleaseWithoutBundle) <= 0

/** The release asset holding `asset`'s attestation bundle, which the release workflow attaches beside it. */
export const bundleAsset = asset => `${asset}.sigstore.json`

/** The URL of release `tag`'s `file` on github.com, which a public repository serves without a token. */
export function releaseDownloadUrl(repository, tag, file) {
  return `https://${releaseHost}/${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(file)}`
}

/** The page that redirects to a repository's latest release, `…/releases/tag/<tag>`: a page, not the REST API. */
export const latestReleaseUrl = repository => `https://${releaseHost}/${repository}/releases/latest`

/**
 * The tag `latestReleaseUrl` redirects to, given the HTTP `status` and redirect `location` it answered: resolved once, so
 * every download and the verification's `--source-ref` name the same release, and an older one can't stand in for it.
 */
export function latestTagFromRedirect(repository, status, location) {
  if (status < 300 || status >= 400 || !URL.canParse(location ?? '')) {
    throw new Error(`${latestReleaseUrl(repository)} answered HTTP ${status} without redirecting to a release`)
  }
  const target = new URL(location)
  const prefix = `/${repository}/releases/tag/`.toLowerCase()
  const tag = target.pathname.toLowerCase().startsWith(prefix) ? decodeURIComponent(target.pathname.slice(prefix.length)) : ''
  if (target.protocol !== 'https:' || target.hostname.toLowerCase() !== releaseHost || !versionTag.test(tag)) {
    throw new Error(`${latestReleaseUrl(repository)} redirected to ${location}, not to one of ${repository}'s releases`)
  }
  return tag
}

/** Orders two strings by their characters' code points, as semantic versioning orders identifiers. */
function byCodePoint(a, b) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/**
 * Orders two prereleases (`rc.2`, `rc.10`) as semantic versioning does: identifier by identifier, numeric ones by
 * value and before alphanumeric ones, which compare by code point; when one runs out first, it comes first.
 */
function comparePrereleases(a, b) {
  const [left, right] = [a.split('.'), b.split('.')]
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    if (left[index] === undefined || right[index] === undefined) return left.length - right.length
    const numeric = [left[index], right[index]].map(identifier => /^\d+$/u.test(identifier))
    if (numeric[0] !== numeric[1]) return numeric[0] ? -1 : 1
    const difference = numeric[0] ? Number(left[index]) - Number(right[index]) : byCodePoint(left[index], right[index])
    if (difference) return difference
  }
  return 0
}

/** Orders release tags oldest first, as semantic versioning does: `v0.4.0-rc.2`, `v0.4.0-rc.10`, `v0.4.0`. */
export function compareTags(a, b) {
  const parse = tag => /^v(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/u.exec(tag)
  const [left, right] = [parse(a), parse(b)]
  if (!left || !right) throw new Error(`Only release tags can be ordered, not ${left ? b : a}`)
  for (const index of [1, 2, 3]) {
    const difference = Number(left[index]) - Number(right[index])
    if (difference) return difference
  }
  if (left[4] === undefined || right[4] === undefined) return Number(left[4] === undefined) - Number(right[4] === undefined)
  return comparePrereleases(left[4], right[4])
}

/**
 * The oldest release `latest` may resolve to, given the version in the Action's own `package.json`, or `undefined`
 * when it sets none. `latest` trusts the `releases/latest` redirect to choose the release, so whoever can change that
 * answer (a proxy that intercepts TLS, say) could offer an older release that is still signed. The Action's version
 * is a released version (`tools version --tag` holds it to the release tag, and between releases it stays at the last
 * one), so once that release is published, a release older than the Action is never the latest. Between a version
 * bump and its release it isn't published yet, and `releaseBefore` bounds the latest instead. A `-dev` version's floor
 * is its base release. A prerelease Action (`0.7.0-rc.1`) sets none: the latest stable release is older than it.
 */
export function latestFloor(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/u.exec(version ?? '')
  if (!match) return undefined
  const [, major, minor, patch, prerelease] = match
  if (prerelease !== undefined && !/^dev(?:\.|$)/u.test(prerelease)) return undefined
  return `v${major}.${minor}.${patch}`
}

/**
 * The oldest release `latest` may resolve to while `floor` (a `latestFloor`) isn't published yet: the version just
 * before it, one less in its last part that isn't 0 and 0 after that (`v0.12.0` for `v0.13.0`, `v0.12.2` for
 * `v0.12.3`). Between a version bump merging and its release, the latest release is at least that one, so this keeps
 * a release older still from standing in for it.
 */
export function releaseBefore(floor) {
  const match = /^v(\d+)\.(\d+)\.(\d+)$/u.exec(floor)
  if (!match) throw new Error(`Only a release tag has a version before it, not ${floor}`)
  const parts = match.slice(1).map(Number)
  const last = parts.findLastIndex(part => part > 0)
  // Up to the last part that isn't 0, as it is but one less there; 0 after it.
  const before = parts.map((part, index) => (index <= last ? part - Number(index === last) : 0))
  return `v${before.join('.')}`
}

/** The expected digest of `asset` in a `sha256sum`-format checksum file, such as the release's `<asset>.sha256`. */
export function expectedDigest(sums, asset) {
  const matches = sums
    .split(/\r?\n/u)
    .map(line => /^([0-9a-f]{64}) [ *]?(.+)$/u.exec(line.trim()))
    .filter(match => match?.[2] === asset)
  if (matches.length !== 1) throw new Error(`The checksum file must list ${asset} exactly once`)
  return matches[0][1]
}
