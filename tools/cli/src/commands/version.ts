// `tools version`: the release version every shipped manifest carries (docs/maintainers/releasing.md). Without a
// version it checks them, against a release tag with --tag; with one it sets them all, assembles the changelog
// fragments into CHANGELOG.md (changelog.d/README.md), crediting each entry's outside authors as GitHub has them
// (changelog-credit.ts; --offline leaves the credit unresolved), then checks, its release notes' length among them.
import {changelogFile, readFragments, type Fragment} from '../lib/changelog.ts'
import {CreditError, creditFragments, creditHint, type CreditLookup} from '../lib/changelog-credit.ts'
import {ghCreditLookup} from '../lib/changelog-credit-github.ts'
import {foldFragments} from '../lib/changelog-notes.ts'
import {isVersion, readRelease, tagVersion, type VersionProblem} from '../lib/release.ts'
import {setReleaseVersion} from '../lib/release-bump.ts'
import {pendingRemovals} from '../lib/pending-removals.ts'
import {versionProblems} from '../lib/release-check.ts'
import {releaseNotesReport} from '../lib/release-notes.ts'
import {feedbackRepository} from './feedback.ts'
import {UsageError} from './work/change-set.ts'

/** Looks pull requests up in this repository on GitHub with `gh`, saying so on stderr before each request. */
export function creditLookup(root: string): CreditLookup {
  return numbers =>
    ghCreditLookup(root, feedbackRepository(root), line => {
      process.stderr.write(`${line}\n`)
    })(numbers)
}

export interface VersionOptions {
  set?: string | undefined
  tag?: string | undefined
  /** Fold without looking credit up, marking it unresolved: a local preview, which the `changelog` gate keeps from merging. */
  offline?: boolean | undefined
  /** How the fold looks pull requests up: `gh`, unless a test says otherwise. */
  lookup?: CreditLookup | undefined
}

/** The fragments `set` folds, credited, or a usage error naming every problem before anything changes. */
function creditedFragments(root: string, options: VersionOptions): Fragment[] {
  const {fragments, problems} = readFragments(root)
  if (problems.length) {
    const [first] = problems
    throw new UsageError(
      `${problems.length} changelog fragment problem(s), first ${first?.file ?? ''}${first?.line === undefined ? '' : `:${first.line}`}: ${first?.message ?? ''}`,
      'Fix them (npm run tools -- changelog lists them all), then bump again: nothing was changed',
    )
  }
  try {
    return creditFragments(root, fragments, options.offline ? {offline: true} : {lookup: options.lookup ?? creditLookup(root)})
  } catch (error) {
    if (!(error instanceof CreditError)) throw error
    throw new UsageError(`Changelog credit can't be resolved:\n${error.message}`, creditHint)
  }
}

export interface VersionReport {
  status: 'pass' | 'fail'
  version: string
  tag?: string
  released: {crates: number; workspaces: number}
  changed?: string[]
  /** With a version: how many changelog fragments became its notes in CHANGELOG.md. */
  notes?: number
  problems: VersionProblem[]
  next: string[]
}

/** What a version check or bump found, for what to do next. */
interface VersionOutcome {
  set: string | undefined
  tag: string | undefined
  version: string | undefined
  /** Whether the release's notes are too long for a GitHub release. */
  notesTooLong: boolean
  failed: boolean
  changed: string[] | undefined
  /** Whether changelog.d/ had fragments to assemble into the release's notes. */
  noted: boolean
}

/**
 * What to do after a version check or bump: shorten notes too long for the release, else set the version every
 * manifest shares, else review the bump and commit it, else nothing.
 */
function versionNext(outcome: VersionOutcome): string[] {
  const {set, tag, version, changed} = outcome
  if (outcome.notesTooLong) {
    return [`# Shorten CHANGELOG.md's notes as the problem says, then check again: npm run tools -- changelog ${set ?? ''}`]
  }
  if (outcome.failed) return [`npm run tools -- version ${tag ? tagVersion(tag) : (version ?? '<version>')}  # sets every shipped manifest`]
  if (!(changed?.length !== undefined && changed.length > 0)) return []
  return [
    ...(set !== undefined && !outcome.noted
      ? ['# changelog.d/ had no fragments, so CHANGELOG.md has no notes for this version']
      : ['# Review and edit CHANGELOG.md: write an intro, and check each section reads well']),
    'npm ci',
    'cargo check --workspace --locked',
    'git commit -am "Release <version>"',
  ]
}

export function versionReport(root: string, options: VersionOptions): VersionReport {
  if (options.tag !== undefined && !tagVersion(options.tag)) throw new UsageError(`${options.tag} is not a release tag such as v0.1.0`)
  if (options.set !== undefined && !isVersion(options.set)) {
    throw new UsageError(`${options.set} is not a release version`, 'MAJOR.MINOR.PATCH, optionally with a prerelease: 0.2.0, 0.2.0-beta.1')
  }
  // Everything that can stop the bump, credit lookups included, runs before it changes anything.
  const pending = options.set === undefined ? [] : pendingRemovals(root, options.set)
  if (pending.length) {
    throw new UsageError(
      `${options.set} is a major release, but ${pending.length} schema field(s) still await removal:\n${pending.map(problem => `${problem.file}${problem.line === undefined ? '' : `:${problem.line}`}: ${problem.message}`).join('\n')}`,
      "Ship each schema's next major without them and empty the ledger (decision 0093), then bump again: nothing was changed",
    )
  }
  const fragments = options.set === undefined ? [] : creditedFragments(root, options)
  const bumped = options.set === undefined ? undefined : setReleaseVersion(root, options.set)
  const notes = options.set === undefined ? [] : foldFragments(root, options.set, fragments)
  const changed = bumped === undefined ? undefined : [...bumped, ...notes]
  const {version, crates, workspaces} = readRelease(root)
  const problems = versionProblems(root, options.tag)
  // The bump is the last step before tagging, so the place to find notes too long for a GitHub release.
  const notesProblems = options.set === undefined ? [] : releaseNotesReport(root, options.set).problems
  problems.push(...notesProblems.map(({file = changelogFile, line, message}) => ({file, ...(line === undefined ? {} : {line}), message})))
  const next = versionNext({
    set: options.set,
    tag: options.tag,
    version,
    notesTooLong: notesProblems.length > 0,
    failed: problems.length > 0,
    changed,
    noted: notes.length > 0,
  })
  return {
    status: problems.length ? 'fail' : 'pass',
    version: version ?? 'none',
    ...(options.tag === undefined ? {} : {tag: options.tag}),
    released: {
      crates: crates.filter(crate => crate.released).length,
      workspaces: workspaces.filter(workspace => workspace.released).length,
    },
    ...(changed === undefined ? {} : {changed}),
    ...(options.set === undefined ? {} : {notes: Math.max(notes.length - 1, 0)}),
    problems,
    next,
  }
}
