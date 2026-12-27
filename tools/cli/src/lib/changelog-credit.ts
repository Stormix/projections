// Credit in the release notes (changelog.d/README.md#credit). Contributors write no credit: when the release bump folds
// the fragments (`tools version <version>`), each entry thanks the people outside the team who wrote the pull request
// it names, its author and its merge commit's `Co-authored-by` trailers, looked up on GitHub with `gh`. A fragment's
// `credit:` front matter says what the lookup can't see. Only an explicit request looks anything up: the fold, which is
// a remote release step, unless it's run with --offline, and `tools changelog --remote`.
import {creditFile, type Fragment} from './changelog.ts'
import {entryPullRequest, noCredit, unresolvedCredit} from './changelog-entry.ts'
import {arrayOf, isString, shape} from './guards.ts'
import {readJson} from './repo.ts'

export interface CreditConfig {
  /** GitHub logins of the people who maintain Projections. */
  team: string[]
  /** `Co-authored-by` emails of coding agents. */
  agents: string[]
}

const isCreditConfig = shape({team: arrayOf(isString), agents: arrayOf(isString)})

/** changelog.d/credit.json; an error when it's missing, since without it the release would thank the team. */
export function readCreditConfig(root: string): CreditConfig {
  const config = readJson(root, creditFile, isCreditConfig)
  if (!config) throw new CreditError([`${creditFile} is missing: it lists the team, whom the release doesn't thank`])
  return config
}

export interface CoAuthor {
  name: string
  email: string
  /** The GitHub account the email belongs to, when GitHub links one. */
  login?: string | undefined
}

/** Who wrote a pull request, as GitHub knows it. */
export interface PullRequestPeople {
  number: number
  merged: boolean
  /** Undefined when GitHub no longer has the account (a deleted user). */
  author?: {login: string; bot: boolean} | undefined
  /** Its merge commit's `Co-authored-by` trailers. */
  coAuthors: CoAuthor[]
}

/** Looks up pull requests by number, throwing a `CreditError` that names each it can't find. */
export type CreditLookup = (numbers: readonly number[]) => Map<number, PullRequestPeople>

/** How credit is resolved: looked up, or left marked unresolved (a preview, or `tools version --offline`). */
export type CreditMode = {offline: true} | {lookup: CreditLookup}

/** Credit that can't be resolved: what each entry is missing, one problem a line. */
export class CreditError extends Error {
  problems: string[]
  constructor(problems: string[]) {
    super(problems.join('\n'))
    this.problems = problems
  }
}

/** What to do about a `CreditError`. */
export const creditHint =
  `Say whom to thank with "credit:" in the fragment's front matter (or "credit: ${noCredit}"), list a coding agent's email under "agents" in ${creditFile}, ` +
  'or fold with --offline to preview the notes with the credit unresolved. Nothing was changed'

/** A top-level list item: an entry, which credit is added to. */
const isEntry = (line: string) => line.startsWith('- ')

/** Whether a fragment's entries take credit from a lookup: not the intro, and no `credit:` of its own. */
const looksUp = (fragment: Fragment) => fragment.section !== 'intro' && fragment.credit === undefined

/** Names joined as a sentence does: `@a`, `@a and @b`, `@a, @b and @c`. */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join('')
  return `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`
}

/** The people a pull request's entry thanks: its author and co-authors, less bots, coding agents and the team. */
export function creditedPeople(people: PullRequestPeople, config: CreditConfig): {logins: string[]; problems: string[]} {
  const problems: string[] = []
  const at = `#${people.number}`
  if (!people.merged) problems.push(`${at} isn't merged, so it has no merge commit to read co-authors from`)
  if (!people.author) problems.push(`${at}'s author is no longer on GitHub`)
  const team = new Set(config.team.map(login => login.toLowerCase()))
  const agents = new Set(config.agents.map(email => email.toLowerCase()))
  const logins: string[] = []
  const add = (login: string) => {
    const key = login.toLowerCase()
    if (team.has(key) || login.endsWith('[bot]') || logins.some(known => known.toLowerCase() === key)) return
    logins.push(login)
  }
  if (people.author && !people.author.bot) add(people.author.login)
  for (const coAuthor of people.coAuthors) {
    if (agents.has(coAuthor.email.toLowerCase())) continue
    if (coAuthor.login) add(coAuthor.login)
    else {
      problems.push(
        `${at}'s merge commit has the co-author ${coAuthor.name} <${coAuthor.email}>, but GitHub links that email to no account`,
      )
    }
  }
  return {logins, problems}
}

/** `line` ending with `credit`, when it has one. */
const endedWith = (line: string, credit: string | undefined) => (credit ? `${line} ${credit}` : line)

/** The credit an entry ends with, if any. */
function entryCredit(
  fragment: Fragment,
  line: string,
  resolve: (number: number) => string | undefined,
): {credit?: string | undefined; problem?: string} {
  if (fragment.section === 'intro' || !isEntry(line) || fragment.credit === noCredit) return {}
  if (fragment.credit !== undefined) return {credit: `Thanks to ${fragment.credit}.`}
  const number = entryPullRequest(fragment.file, line)
  if (number === undefined) return {problem: `${fragment.file}: an entry names no pull request: cite it as (#123)`}
  return {credit: resolve(number)}
}

/**
 * The fragments with each entry's credit added: "Thanks to @a and @b." for the people outside the team who wrote the
 * pull request it names, the fragment's own `credit:`, or, offline, a marker that the credit is unresolved. Throws a
 * `CreditError` naming every entry whose credit can't be resolved, so the release never guesses or leaves one out.
 */
export function creditFragments(root: string, fragments: readonly Fragment[], mode: CreditMode): Fragment[] {
  const numbers = new Set<number>()
  for (const fragment of fragments.filter(looksUp)) {
    for (const line of fragment.lines.filter(isEntry)) {
      const number = entryPullRequest(fragment.file, line)
      if (number !== undefined) numbers.add(number)
    }
  }
  const problems: string[] = []
  const thanks = new Map<number, string | undefined>()
  if ('lookup' in mode && numbers.size) {
    const config = readCreditConfig(root)
    const found = mode.lookup([...numbers].toSorted((left, right) => left - right))
    for (const number of numbers) {
      const people = found.get(number)
      if (!people) {
        problems.push(`#${number} wasn't found on GitHub`)
        continue
      }
      const credited = creditedPeople(people, config)
      problems.push(...credited.problems)
      thanks.set(number, credited.logins.length ? `Thanks to ${joinNames(credited.logins.map(login => `@${login}`))}.` : undefined)
    }
  }
  const resolve = (number: number) => {
    if ('offline' in mode) return unresolvedCredit(number)
    else return thanks.get(number)
  }
  const credited = fragments.map(fragment => ({
    ...fragment,
    lines: fragment.lines.map(line => {
      const {credit, problem} = entryCredit(fragment, line, resolve)
      if (problem) problems.push(problem)
      return endedWith(line, credit)
    }),
  }))
  if (problems.length) throw new CreditError([...new Set(problems)])
  return credited
}
