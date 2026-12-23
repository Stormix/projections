// How versions are read and ordered: SemVer's (`1.2.3`, `^18.3.0`, `1.0.0-rc.1`) and PEP 440's (`1.2.2.post1`,
// `8.5.1.dev`, `1.0rc1`), which the dependencies renderer's statuses and summary name the moves of (see versions.ts).

export interface ParsedVersion {
  /** A PEP 440 epoch (`1!2.0`), else 0. */
  epoch: number
  core: number[]
  /** A SemVer pre-release's identifiers (`rc.1`: `rc`, `1`), or a PEP 440 one's phase and number (`b2`: `b`, `2`). */
  pre: string[]
  /** A PEP 440 post-release's number (`.post1`), if it is one. */
  post?: number | undefined
  /** A PEP 440 development release's number (`.dev0`), if it is one. */
  dev?: number | undefined
  /** A PEP 440 local version's segments, lowercased (`+Linux.1`: `linux`, `1`); SemVer's build metadata isn't kept. */
  local: string[]
}

/** A plain or range-prefixed semantic version (`1.2.3`, `^18.3.0`, `v2`, `4.0.0.0-rc.1+build`). */
const semanticVersion = /^(?:[\^~=v]|[<>]=?)?\s*(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u

/**
 * A plain or range-prefixed PEP 440 version: an epoch (`1!`), a release, then a pre-release (`a1`, `.beta2`, `rc`), a
 * post-release (`.post1`) and a development release (`.dev0`), any number of them left out (`8.5.1.dev` is
 * `8.5.1.dev0`), and a local version (`+cu121`).
 */
const pep440Version =
  /^(?:[\^~=v]|[<>]=?)?\s*(?:(\d+)!)?(\d+(?:\.\d+)*)(?:[-_.]?(alpha|beta|preview|pre|rc|[abc])[-_.]?(\d*))?(?:[-_.]?post[-_.]?(\d*))?(?:[-_.]?dev[-_.]?(\d*))?(?:\+([0-9a-z]+(?:[-_.][0-9a-z]+)*))?$/iu

/** PEP 440's normal spelling of each pre-release phase: `alpha` is `a`, `beta` `b`, and `c`, `pre` and `preview` `rc`. */
const preReleasePhases: Record<string, string> = {
  a: 'a',
  alpha: 'a',
  b: 'b',
  beta: 'b',
  c: 'rc',
  pre: 'rc',
  preview: 'rc',
  rc: 'rc',
}

/** A PEP 440 segment's number, which a version may leave out: none written is 0. */
const segmentNumber = (digits: string | undefined): number | undefined => (digits === undefined ? undefined : Number(digits || '0'))

/** A semantic version, if `text` is one. */
function parseSemantic(text: string): ParsedVersion | undefined {
  const semantic = semanticVersion.exec(text.trim())
  if (!semantic) return undefined
  const [, release = '', pre] = semantic
  return {epoch: 0, core: release.split('.').map(Number), pre: pre ? pre.split('.') : [], local: []}
}

/** A PEP 440 version, if `text` is one. */
function parsePep440(text: string): ParsedVersion | undefined {
  const pep440 = pep440Version.exec(text.trim())
  if (!pep440) return undefined
  const [, epoch = '0', release = '', phase, preNumber, post, dev, local] = pep440
  const preReleasePhase = phase && preReleasePhases[phase.toLowerCase()]
  return {
    epoch: Number(epoch),
    core: release.split('.').map(Number),
    pre: preReleasePhase ? [preReleasePhase, String(segmentNumber(preNumber))] : [],
    post: segmentNumber(post),
    dev: segmentNumber(dev),
    local: local ? local.toLowerCase().split(/[-_.]/u) : [],
  }
}

/**
 * Two versions read by one scheme, so their pre-releases compare alike: semantic versions when both are, else PEP 440
 * versions when both are (`1.0-rc1` and `1.0rc2`, `1.2.2.post1` and `1.3.0`); anything else (commit hashes, tags,
 * compound ranges) isn't ordered. The cases in packages/schemas/fixtures/pep440-versions.json read alike here and in
 * the CLI's sweep.
 */
export function parseVersions(before: string, after: string): [ParsedVersion, ParsedVersion] | undefined {
  const semantic = [parseSemantic(before), parseSemantic(after)] as const
  if (semantic[0] && semantic[1]) return [semantic[0], semantic[1]]
  const pep440 = [parsePep440(before), parsePep440(after)] as const
  if (pep440[0] && pep440[1]) return [pep440[0], pep440[1]]
  return undefined
}

function comparePre(left: string[], right: string[]): number {
  // A release outranks its prereleases.
  if (!left.length || !right.length) return right.length - left.length
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index],
      b = right[index]
    if (a === undefined || b === undefined) return a === undefined ? -1 : 1
    const numeric = /^\d+$/u.test(a),
      otherNumeric = /^\d+$/u.test(b)
    if (numeric && otherNumeric) {
      if (Number(a) !== Number(b)) return Number(a) - Number(b)
      continue
    }
    if (numeric !== otherNumeric) return numeric ? -1 : 1
    if (a !== b) return a < b ? -1 : 1
  }
  return 0
}

/** The order of two version numbers, part by part, a missing part being 0. */
export function compareCores(left: number[], right: number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const order = (left[index] ?? 0) - (right[index] ?? 0)
    if (order) return order
  }
  return 0
}

/**
 * Where a version stands among its release's, in PEP 440's order: a development release of the release itself
 * (`1.0.dev0`) comes before its pre-releases (`1.0a1`), which come before the release and its post-releases.
 */
type Phase = 'development' | 'pre-release' | 'release'

/** The phases, from first to last. */
const phaseOrder: readonly Phase[] = ['development', 'pre-release', 'release']

function phaseOf(version: ParsedVersion): Phase {
  if (version.pre.length) return 'pre-release'
  else if (version.dev !== undefined && version.post === undefined) return 'development'
  else return 'release'
}

/** Where a missing segment sorts against a written one: before it (a post-release's), or after it (a development release's). */
const absentSegmentOrder: Record<'first' | 'last', number> = {first: -1, last: 1}

/** The order of two optional segment numbers: a post-release's comes after none, a development release's before none. */
function compareSegments(left: number | undefined, right: number | undefined, absent: 'first' | 'last'): number {
  if (left === right) return 0
  else if (left === undefined) return absentSegmentOrder[absent]
  else if (right === undefined) return -absentSegmentOrder[absent]
  else return left - right
}

/** The order of two versions of the same release by what makes one a pre-release: phase, pre-release, development release. */
export function comparePrerelease(left: ParsedVersion, right: ParsedVersion): number {
  return (
    phaseOrder.indexOf(phaseOf(left)) - phaseOrder.indexOf(phaseOf(right)) ||
    comparePre(left.pre, right.pre) ||
    compareSegments(left.dev, right.dev, 'last')
  )
}

/**
 * The order of two PEP 440 local versions, segment by segment: none comes first, then a shorter one, a number after a
 * word, numbers by value and words alphabetically.
 */
export function compareLocal(left: string[], right: string[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index],
      b = right[index]
    if (a === undefined || b === undefined) return a === undefined ? -1 : 1
    const numeric = /^\d+$/u.test(a),
      otherNumeric = /^\d+$/u.test(b)
    if (numeric !== otherNumeric) return numeric ? 1 : -1
    const order = numeric ? Number(a) - Number(b) : a.localeCompare(b, 'en')
    if (order) return order
  }
  return 0
}

/**
 * The order of two versions of the same release, as PEP 440 orders them: by phase and pre-release, post-release,
 * development release, then local version.
 */
export function compareWithinRelease(left: ParsedVersion, right: ParsedVersion): number {
  return (
    phaseOrder.indexOf(phaseOf(left)) - phaseOrder.indexOf(phaseOf(right)) ||
    comparePre(left.pre, right.pre) ||
    compareSegments(left.post, right.post, 'first') ||
    compareSegments(left.dev, right.dev, 'last') ||
    compareLocal(left.local, right.local)
  )
}
