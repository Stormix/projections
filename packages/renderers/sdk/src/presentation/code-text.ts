// What text looks like code and what reads as words: the one rule the `code-font` check holds renderers to and a
// renderer picks a label's font by (the graph renderer's labels). Code is what a person would type or search for as
// written; a name people say is words, even with a dot or a number in it. Pure functions of a string, so they can be
// tested without a page.
import {domainNameSuffixes, proseCertainWords, proseMinimumWords} from '../constants.js'

/** The kinds of code `codeIn` recognizes, each named in the check's message. */
export type CodeShape = 'path' | 'handler' | 'flag' | 'identifier' | 'expression' | 'version'

/** A piece of code found in text: the token and what kind of code it looks like. */
export interface CodeMatch {
  /** The token that looks like code, without the punctuation a sentence puts around it. */
  text: string
  /** What kind of code it looks like, as the check's message names it. */
  shape: CodeShape
}

/** Punctuation a sentence puts before a token, and after it (a closing bracket only when the token didn't open it). */
const leading = /^[("'“‘[]+/u
const closing = new Set('"\'”’,;!?…')

/** Whether a token ends in a bracket it didn't open, as `getPayload())` does. */
const unopened = (word: string, open: string, close: string) => word.endsWith(close) && word.split(open).length < word.split(close).length

/**
 * A token without the punctuation a sentence puts around it: `(see getPayload()).` is `getPayload()`. A full stop or
 * colon at its end ends a sentence or a label, though a run of dots (`..`) stays.
 */
function bare(token: string): string {
  let word = token.replace(leading, '')
  for (;;) {
    const last = word.at(-1)
    if (last === undefined) return word
    const stop = (last === '.' || last === ':') && word.length > 1 && !word.slice(0, -1).endsWith('.')
    if (!closing.has(last) && !stop && !unopened(word, '(', ')') && !unopened(word, '[', ']')) return word
    word = word.slice(0, -1)
  }
}

/** Each shape, tried in order on a whole token. */
const shapes: [CodeShape, (token: string) => boolean][] = [
  // `--force`, `--max-old-space-size=4096`.
  ['flag', token => /^--[a-z][\w-]*(?:=\S+)?$/iu.test(token)],
  // `1.2.3`, `v4`, `^18.2.0`, `>=1.4.0-rc.1`. Among words, only a range is (see `codeIn`).
  ['version', token => /^[v^~<>=]*\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(token) || /^v\d+(?:\.\d+)*$/u.test(token)],
  // `EmbedController@getPayload`, `actions/checkout@v5`, `lodash@4.17.21`.
  ['handler', token => /^@?[\w$\\./-]*\w@[\w$.^~-]*\w$/u.test(token)],
  ['path', isPath],
  ['identifier', isIdentifier],
  // `throttle:60,1,embeds`, `node:22`, `env=production`.
  ['expression', token => !token.includes('//') && /^[A-Za-z_][\w.-]*[:=][\w.*/-]+(?:,[\w.*/-]+)*$/u.test(token)],
]

/**
 * A route or file path: `/api/embeds/{embed}`, `./src`, `.github`, `src/app/main.ts`, `a/b/c`, `@scope/name`. Words
 * joined by one slash (`and/or`, `TCP/IP`, `1/2`) are not paths.
 */
function isPath(token: string): boolean {
  if (!/[a-z]/iu.test(token)) return false
  if (/^\.[a-z][\w.-]*$/u.test(token)) return true
  if (!token.includes('/')) return false
  if (/^(?:~|\.{1,2})?\/[\w{:$*]/u.test(token)) return true
  if (/^@[\w-]+\/[\w.-]+$/u.test(token)) return true
  if (/\/(?:\{[\w-]+\}|:[a-z_]\w*)/iu.test(token)) return true
  if ((token.match(/\//gu) ?? []).length >= 2 && /^[\w.{}:$*/-]+$/u.test(token)) return true
  return /^[\w.-]+\/[\w./-]*\w\.[a-z][a-z0-9]{0,4}$/iu.test(token)
}

/** The parts of a domain-style name before its suffix: lowercase letters and digits, a hyphen only inside. */
const domainLabel = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u

/**
 * A domain-style name: a site or product named for its domain (`fonio.ai`, `cal.com`, `docs.example.org`), lowercase
 * parts ending in a suffix code rarely ends a dotted name with (`domainNameSuffixes`). A name people say, not code.
 */
function isDomainName(token: string): boolean {
  const parts = token.split('.')
  const suffix = parts.pop()
  return suffix !== undefined && parts.length > 0 && domainNameSuffixes.includes(suffix) && parts.every(part => domainLabel.test(part))
}

/**
 * An identifier no prose spells: `snake_case` or `SCREAMING_CASE`, a dotted name (`user.currentLicenseId`,
 * `config.yaml`, `process.env`), a call (`getPayload()`), a namespaced name (`Foo::bar`, `App\Http\Kernel`) or a Ruby
 * method (`Order#total`). A dotted name starts with a lowercase word of two letters or more, so `Node.js` and `e.g` are
 * words, and isn't a domain-style name (`fonio.ai`, `isDomainName`).
 */
function isIdentifier(token: string): boolean {
  if (/^_*[A-Za-z][A-Za-z0-9]*(?:_+[A-Za-z0-9]+)+_*$/u.test(token)) return true
  if (/^[a-z_$][\w$]+(?:\.[A-Za-z_$][\w$]*)+(?:\(\))?$/u.test(token)) return !isDomainName(token)
  if (/^[A-Za-z_$][\w$]*\(\)$/u.test(token)) return true
  if (/^[A-Za-z_]\w*(?:::[A-Za-z_]\w*)+$/u.test(token)) return true
  if (/^[A-Za-z_]\w*(?:\\[A-Za-z_]\w*)+$/u.test(token)) return true
  return /^[A-Z]\w*#[a-z_]\w*[?!]?$/u.test(token)
}

/** The words of a text, each without the punctuation a sentence puts around it. */
function tokens(text: string): string[] {
  return text.split(/\s+/u).map(bare).filter(Boolean)
}

/** A word of letters, as a sentence spells it: capitalized at most at its start, an apostrophe's suffix allowed. */
const plainWord = /^[A-Za-z][a-z]*(?:['’][a-z]+)?$/u

/** A version as a sentence names it (`v5.0`, `1.2.3`), not a range a manifest holds (`^18.2.0`, `>=1.4.0`). */
const namedVersion = (token: string) => /^v?\d/u.test(token)

/**
 * The first piece of `text` that looks like code, or nothing when it reads as words. A version mentioned among words
 * ("introduced in v5.0", "Version 1.2.3") is part of them; alone, or as a range (`^18.2.0`), it is code.
 */
export function codeIn(text: string): CodeMatch | undefined {
  const words = tokens(text)
  const amongWords = words.some(word => plainWord.test(word))
  for (const token of words) {
    const shape = shapes.find(([, matches]) => matches(token))?.[0]
    if (shape === undefined) continue
    if (shape === 'version' && amongWords && namedVersion(token)) continue
    return {text: token, shape}
  }
  return undefined
}

/** Words most sentences have and commands rarely do. */
const functionWords = new Set(
  'a an and are as at be by each for from has have if in into is it its no not of on or than that the then this to was when where which while with without'.split(
    ' ',
  ),
)

/** An item of a list of names: one word, or a name and its type after a colon (`email: String!`). */
const namedItem = /^\S+(?::\s+\S+)?$/u

/**
 * Whether `text` is a list of names, not a sentence: every item between its commas one word (`region, group, status`)
 * or a name and its type (`audience: String, email: String!`), as attribute lists and signatures are.
 */
function listsNames(text: string): boolean {
  const items = text
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
  return items.length > 1 && items.every(item => namedItem.test(item))
}

/**
 * Whether `text` reads as prose: a sentence of at least four plain words (letters only, capitalized at most at the
 * start, so no camelCase, acronyms, numbers or symbols) with a word such as "the" or "of" among them, starting with a
 * capital or ending in a full stop; or at least six plain words. No code is among them, and no bracket, brace or `=`,
 * so a command (`bundle exec rails server`), a type (`timestamp with time zone`), a query (`SELECT id FROM users`) or
 * an expression (`name in (api, web)`) is not prose; nor is a list of names between commas (`region, group, status`).
 */
export function readsAsProse(text: string): boolean {
  if (/[()[\]{}<>=]/u.test(text)) return false
  if (listsNames(text)) return false
  const words = tokens(text)
  if (words.length < proseMinimumWords) return false
  if (!words.every(word => plainWord.test(word))) return false
  if (words.length >= proseCertainWords) return true
  const sentence = /^[A-Z]/u.test(text.trim()) || /[.!?…]$/u.test(text.trim())
  return sentence && words.some(word => functionWords.has(word.toLowerCase()))
}
