// What a changelog fragment's entries and `credit:` front matter may say about credit (changelog.d/README.md#credit),
// which changelog.ts checks and changelog-credit.ts follows: the release thanks each entry's authors itself, so an entry
// names its pull request and thanks no one by hand.
import {maskedText} from './masked-text.ts'
import type {Problem} from './problems.ts'
import {decimalRadix} from '../constants.ts'

/** The `credit:` value that leaves a fragment's entries without credit. */
export const noCredit = 'none'

/** What an offline fold writes in place of an entry's credit; the `changelog` gate fails CHANGELOG.md while it's there. */
export const unresolvedCredit = (number: number) => `(credit unresolved: #${number})`

/** Each line of `text` (CHANGELOG.md, at `file`) that holds an `unresolvedCredit` mark, as a problem. */
export function unresolvedCreditProblems(file: string, text: string): Problem[] {
  return text.split('\n').flatMap((line, index) =>
    /\(credit unresolved: #\d+\)/u.test(line)
      ? [
          {
            file,
            line: index + 1,
            message:
              'An offline fold (tools version --offline) left this credit unresolved: restore the fragments and fold again without --offline',
          },
        ]
      : [],
  )
}

/** A credit written by hand in an entry ("Thanks to @someone."), which the release adds and `credit:` overrides. */
const handWrittenCredit = /\bthanks\s+to\s+[@[]/iu

/** The pull request a fragment named for one is about: `271.md` and `271-fixes.md` are #271's. */
export function fragmentPullRequest(file: string): number | undefined {
  const match = /(?:^|\/)(\d+)(?:-[a-z\d]+)*\.md$/u.exec(file)
  return match?.[1] === undefined ? undefined : Number.parseInt(match[1], decimalRadix)
}

const backtick = '\x60'

/** The length of the run of backticks at `index` in `line`. */
function backtickRun(line: string, index: number): number {
  let end = index
  while (line[end] === backtick) end += 1
  return end - index
}

/**
 * `line` without its inline code spans (`#123`, ``a`#1``), whose text cites nothing. As in CommonMark, a span opens
 * with a run of backticks and closes at the next run of exactly as many; a run that never closes, or an escaped
 * backtick (\\`), is text.
 */
export function withoutCodeSpans(line: string): string {
  let text = ''
  let index = 0
  while (index < line.length) {
    // A backslash escapes the character after it, a backtick or another backslash, which then opens no span.
    const escaped = line[index] === '\\' ? 2 : 0
    const open = escaped ? 0 : backtickRun(line, index)
    if (open === 0) {
      text += line.slice(index, index + Math.max(escaped, 1))
      index += Math.max(escaped, 1)
      continue
    }
    let close = index + open
    while (close < line.length && backtickRun(line, close) !== open) close += Math.max(backtickRun(line, close), 1)
    if (close < line.length) index = close + open
    else {
      text += line.slice(index, index + open)
      index += open
    }
  }
  return text
}

/**
 * The pull request an entry names: its fragment's, if the fragment is named for one, else the first it cites (#271)
 * outside inline code.
 */
export function entryPullRequest(file: string, line: string): number | undefined {
  const cited = /(?<![\w/&])#(\d+)\b/u.exec(withoutCodeSpans(line))?.[1]
  return fragmentPullRequest(file) ?? (cited === undefined ? undefined : Number.parseInt(cited, decimalRadix))
}

/** What's wrong with a `credit:` value: it names whom to thank, and the release writes the sentence around it. */
export function creditProblem(value: string): string | undefined {
  if (!value) return `"credit:" names whom to thank, such as "@someone for the report", or "${noCredit}"`
  if (/^thanks\b/iu.test(value)) return `"credit:" names whom to thank without "Thanks to", which the release writes`
  if (/[.!?]$/u.test(value)) return `"credit:" ends without a period: the release ends the sentence`
  return maskedText(value)
}

/**
 * What's wrong with a fragment's line for credit: it thanks someone by hand, or, in a fragment without `credit:` of its
 * own, it's an entry that names no pull request whose authors the release could thank.
 */
export function entryCreditProblem(file: string, line: string, fragment: {intro: boolean; credited: boolean}): string | undefined {
  if (handWrittenCredit.test(line)) {
    return 'Entries carry no credit: the release thanks the pull request\'s outside authors itself. To thank anyone else, or no one, use "credit:" in front matter (changelog.d/README.md#credit)'
  } else if (fragment.intro || fragment.credited || !line.startsWith('- ') || entryPullRequest(file, line) !== undefined) {
    return undefined
  } else {
    return 'An entry cites its pull request, as (#123), so the release can credit its authors'
  }
}
