// `tools changelog`: checks the changelog fragments in changelog.d/ and previews the release notes they assemble into
// (changelog.d/README.md). `tools version <version>` writes those notes to CHANGELOG.md. The preview reads files only,
// so the credit the release looks up on GitHub shows as unresolved, unless --remote asks for it.
import {Cli, z} from 'incur'
import {changelogProblems, fragmentDirectory, readFragments, sections, type Fragment} from '../lib/changelog.ts'
import {CreditError, creditFragments, type CreditLookup} from '../lib/changelog-credit.ts'
import {renderSection} from '../lib/changelog-notes.ts'
import type {Problem} from '../lib/problems.ts'
import {isVersion} from '../lib/release.ts'
import {releaseBodyLimit, releaseNotesReport} from '../lib/release-notes.ts'
import {guard, next, settle} from '../outcome.ts'
import {creditLookup} from './version.ts'
import {UsageError} from './work/change-set.ts'

export interface ChangelogReport {
  status: 'pass' | 'fail'
  fragments: number
  sections: Record<string, number>
  problems: Problem[]
  notes: string
  /** With a version: how many characters its notes in CHANGELOG.md would be once the release bump assembles them. */
  length?: number
  next: string[]
}

/** What to do after checking the changelog: shorten notes too long for the release, else fix the fragments, else nothing. */
function changelogNext(tooLong: Problem[], problems: Problem[], version: string | undefined): string[] {
  const [first] = tooLong
  if (first) {
    return [
      `# Shorten the notes in ${first.file ?? 'CHANGELOG.md'} as the problem says, then check again: npm run tools -- changelog ${version}`,
    ]
  }
  return problems.length ? ['Fix each fragment as its problem says; changelog.d/README.md has the format'] : []
}

export interface ChangelogOptions {
  version?: string | undefined
  /** Look the credit up on GitHub, as the release does, instead of showing it unresolved. */
  remote?: boolean | undefined
  /** How --remote looks pull requests up: `gh`, unless a test says otherwise. */
  lookup?: CreditLookup | undefined
}

/** The fragments with their credit: looked up with --remote, else marked unresolved; problems for any it can't resolve. */
function previewCredit(
  root: string,
  fragments: readonly Fragment[],
  options: ChangelogOptions,
): {fragments: Fragment[]; problems: Problem[]} {
  if (!options.remote) return {fragments: creditFragments(root, fragments, {offline: true}), problems: []}
  try {
    return {fragments: creditFragments(root, fragments, {lookup: options.lookup ?? creditLookup(root)}), problems: []}
  } catch (error) {
    if (!(error instanceof CreditError)) throw error
    return {
      fragments: creditFragments(root, fragments, {offline: true}),
      problems: error.problems.map(message => ({file: fragmentDirectory, line: undefined, message})),
    }
  }
}

export function changelogReport(root: string, options: ChangelogOptions): ChangelogReport {
  if (options.version !== undefined && !isVersion(options.version)) {
    throw new UsageError(`${options.version} is not a release version`, 'MAJOR.MINOR.PATCH, such as 0.3.2')
  }
  const problems = changelogProblems(root)
  const credited = previewCredit(root, readFragments(root).fragments, options)
  const {fragments} = credited
  problems.push(...credited.problems)
  // Only once the fragments assemble: their problems come first.
  const release = options.version === undefined || problems.length ? undefined : releaseNotesReport(root, options.version, fragments)
  if (release) problems.push(...release.problems)
  const counts: Record<string, number> = {}
  for (const {key} of sections) {
    const entries = fragments.filter(fragment => fragment.section === key).flatMap(fragment => fragment.lines)
    const count = key === 'intro' ? entries.length : entries.filter(line => line.startsWith('- ')).length
    if (count) counts[key] = count
  }
  return {
    status: problems.length ? 'fail' : 'pass',
    fragments: fragments.length,
    sections: counts,
    problems,
    notes: fragments.length ? renderSection(fragments, options.version) : '',
    ...(release ? {length: release.length} : {}),
    next: changelogNext(release?.problems ?? [], problems, options.version),
  }
}

/** `tools changelog`, as cli.ts registers it. */
export function changelogCommand(root: string) {
  return Cli.command({
    description:
      'The changelog fragments in changelog.d/ (one per pull request, instead of editing CHANGELOG.md): check them and preview the release notes they assemble into',
    hint:
      `Add changelog.d/<pull request number or slug>.md with front matter "section: <key>" and one-line list items; changelog.d/README.md has the format. Sections: ${sections.map(section => section.key).join(', ')}. \`tools version <version>\` assembles and deletes them. ` +
      `With a version, also fails when its notes would make its GitHub release body longer than the ${releaseBodyLimit.toLocaleString('en-US')} characters GitHub allows. ` +
      "Reads files only, so each entry's credit, which the release looks up on GitHub, shows as unresolved; --remote looks it up with gh.",
    args: z.object({version: z.string().optional().describe("Preview the notes as this version's, such as 0.3.2 (default: Unreleased)")}),
    options: z.object({
      remote: z
        .boolean()
        .optional()
        .describe("Look up each entry's credit on GitHub with gh, as the release does: its pull request's outside author and co-authors"),
    }),
    examples: [
      {description: 'Check every fragment and preview the next release notes'},
      {args: {version: '0.3.2'}, description: 'Preview them as 0.3.2, and check its notes fit a GitHub release'},
      {args: {version: '0.3.2'}, options: {remote: true}, description: 'The same, with the credit looked up on GitHub'},
    ],
    output: z.object({
      status: z.enum(['pass', 'fail']),
      fragments: z.number().describe('Fragments in changelog.d/'),
      sections: z.record(z.string(), z.number()).describe('Entries per section'),
      problems: z.array(z.object({file: z.string().optional(), line: z.number().optional(), message: z.string()})),
      notes: z.string().describe('The CHANGELOG.md section they assemble into'),
      length: z.number().optional().describe("With a version: its notes' length in characters once assembled into CHANGELOG.md"),
      next,
    }),
    run: c => guard(() => settle(changelogReport(root, {version: c.args.version, remote: c.options.remote}))),
  })
}
