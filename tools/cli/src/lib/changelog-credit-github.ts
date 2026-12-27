// Looking changelog credit up on GitHub (changelog-credit.ts): each pull request's author, and its merge commit's
// `Co-authored-by` trailers with the accounts GitHub links their emails to, through `gh api graphql`, as `gh` is signed
// in. Only the release bump and `tools changelog --remote` call it.
import {spawnSync} from 'node:child_process'
import {CreditError, type CreditLookup, type PullRequestPeople} from './changelog-credit.ts'
import {arrayOf, either, isBoolean, isNumber, isRecord, isString, optional, shape} from './guards.ts'
import {creditBatchSize, creditCoAuthors, creditLookupTimeoutMs, gitOutputBytes} from '../constants.ts'

const trailerKey = 'co-authored-by:'

/** One `Co-authored-by: Name <email>` trailer line's name and email, if it is one. */
function coAuthorTrailer(line: string): {name: string; email: string} | undefined {
  const text = line.trim()
  if (!text.toLowerCase().startsWith(trailerKey) || !text.endsWith('>')) return undefined
  const open = text.lastIndexOf('<')
  const email = text.slice(open + 1, -1).trim()
  if (open < trailerKey.length || !email || /\s/u.test(email)) return undefined
  return {name: text.slice(trailerKey.length, open).trim(), email}
}

/** A merge commit's `Co-authored-by` trailers; a squash merge's message repeats each commit's, so each is kept once. */
export function coAuthorTrailers(message: string): {name: string; email: string}[] {
  const found = new Map<string, {name: string; email: string}>()
  for (const line of message.split('\n')) {
    const trailer = coAuthorTrailer(line)
    if (trailer && !found.has(trailer.email.toLowerCase())) found.set(trailer.email.toLowerCase(), trailer)
  }
  return [...found.values()]
}

/** The account a GitHub noreply email names: `123+login@users.noreply.github.com`. */
export function noreplyLogin(email: string): string | undefined {
  return /^(?:\d+\+)?([^@\s]+)@users\.noreply\.github\.com$/iu.exec(email)?.[1]
}

const isNull = (value: unknown): value is null => value === null

const isPullRequestNode = shape({
  number: isNumber,
  merged: isBoolean,
  author: either(isNull, shape({__typename: isString, login: isString})),
  mergeCommit: either(
    isNull,
    shape({
      message: isString,
      authors: shape({nodes: arrayOf(shape({email: either(isString, isNull), user: either(isNull, shape({login: isString}))}))}),
    }),
  ),
})

/**
 * A pull request as the lookup's query returns it, as the people who wrote it, or what keeps it from being read: it
 * isn't a pull request, or GitHub returned no merge commit for one that merged, whose co-authors would go unthanked.
 */
function pullRequestPeople(node: unknown, number: number, repository: string): PullRequestPeople | string {
  if (!isPullRequestNode(node)) {
    return `#${number} isn't a pull request in ${repository}: an entry names the pull request it came from, as (#123)`
  }
  if (node.merged && !node.mergeCommit) return `#${number} is merged, but GitHub returned no merge commit to read its co-authors from`
  const linked = new Map<string, string>()
  for (const author of node.mergeCommit?.authors.nodes ?? []) {
    if (author.email && author.user) linked.set(author.email.toLowerCase(), author.user.login)
  }
  const coAuthors = coAuthorTrailers(node.mergeCommit?.message ?? '').map(({name, email}) => ({
    name,
    email,
    // The account GitHub links the email to first: a noreply email keeps the login it was made with after a rename.
    login: linked.get(email.toLowerCase()) ?? noreplyLogin(email),
  }))
  return {
    number,
    merged: node.merged,
    author: node.author ? {login: node.author.login, bot: node.author.__typename === 'Bot'} : undefined,
    coAuthors,
  }
}

const isGraphQlResult = shape({
  data: optional(either(isNull, shape({repository: optional(isRecord)}))),
  errors: optional(arrayOf(shape({message: isString, path: optional(arrayOf(either(isString, isNumber)))}))),
})

/** The GraphQL query for a batch of pull requests' authors and merge commits. */
function lookupQuery(numbers: readonly number[]): string {
  const fields = numbers.map(number => `pr${number}: pullRequest(number: ${number}) { ...people }`).join(' ')
  return (
    `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } } ` +
    `fragment people on PullRequest { number merged author { __typename login } ` +
    `mergeCommit { message authors(first: ${creditCoAuthors}) { nodes { email user { login } } } } }`
  )
}

/**
 * Looks pull requests up in `repository` (`owner/name`) with `gh api graphql`, as `gh` is signed in, saying before each
 * request what it fetches. Throws a `CreditError` naming each number that isn't a pull request there, and when `gh`
 * can't run or answer.
 */
export function ghCreditLookup(root: string, repository: string, say: (line: string) => void): CreditLookup {
  return numbers => {
    const [owner = '', name = ''] = repository.split('/')
    const found = new Map<number, PullRequestPeople>()
    const problems: string[] = []
    for (let start = 0; start < numbers.length; start += creditBatchSize) {
      const batch = numbers.slice(start, start + creditBatchSize)
      say(`Looking up ${batch.length} pull request(s) in ${repository} on GitHub for changelog credit (gh api graphql)`)
      const run = spawnSync('gh', ['api', 'graphql', '-f', `owner=${owner}`, '-f', `name=${name}`, '-f', `query=${lookupQuery(batch)}`], {
        cwd: root,
        encoding: 'utf8',
        timeout: creditLookupTimeoutMs,
        maxBuffer: gitOutputBytes,
      })
      if (run.error) {
        throw new CreditError([
          `gh couldn't run to look up changelog credit (${run.error.message}): install it and sign in with gh auth login`,
        ])
      }
      let result: unknown
      try {
        result = JSON.parse(run.stdout)
      } catch {
        throw new CreditError([
          `gh api graphql failed to look up changelog credit: ${run.stderr.trim() || `exit ${run.status ?? 'unknown'}`}`,
        ])
      }
      const repositoryNode = isGraphQlResult(result) ? result.data?.repository : undefined
      if (!isGraphQlResult(result) || !repositoryNode) {
        const reasons = isGraphQlResult(result) ? (result.errors ?? []).map(error => error.message) : []
        throw new CreditError([
          `GitHub didn't return ${repository} to look up changelog credit: ${reasons.join('; ') || run.stderr.trim()}`,
        ])
      }
      for (const number of batch) {
        const people = pullRequestPeople(repositoryNode[`pr${number}`], number, repository)
        if (typeof people === 'string') problems.push(people)
        else found.set(number, people)
      }
    }
    if (problems.length) throw new CreditError(problems)
    return found
  }
}
