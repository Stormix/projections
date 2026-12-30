// Pure helpers for the compare command (compare/action.yml): which artifacts it joins, which CLI compares them and
// whether the pull request changed each projection (comment.mjs writes the comment command's comment). It compares
// saved extractions only: CI runs project their own commits, and nothing here extracts or checks out the pull
// request. No dependencies; Node 20 or later.
import {artifactContract} from '../artifact-contract.generated.mjs'
import {pageSize} from '../github.mjs'
import {artifactManifest, commitSha, markdownText, snapshotNotes} from '../lib.mjs'
import {compareTags} from '../release.mjs'
import {shortened} from '../shortened.mjs'

export {artifactManifest, compareTags}
export {comparatorFile} from '../artifact.mjs'
export {baseRuns, stackedRuns} from './workflow-runs.mjs'
/** The comparison's index, beside its images in the artifact the compare command uploads. */
export const comparisonIndex = 'comparison.json'
/** What resolve.mjs hands render.mjs, beside the two artifacts and the CLI. */
export const planFile = 'plan.json'
/** Where resolve.mjs puts the comparator files it read at the base commit, for render.mjs. */
export const comparatorsDirectory = 'comparators'
/** Where an artifact holds a projection's saved document: `projections/<id>.json`. */
export const savedDocumentPath = /^projections\/[a-zA-Z0-9][\w.-]{0,99}\.json$/u
/** The most bytes of a downloaded artifact, zipped and unzipped: 60 projections' documents, with room to spare. */
export const maxArtifactBytes = 1024 * 1024 * 1024
/**
 * Pages of a pull request's runs at its head read for its newest with an artifact: there are a few as a rule, and the
 * newest page may hold none with one.
 */
export const headRunPages = 10
/**
 * The most runs at a pull request's head whose artifacts compare tries, newest first, when a newer one's can't be
 * compared: each is a download, so a pull request's own runs can't make it download without end.
 */
export const maxHeadTries = 5
/** Pages of a base branch commit's push runs, of the compared run's workflow, read: there is one, but for re-runs. */
export const baseRunPages = 1
/**
 * Pages of a base branch's runs since its commit's first run read, to find when the branch moved on from it: the next
 * commit's run is usually on the first, but a late re-run of an older commit reads back further.
 */
export const branchRunPages = 10
/**
 * The most finished base runs a comparison records: every run on those pages, of the base branch's push runs and of the
 * pull request runs of the pull request below in a stack (stackedRuns).
 */
export const maxBaseRuns = 2 * baseRunPages * pageSize
/**
 * Pages of open pull requests into the pushed branch a base branch run's completion reads, most recently updated first:
 * room for maxFanOut once those that don't merge into the pushed commit, or have no completed run at their head, are
 * left out.
 */
export const openPullPages = 3
/**
 * The most pull requests one base branch run's completion compares, those whose run may have merged into its commit
 * first: each is three jobs, and their API requests share the repository's token quota.
 */
export const maxFanOut = 20
/**
 * How long before a run is made the pull request event it runs for may have happened: seconds, as a rule, so an hour
 * is room to spare. A pull request last updated longer than that before the base commit's first run has no run since.
 */
export const runLagMs = 60 * 60 * 1000
/** The most projections drawn: the comment shows each one's images, and GitHub limits how many a comment may hold. */
export const maxDrawn = 20
/** The most bytes of the CLI's output read: its error, and the start of a change list, which the comment cuts shorter. */
export const maxCliOutput = 4 * 1024 * 1024
/** The most characters of one projection's change list the comment shows. */
export const maxChangeText = 4000
/** The most characters of why a projection failed the comment shows: its first diagnostic, `shortened`. */
export const maxFailureText = 500
/** The most characters of a projection's title the comparison's index keeps. */
export const maxTitle = 200

/**
 * The titles the comparison's index lists for a projection, each cut to maxTitle: its `title`, and its base's as
 * `baseTitle` when the pull request renames it, which its pull request artifact was named after until then.
 */
export function indexTitles(title, baseTitle) {
  const capped = value => (typeof value === 'string' ? value.slice(0, maxTitle) : '')
  const titles = {}
  if (capped(title)) titles.title = capped(title)
  if (capped(baseTitle) && capped(baseTitle) !== titles.title) titles.baseTitle = capped(baseTitle)
  return titles
}
/** The most characters GitHub allows in a pull request artifact's name. */
export const maxArtifactName = 231
/** The most characters of the artifact command's `suffix`, so a long title still shows in an artifact's name. */
export const maxArtifactSuffix = 50
/** The word each artifact's name ends with, after the projection's title: `Code breakdown projection`. */
export const artifactNoun = 'projection'
/** What comes between an artifact's name and its projection's ID when two projections' titles give the same name. */
export const artifactIdSeparator = ' - '

/**
 * Why a projection failed, as the comment says it: its first diagnostic's message, cut to `maxFailureText` keeping its
 * end, where an extraction's failure names its first error and the run's log.
 */
export const failureText = diagnostics => shortened(String(diagnostics?.[0]?.message ?? ''), maxFailureText)
/** The most bytes of one image the comment shows; a larger one stays in the artifact. */
export const maxImageBytes = 10 * 1024 * 1024
/**
 * The most seconds the compare command spends recording animations (apng), about a second a recorded frame: none starts
 * after it, so the comparison finishes with its stills well within the pull request workflow's 30-minute compare job.
 */
export const maxAnimationSeconds = 15 * 60
/** The themes each changed projection is drawn in, the comment showing the reader's. */
export const themes = ['light', 'dark']

const artifactVersions = new Set(artifactContract.versions)

const releaseVersion = /^projections (\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]{1,50})?$/u

/** The CLI release a manifest's producer ran (`projections 0.4.0`), as a tag (`v0.4.0`); undefined when it isn't one. */
export function producerTag(manifest) {
  const match = releaseVersion.exec(String(manifest?.producer?.cli ?? '').trim())
  return match ? `v${match.slice(1, 4).join('.')}${match[4] ?? ''}` : undefined
}

/**
 * The CLI releases to try installing, in order, for comparing the two sides: the newer side's, then the other's, then
 * the latest release (`undefined`). `skew` says the sides came from different releases.
 */
export function cliCandidates(baseManifest, headManifest) {
  const tags = [producerTag(baseManifest), producerTag(headManifest)].filter(Boolean)
  const ordered = [...new Set(tags)].toSorted((a, b) => compareTags(b, a))
  const skew = new Set(tags).size > 1
  return {tags: [...ordered, undefined], skew}
}

/** The most characters of an artifact's value the log or the job summary shows. */
export const maxShownValue = 80
// eslint-disable-next-line no-control-regex -- What these strip are the control characters.
const controlCharacters = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu

/** An artifact's value as text that can't break out of where it is shown: JSON, without control characters, capped. */
export function shown(value) {
  const text = (JSON.stringify(value) ?? String(value)).replaceAll(controlCharacters, '')
  return text.length > maxShownValue ? `${text.slice(0, maxShownValue - 1)}…` : text
}

/**
 * A workflow command annotation (`::warning title=…::message`) whose message is one line that can't start another
 * command: control characters dropped and `%` escaped, as the runner reads it.
 */
export function annotation(level, title, message) {
  return `::${level} title=${title}::${String(message).replaceAll(controlCharacters, ' ').replaceAll('%', '%25')}`
}

/** The job summary's account of a comparison that didn't happen, its reason escaped as Markdown. */
export function skippedSummary(reason) {
  return `### Projections\n\nNot compared: ${markdownText(reason)}\n`
}

/**
 * Why `manifest`, downloaded from a run, isn't the artifact that run should have uploaded: a pull request run's
 * projection of its merge commit (`kind: 'pull-request'`, with `head`), or a push run's of `revision` on `ref`
 * (`kind: 'push'`). Undefined when it is.
 */
export function manifestProblem(manifest, expected) {
  if (manifest?.format !== 'projections.artifact' || !artifactVersions.has(manifest.version)) {
    return 'it is not a projections.artifact manifest'
  }
  if (`${manifest.repository?.owner}/${manifest.repository?.name}` !== expected.repository) return `it is not ${expected.repository}'s`
  if (manifest.run?.id !== expected.run) return `it names run ${shown(manifest.run?.id)}, not ${expected.run}`
  if (!Array.isArray(manifest.projections)) return 'it lists no projections'
  const subject = manifest.subject
  if (expected.kind === 'pull-request') {
    if (subject?.kind !== 'pull-request' || !Number.isSafeInteger(subject.number) || subject.number < 1) {
      return 'it is not a pull request run'
    }
    if (subject.head !== expected.head) return `it projected head ${shown(subject.head)}, not ${expected.head.slice(0, 12)}`
    if (!commitSha.test(subject.revision ?? '') || !commitSha.test(subject.base ?? '')) return 'its subject names no merge commit'
    return undefined
  }
  if (subject?.kind !== 'push' || subject.revision !== expected.revision || subject.ref !== expected.ref) {
    return `it is not a push run of ${expected.revision.slice(0, 12)} on ${expected.ref}`
  }
  return undefined
}

/** The comparison's base: the base branch commit the merge commit merges into, its first parent; it must merge `head`. */
export function mergeParents(commit, head) {
  const parents = (commit?.parents ?? []).map(parent => parent?.sha)
  if (parents.length !== 2 || parents[1] !== head || !commitSha.test(parents[0] ?? '')) return undefined
  return parents[0]
}

/**
 * What to do with a projection given its entries in the base and head manifests (either may be missing): `compare`
 * both extractions, draw the head alone (`draw: 'head'`), or only report it. `notable` projections keep the comment.
 * `withheld`, in a stack, says its base extraction came from the pull request below's run and a push run might not
 * have matched it: it would be compared, but isn't. `not-produced` and `unavailable` say one side has no extraction to
 * compare; `absent`, that neither side has one.
 */
export function projectionPlan(base, head, withheld = false) {
  if (!head) return {status: 'removed', notable: true}
  // A failure is news unless the base failed too: a projection new in this pull request that fails is shown.
  if (head.status === 'error') return {status: 'failed', notable: base?.status !== 'error'}
  // Neither side has an extraction of it, so nothing went uncompared.
  if (head.status === 'not-produced' && base?.status !== 'extracted') return {status: 'absent', notable: false}
  if (head.status === 'not-produced') return {status: 'not-produced', notable: false}
  if (!base) return {status: 'added', notable: true, draw: 'head'}
  if (base.status !== 'extracted') return {status: 'unavailable', notable: false}
  if (withheld) return {status: 'withheld', notable: false}
  return {status: 'compare'}
}

/** How many items a comparison adds, removes and modifies. */
export function changeCounts(comparison) {
  const counts = {added: 0, removed: 0, modified: 0}
  for (const change of comparison?.comparison?.changes ?? []) if (change.status in counts) counts[change.status]++
  return counts
}

/** The most bytes of a comparator file the compare command reads: every host's limit (docs/contracts/comparisons.md). */
export const maxComparatorBytes = artifactContract.comparator.maxBytes
/** The longest comparator file path, from the repository's root, the compare command reads: a definition's longest path. */
const maxComparatorPath = artifactContract.comparator.maxPathLength
/** What a comparator file is named: `comparator.yaml`, or `<name>.comparator.yaml` (or `.yml`), as the schema says. */
const comparatorName = /(?:^|[/.])comparator\.ya?ml$/u

/**
 * A definition's comparator file path as a path from the repository's root, for reading it at a revision: its `.`
 * segments dropped, or undefined for one that leaves the repository's root (`..`, absolute) or isn't a comparator file.
 * Paths are relative to the definition's project, which the artifacts don't record, so a projection in a nested
 * project (`working-directory`) names a file the repository's root doesn't have.
 */
export function comparatorPath(file) {
  if (typeof file !== 'string' || [...file].length > maxComparatorPath || /[\\\0]/u.test(file) || /^[A-Za-z]:/u.test(file)) return undefined
  const segments = file.split('/').filter(segment => segment !== '.')
  if (segments.some(segment => segment === '' || segment === '..')) return undefined
  const joined = segments.join('/')
  return comparatorName.test(joined) ? joined : undefined
}

/** Whether two saved extractions come from one definition, as the digests they record say. */
export function sameDefinition(a, b) {
  const digest = document => document?.provenance?.definitionDigest
  return typeof digest(a) === 'string' && digest(a) === digest(b)
}

/** The most characters of one note, or of the reason the base is missing, the comment shows. */
export const maxNoteText = 1000
/** The most notes about the whole comparison, or about one projection, the comment shows. */
export const maxNotes = 10

/**
 * The most notices a comparison carries, and the most characters of each: the CLI's limits, as the comparison
 * document's schema states them (`notices` in `@githubnext/projections-schemas/schemas/comparison-document/v0.json`).
 * The comment keeps every notice whole: a cut lead would drop what it says the changes may come from.
 */
export const maxNotices = 20
export const maxNoticeText = 4096

/**
 * A saved comparison's notices, in the CLI's words and order: what qualifies its changes, such as a changed extractor
 * configuration, which the CLI's attribution leads with (docs/contracts/comparisons.md), and anything else the
 * comparison says besides its changes, with an unrecorded side's note last. Within the CLI's limits (`maxNotices`,
 * `maxNoticeText`), so each is whole. Undefined when it has none, so the index leaves them out. The CLI that wrote the
 * comparison holds each to a nonempty string; the comment escapes them.
 */
export function comparisonNotices(comparison) {
  const notices = Array.isArray(comparison?.notices) ? comparison.notices.slice(0, maxNotices) : []
  return notices.length ? notices.map(notice => String(notice).slice(0, maxNoticeText)) : undefined
}

/** Whether a comparison failed because the two sides were extracted with different definitions. */
export const redefined = message => /different projection definitions/u.test(message ?? '')

/**
 * Whether a projection lacks a comparable extraction on one side.
 * @param {{status: string}} projection
 */
export const incompleteProjection = ({status}) => status === 'not-produced' || status === 'unavailable' || status === 'withheld'

/** Whether the comparison has anything to show: else the sticky comment is deleted. */
export function notable(index) {
  return Boolean(index.base?.missing) || index.projections.some(projection => projection.notable || incompleteProjection(projection))
}

/** A projection's interactive viewer, with html: `<id>.html`. */
export const htmlName = id => `${id}.html`
/** Where the compare command writes each projection's pull request artifact page, in the comparison directory. */
export const prArtifactDirectory = 'pr-artifacts'
/** A projection's pull request artifact page, in `prArtifactDirectory`. */
export const prArtifactPath = id => `${prArtifactDirectory}/${id}.html`
/** The largest artifact body GitHub accepts: 16 MiB (`422 body exceeds the size limit` above it). */
export const maxPrArtifactBytes = 16 * 1024 * 1024

/** A projection's image in the artifact and on the snapshots branch: a snapshot's own name. */
export {snapshotName as imageName} from '../lib.mjs'

/** A changed projection's animated image, with apng, in the artifact and on the snapshots branch. */
export {animationName} from '../lib.mjs'

/**
 * Whether `files` (a projection's images, or its animations with apng) are absent, or a list whose every entry names a
 * theme, its file at `name` and a SHA-256.
 */
export function listsImages(id, files, name) {
  const valid = file => themes.includes(file?.theme) && file.path === name(id, file.theme) && /^[0-9a-f]{64}$/u.test(file.sha256 ?? '')
  return files === undefined || (Array.isArray(files) && files.every(valid))
}

/** Adds the notes and warnings the CLI printed drawing `id` to `notes`, once each, warning of its warnings. */
export function keepNotes(id, stderr, notes) {
  for (const note of snapshotNotes(stderr)) {
    if (note.severity === 'warning') console.log(annotation('warning', `Projection ${id}`, note.message))
    // The sandbox is the runner's own business.
    if (!/sandbox is off/u.test(note.message) && !notes.includes(note.message)) notes.push(note.message)
  }
}
