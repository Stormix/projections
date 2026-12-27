// Whether a release's notes fit a GitHub release, checked before tagging (docs/maintainers/releasing.md#release-notes):
// GitHub rejects a release body over 125,000 characters, and dist's body is the version's CHANGELOG.md section with its
// install, download and attestation sections after it. `tools changelog <version>` and the release bump
// (`tools version <version>`) estimate it here; the release pull request's CI measures dist's own body
// (tools/scripts/release-notes.mjs check), and a release that is tagged anyway links its Fixes to CHANGELOG.md.
import {changelogFile, fragmentDirectory, readFragments, type Fragment} from './changelog.ts'
import {assembleChangelog, notesVersion} from './changelog-notes.ts'
import type {Problem} from './problems.ts'
import {readText} from './repo.ts'
import {distAllowance, fixesHeadingLevel, fixesLinkLength, releaseBodyLimit} from '../constants.ts'

export {distAllowance, releaseBodyLimit}

/** A version's heading in CHANGELOG.md, which always starts a section: no fence runs across one. */
const versionHeading = /^## v\d/u

/**
 * Each line of `markdown`, and whether it is in fenced code (its fences included), where `#` isn't a heading. A fence
 * closes only before the next version heading, and one that doesn't is taken as text, so a stray fence can't pair with
 * a later one and hide the headings between.
 */
function fencedLines(markdown: string): {line: string; fenced: boolean}[] {
  const lines = markdown.split('\n')
  const marker = (line: string) => /^\s{0,3}(\x60{3,}|~{3,})/u.exec(line)?.[1]
  const fenced = lines.map(() => false)
  for (let index = 0; index < lines.length; index += 1) {
    const open = marker(lines[index] ?? '')
    if (open === undefined) continue
    let close = -1
    for (let at = index + 1; at < lines.length && !versionHeading.test(lines[at] ?? ''); at += 1) {
      const line = lines[at] ?? ''
      const found = marker(line)
      if (found !== undefined && found.startsWith(open.charAt(0)) && found.length >= open.length && line.trim() === found) {
        close = at
        break
      }
    }
    if (close < 0) continue
    fenced.fill(true, index, close + 1)
    index = close
  }
  return lines.map((line, index) => ({line, fenced: fenced[index] ?? false}))
}

/** The index of the first line after `start` that is a heading of `level` or above outside fenced code, else the end. */
function nextHeading(lines: readonly {line: string; fenced: boolean}[], start: number, level: number): number {
  const heading = new RegExp(`^#{1,${level}} `, 'u')
  const index = lines.findIndex((entry, at) => at > start && !entry.fenced && heading.test(entry.line))
  return index < 0 ? lines.length : index
}

/** The text of `## v<version>`'s section in `changelog`, without its heading, and its heading's line (1-based). */
export function versionNotes(changelog: string, version: string): {notes: string; line: number} | undefined {
  const lines = fencedLines(changelog)
  const start = lines.findIndex(entry => !entry.fenced && entry.line.trim() === `## v${version}`)
  if (start < 0) return undefined
  const notes = lines.slice(start + 1, nextHeading(lines, start, 2)).map(entry => entry.line)
  return {notes: notes.join('\n').trim(), line: start + 1}
}

/** The length of the `### Fixes` section in `notes`, or 0 without one. */
function fixesLength(notes: string): number {
  const lines = fencedLines(notes)
  const start = lines.findIndex(entry => !entry.fenced && entry.line === '### Fixes')
  if (start < 0) return 0
  const section = lines.slice(start, nextHeading(lines, start, fixesHeadingLevel)).map(entry => entry.line)
  return section.join('\n').length
}

/**
 * How to shorten notes `over` characters too long, with a Fixes section `fixes` long: moving that section to a link is
 * enough when it is longer than the notes are over (or, before the fragments are assembled, trimming them); otherwise
 * other sections need trimming too.
 */
function shorteningAdvice(fixes: number, over: number, fragments: boolean): string {
  const shown = fixes.toLocaleString('en-US')
  if (fixes - fixesLinkLength >= over) {
    return fragments
      ? `its Fixes section is ${shown} characters, so trimming the fixes fragments in changelog.d/ (or, after the bump, moving the section to a link to CHANGELOG.md) is enough`
      : `moving its Fixes section (${shown} characters) to a link to CHANGELOG.md is enough`
  }
  return fixes ? `its Fixes section is only ${shown} characters, so trim other sections too` : 'trim its sections'
}

/**
 * A problem when `notes` would make `release`'s GitHub release body longer than GitHub allows, at `line` of CHANGELOG.md,
 * or in changelog.d/ when the fragments there are still to be assembled into them.
 */
export function notesLengthProblems(notes: string, release: string, at: {line?: number | undefined; fragments?: boolean} = {}): Problem[] {
  const budget = releaseBodyLimit - distAllowance
  const over = notes.length - budget
  if (over <= 0) return []
  const format = (number: number) => number.toLocaleString('en-US')
  const fixes = fixesLength(notes)
  const advice = shorteningAdvice(fixes, over, at.fragments === true)
  return [
    {
      file: at.fragments ? fragmentDirectory : changelogFile,
      line: at.fragments ? undefined : at.line,
      message:
        `v${release}'s release notes are ${format(notes.length)} characters: with dist's install and download sections, its GitHub release body would pass the ${format(releaseBodyLimit)} characters GitHub allows. ` +
        `Shorten them by at least ${format(over)} characters before tagging: ${advice}. Tagged as they are, the release still publishes, with its Fixes section (or all its notes) replaced by a link to CHANGELOG.md.`,
    },
  ]
}

/**
 * The notes `release` would have once the release bump assembles the fragments (`fragments`, credited, when given), and
 * whether they fit.
 */
export function releaseNotesReport(
  root: string,
  release: string,
  fragments: readonly Fragment[] = readFragments(root).fragments,
): {length: number; problems: Problem[]} {
  const changelog = readText(root, changelogFile) ?? ''
  const assembled = assembleChangelog(changelog, fragments, release)
  // dist's order: a prerelease's own section, if CHANGELOG.md has one, else its base version's (where the bump writes).
  const version = versionNotes(assembled, release) ? release : notesVersion(release)
  const section = versionNotes(assembled, version)
  if (!section) return {length: 0, problems: []}
  // The heading's line in CHANGELOG.md as it is, when the section is already there.
  const line = versionNotes(changelog, version)?.line
  return {length: section.notes.length, problems: notesLengthProblems(section.notes, release, {line, fragments: fragments.length > 0})}
}
