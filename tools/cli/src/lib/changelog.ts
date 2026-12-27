// Changelog fragments (changelog.d/README.md): each pull request adds one file in changelog.d/ instead of editing
// CHANGELOG.md, so pull requests never conflict over it. This reads and checks them; changelog-notes.ts assembles them
// into a release's section of CHANGELOG.md when the release bump (`tools version <version>`) runs.
import {existsSync, readdirSync} from 'node:fs'
import {join} from 'node:path'
import type {Change} from './git.ts'
import {creditProblem, entryCreditProblem, unresolvedCreditProblems} from './changelog-entry.ts'
import {maskedText} from './masked-text.ts'
import type {Problem} from './problems.ts'
import {readText} from './repo.ts'
import {decimalRadix} from '../constants.ts'

export const fragmentDirectory = 'changelog.d'
export const changelogFile = 'CHANGELOG.md'
/** The team, whom the release doesn't thank, and the coding agents that co-author commits (changelog-credit.ts). */
export const creditFile = `${fragmentDirectory}/credit.json`

/**
 * The sections a release's notes can have, in the order CHANGELOG.md lists them. A fragment names one by its key.
 * `versioned` headings carry the version (`Behaviour changes in 0.3.1`), so a release's intro can link to them without
 * an older release's heading of the same name taking the anchor.
 */
export const sections = [
  {key: 'intro', title: undefined, versioned: false, description: 'Paragraphs under the version heading, before any section'},
  {key: 'security', title: 'Security', versioned: true, description: 'Security fixes, and what to do about them'},
  {
    key: 'behaviour-changes',
    title: 'Behaviour changes',
    versioned: true,
    description: 'Anything that might make a passing check, command or workflow fail or act differently, and what to adjust',
  },
  {
    key: 'renderer-authors',
    title: 'For renderer authors',
    versioned: true,
    description: 'What a custom renderer on @githubnext/projections-sdk must or can change',
  },
  {key: 'highlights', title: 'Highlights', versioned: false, description: "The release's few biggest features"},
  {key: 'built-ins', title: 'New built-ins', versioned: false, description: 'New built-in extractors, renderers, comparators and themes'},
  {key: 'viewer', title: 'Viewer and hosts', versioned: false, description: 'The viewer, the Inspector, VS Code and the Copilot canvas'},
  {key: 'renderers', title: 'Renderers', versioned: false, description: "The built-in renderers' drawing"},
  {key: 'kit', title: 'Renderer kit and SDK', versioned: false, description: 'Additions to the renderer kit and SDK'},
  {key: 'authoring', title: 'Authoring', versioned: false, description: 'Commands, agent guidance and docs for writing projections'},
  {key: 'platform', title: 'Platform', versioned: false, description: 'Operating systems, installs and toolchains'},
  {key: 'fixes', title: 'Fixes', versioned: false, description: 'Bug fixes'},
] as const

export type SectionKey = (typeof sections)[number]['key']

const sectionKeys = new Set<string>(sections.map(section => section.key))
const isSectionKey = (key: string): key is SectionKey => sectionKeys.has(key)

/** A fragment's file name: its pull request's number, or a lowercase slug before the pull request exists. */
const namePattern = /^[a-z\d]+(?:-[a-z\d]+)*\.md$/u
/** A list item, top level or nested (two spaces per level). */
const itemPattern = /^(?: {2})*- \S/u

export interface Fragment {
  /** Repository-relative path. */
  file: string
  section: SectionKey
  /** Whom its entries thank, from its `credit:` front matter, instead of the pull request's authors; `none` for no one. */
  credit?: string | undefined
  /** The lines the release's section gets: list items, or an intro's paragraphs. */
  lines: string[]
}

/** The heading a section gets in `version`'s notes (`### Behaviour changes in 0.3.1`); none for the intro. */
export function sectionHeading(key: SectionKey, version: string | undefined): string | undefined {
  const section = sections.find(candidate => candidate.key === key)
  if (!section?.title) return undefined
  return section.versioned && version ? `${section.title} in ${version}` : section.title
}

/** Orders fragments: pull request numbers ascending, then slugs alphabetically. */
function byName(left: string, right: string): number {
  const number = (name: string) => (/^\d+\.md$/u.test(name) ? Number.parseInt(name, decimalRadix) : Number.POSITIVE_INFINITY)
  return number(left) - number(right) || alphabetical(left, right)
}

/** Names in code-unit order. */
function alphabetical(left: string, right: string): number {
  if (left < right) return -1
  return left > right ? 1 : 0
}

/** The files in changelog.d/ that aren't fragments: the format, and whom credit leaves out with its schema. */
const notFragments = new Set(['README.md', 'credit.json', 'credit.schema.json'])

/** The fragment files in changelog.d/, in assembly order. */
export function fragmentFiles(root: string): string[] {
  const directory = join(root, fragmentDirectory)
  if (!existsSync(directory)) return []
  return readdirSync(directory, {withFileTypes: true})
    .filter(entry => entry.isFile() && !notFragments.has(entry.name) && !entry.name.startsWith('.'))
    .map(entry => entry.name)
    .toSorted(byName)
    .map(name => `${fragmentDirectory}/${name}`)
}

/** Parses one fragment's text: front matter naming its section, then its lines. */
export function parseFragment(file: string, text: string): {fragment?: Fragment; problems: Problem[]} {
  const problems: Problem[] = []
  const problem = (message: string, line?: number) => problems.push({file, line, message})
  const name = file.slice(file.lastIndexOf('/') + 1)
  if (!namePattern.test(name)) {
    problem('A fragment is named for its pull request (123.md) or, before it has one, a lowercase slug (short-name.md)')
  }
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1
  if (end < 0) {
    problem('A fragment starts with front matter naming its section: ---, section: <key>, ---', 1)
    return {problems}
  }
  let section: SectionKey | undefined
  let credit: string | undefined
  for (const [index, line] of lines.slice(1, end).entries()) {
    const colon = line.indexOf(':')
    const key = colon < 0 ? '' : line.slice(0, colon).trim()
    const value = colon < 0 ? '' : line.slice(colon + 1).trim()
    if (!/^[a-z]+$/u.test(key)) {
      if (line.trim()) problem(`Front matter takes only "section: <key>" and "credit: <whom to thank>", not "${line}"`, index + 2)
      continue
    }
    if (key === 'credit') {
      const wrong = creditProblem(value)
      if (wrong) problem(wrong, index + 2)
      else credit = value
    } else if (key !== 'section') {
      problem(`Front matter takes only "section" and "credit", not "${key}"`, index + 2)
    } else if (isSectionKey(value)) {
      section = value
    } else {
      problem(`"${value}" is not a section; use one of ${sections.map(candidate => candidate.key).join(', ')}`, index + 2)
    }
  }
  if (!section) {
    if (!problems.some(found => found.line !== undefined)) problem('Its front matter names no section: add "section: <key>"', 1)
    return {problems}
  }
  const body: string[] = []
  for (const [index, line] of lines.entries()) {
    if (index <= end || !line.trim()) continue
    const at = index + 1
    if (line.startsWith('#')) problem('A fragment has no headings: the release assembles them from each section', at)
    else if (section !== 'intro' && !itemPattern.test(line)) {
      problem('Every line is a list item ("- …", nested "  - …"), and each item stays on one line', at)
    } else if (section === 'intro' && itemPattern.test(line)) problem('The intro is paragraphs, not a list', at)
    const masked = maskedText(line)
    if (masked) problem(masked, at)
    const uncredited = entryCreditProblem(file, line, {intro: section === 'intro', credited: credit !== undefined})
    if (uncredited) problem(uncredited, at)
    body.push(line.trimEnd())
  }
  if (!body.length) problem('The fragment has no entries', end + 1)
  return problems.length ? {problems} : {fragment: {file, section, ...(credit === undefined ? {} : {credit}), lines: body}, problems}
}

/** Every fragment in changelog.d/, with the problems that keep any of them from assembling. */
export function readFragments(root: string): {fragments: Fragment[]; problems: Problem[]} {
  const fragments: Fragment[] = []
  const problems: Problem[] = []
  for (const file of fragmentFiles(root)) {
    const parsed = parseFragment(file, readText(root, file) ?? '')
    problems.push(...parsed.problems)
    if (parsed.fragment) fragments.push(parsed.fragment)
  }
  return {fragments, problems}
}

/** Whether this committed diff satisfies the file portion of .github/workflows/changelog.yml.
 * GitHub labels are only available to the hosted check.
 */
export function hasPullRequestFragment(changes: readonly Change[]): boolean {
  const fragments = changes.filter(({path}) => {
    if (!path.startsWith(`${fragmentDirectory}/`)) return false
    const name = path.slice(fragmentDirectory.length + 1)
    return name.endsWith('.md') && name !== 'README.md' && !name.includes('/')
  })
  if (fragments.some(({status}) => ['added', 'modified', 'type changed'].includes(status))) return true
  return fragments.some(({status}) => status === 'deleted') && changes.some(({path}) => path === changelogFile)
}

/**
 * The `changelog` gate: every fragment parses, CHANGELOG.md has no hand-written Unreleased section and no credit an
 * offline fold left unresolved, and neither holds text GitHub Actions would mask (masked-text.ts).
 */
export function changelogProblems(root: string): Problem[] {
  const problems = readFragments(root).problems
  const changelog = readText(root, changelogFile) ?? ''
  const unreleased = changelog.split('\n').findIndex(line => /^## unreleased\b/iu.test(line))
  if (unreleased >= 0) {
    problems.push({
      file: changelogFile,
      line: unreleased + 1,
      message: `Unreleased changes go in ${fragmentDirectory}/ as fragments (${fragmentDirectory}/README.md), not in ${changelogFile}`,
    })
  }
  for (const [index, line] of changelog.split('\n').entries()) {
    const masked = maskedText(line)
    if (masked) problems.push({file: changelogFile, line: index + 1, message: masked})
  }
  problems.push(...unresolvedCreditProblems(changelogFile, changelog))
  return problems
}
