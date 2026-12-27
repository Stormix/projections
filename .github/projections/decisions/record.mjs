// One decision record (.decisions/NNNN-short-slug.md) read into the facts the extraction holds: its front matter as
// written, the sections its body has, its Decision section, its rejected alternatives and the records it links to. Reading
// never judges: a missing field or section is simply absent, and rules.yaml says what a record must have.
import path from 'node:path'
import {
  DECISION_SECTION,
  ID_DIGITS,
  LIST_FIELDS,
  NOT_RECORDS,
  RECORDS_DIRECTORY,
  REJECTED_ALTERNATIVES,
  SECTION_LEVEL,
} from './constants.mjs'

// A record's file: its ID, then a short slug of lowercase words (`0027-no-merge-queue.md`). A link names one loosely.
const fileName = new RegExp(`^(\\d{${ID_DIGITS}})-[a-z0-9]+(?:-[a-z0-9]+)*\\.md$`, 'u')
const linkedFile = new RegExp(`^(\\d{${ID_DIGITS}})-.*\\.md$`, 'u')
/** A code fence: its marker, three or more backticks or tildes, and what follows it, which holds neither. */
const fence = /^\s*(\x60{3,}|~{3,})([^\x60~]*)$/u
const heading = /^(#{1,6})[ \t]+(\S.*)$/u
const closingHashes = /[ \t]#+$/u
/**
 * A code span: a run of backticks, then text, closed by a run of the same length (`` a `b` c `` holds single backticks),
 * neither run touching another backtick.
 */
const codeSpan = /(?<!\x60)(\x60+)(?!\x60)[\s\S]+?(?<!\x60)\1(?!\x60)/gu

/** What holds a code span's place while `plain` simplifies the text around it: private-use characters around its index. */
const SPAN_OPEN = '\uE000'
const SPAN_CLOSE = '\uE001'
const spanPlaceholder = new RegExp(`${SPAN_OPEN}(\\d+)${SPAN_CLOSE}`, 'gu')

/** A text split at its code spans: `{code, text}` parts in order, `code` true for a span, kept as written. */
function codeSpanParts(text) {
  const parts = []
  let from = 0
  for (const match of text.matchAll(codeSpan)) {
    parts.push({code: false, text: text.slice(from, match.index)}, {code: true, text: match[0]})
    from = match.index + match[0].length
  }
  parts.push({code: false, text: text.slice(from)})
  return parts
}

/** The front matter's YAML and the body after it, or no front matter when there's no leading `---` block. */
export function splitFrontMatter(text) {
  const normalized = text.replace(/^\uFEFF/u, '').replaceAll('\r\n', '\n')
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/u.exec(normalized)
  if (!match) return {yaml: undefined, body: normalized}
  return {yaml: match[1] ?? '', body: normalized.slice(match[0].length)}
}

/** The front matter as a mapping, or undefined when it is absent, isn't YAML or isn't a mapping. */
function frontMatter(yaml, parseYaml) {
  if (yaml === undefined) return undefined
  try {
    const value = parseYaml(yaml)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * A Markdown text as plain text on one line: links and emphasis reduced to their words. Code spans keep their
 * backticks, so a card can set them as code, and anything else, HTML included, stays as written, so a change inside
 * it still changes the text.
 */
export function plain(markdown) {
  // Code spans stay as written, their spaces included (`"a  b"` isn't `"a b"`), a line break in one a space. They are
  // held out as placeholders while the rest is simplified, so a link whose words are code (`[`Result`](…)`) still
  // loses its brackets and target, and only the text's own whitespace collapses.
  const spans = []
  const masked = codeSpanParts(markdown)
    .map(part => {
      if (!part.code) return part.text
      spans.push(part.text.replaceAll('\n', ' '))
      return `${SPAN_OPEN}${spans.length - 1}${SPAN_CLOSE}`
    })
    .join('')
  return simplified(masked)
    .replaceAll(/\s+/gu, ' ')
    .replaceAll(spanPlaceholder, (_, index) => spans[Number(index)] ?? '')
    .trim()
}

/** Markdown outside code spans with its links and emphasis reduced to their words. */
function simplified(text) {
  return text
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/gu, '$1')
    .replaceAll(/\[([^\]]+)\]\[[^\]]*\]/gu, '$1')
    .replaceAll(/(\*\*|__)(.*?)\1/gu, '$2')
}

/**
 * For each line, whether it is in a fenced code block: its fences and the lines between them. A fence closes only on
 * the marker that opened it (backticks or tildes), at least as long and with nothing after it, so a four-backtick block
 * can hold triple-backtick examples.
 */
function fencedLines(lines) {
  let open
  return lines.map(line => {
    const match = fence.exec(line)
    if (open === undefined) {
      if (match) open = match[1]
      return match !== null
    }
    const marker = match?.[1] ?? ''
    if (marker[0] === open[0] && marker.length >= open.length && !match?.[2]?.trim()) open = undefined
    return true
  })
}

/** A list item's first line: a bullet or a number, then a space. */
const listItem = /^\s*(?:[-*+]|\d+[.)])[ \t]/u
/** A line indented as code: four spaces or a tab. */
const indented = /^(?: {4}|\t)/u

/**
 * For each line, whether it is code: in a fenced block (`fencedLines`), or in an indented block. An indented line is
 * code where a block can start, after a blank line or another code line, unless it continues a list: the last line of
 * text before it is a list item or indented under one.
 */
function codeLines(lines) {
  const fenced = fencedLines(lines)
  const code = []
  let lastText = ''
  for (const [index, line] of lines.entries()) {
    const blank = line.trim() === ''
    const opens = index === 0 || lines[index - 1]?.trim() === '' || code[index - 1] === true
    const continuesList = listItem.test(lastText) || indented.test(lastText)
    const isCode = fenced[index] === true || (!blank && indented.test(line) && opens && !continuesList)
    code.push(isCode)
    if (!blank && !isCode) lastText = line
  }
  return code
}

/** The body's headings outside code fences, each with its level and 1-based line. */
export function headings(body) {
  const found = []
  const lines = body.split('\n')
  const fenced = fencedLines(lines)
  for (const [index, line] of lines.entries()) {
    const match = fenced[index] ? undefined : heading.exec(line)
    if (match) found.push({level: match[1].length, text: match[2].trim().replace(closingHashes, '').trim(), line: index + 1})
  }
  return found
}

/**
 * A section's text, from its heading to the next heading of the same or a higher level, or undefined. Given `level`,
 * only a heading of that level starts it, so a `### Decision` inside `## Why` isn't the record's Decision.
 */
export function section(body, name, level) {
  const all = headings(body)
  const start = all.find(
    candidate => candidate.text.toLowerCase() === name.toLowerCase() && (level === undefined || candidate.level === level),
  )
  if (!start) return undefined
  const end = all.find(candidate => candidate.line > start.line && candidate.level <= start.level)
  const lines = body.split('\n')
  return lines
    .slice(start.line, end ? end.line - 1 : lines.length)
    .join('\n')
    .trim()
}

/** The second-level headings, in order: the record's sections. */
function sections(body) {
  return headings(body)
    .filter(found => found.level === 2)
    .map(found => found.text)
}

/** The Decision section as plain text: what the record decided, which an accepted record never rewrites. */
function decisionOf(body) {
  return plain(
    (section(body, DECISION_SECTION, SECTION_LEVEL) ?? '')
      .split('\n')
      .map(line => line.replace(/^[-*+] /u, ''))
      .join(' '),
  )
}

/** Top-level list items, each joined onto one line as plain text. */
function listItems(markdown) {
  const items = []
  for (const line of markdown.split('\n')) {
    if (/^[-*+] /u.test(line)) items.push(line.slice(2).trim())
    else if (/^\s+\S/u.test(line) && items.length) items.push(`${items.pop()} ${line.trim()}`)
  }
  return items.map(plain)
}

/** An entry `<alternative>: <reason>` split at its first colon; an entry without one has no reason. */
export function alternative(entry) {
  // The first colon followed by a space ends the name, so a name may hold colons of its own (`node:fs`, `std::fs`).
  const match = /^(.*?\S): (\S.*)$/u.exec(entry)
  return match ? {alternative: match[1], reason: match[2]} : {alternative: entry}
}

/** The rejected alternatives the optional section lists, or none when the record has no such section. */
function alternatives(body) {
  const text = section(body, REJECTED_ALTERNATIVES, SECTION_LEVEL)
  return text === undefined ? [] : listItems(text).map(alternative)
}

/** An ID as its file name writes it: digits, zero-padded, since YAML reads `id: 0007` as the number 7. Else as written. */
export function normalizeId(value) {
  const text = String(value).trim()
  return /^\d+$/u.test(text) ? text.padStart(ID_DIGITS, '0') : text
}

/** A front matter value as a list of strings: a scalar is a list of one, and anything that isn't a scalar is dropped. */
function strings(value) {
  if (value === undefined || value === null) return []
  const list = Array.isArray(value) ? value : [value]
  return list.filter(item => ['string', 'number', 'boolean'].includes(typeof item)).map(String)
}

/** A front matter value as text, or undefined when it is absent or not a scalar. */
function scalar(value) {
  if (!['string', 'number', 'boolean'].includes(typeof value)) return undefined
  const written = String(value).trim()
  return written || undefined
}

/**
 * The record a link target names, as `{id, file}`, when it is a Markdown file in the records' directory; repository-
 * relative `target`. A file whose name starts with no ID (`001-old.md`) has no `id`, so the rules report it.
 */
function recordTarget(target) {
  const file = path.posix.normalize(target.split('#')[0] ?? '')
  const name = path.posix.basename(file)
  if (path.posix.dirname(file) !== RECORDS_DIRECTORY || !name.endsWith('.md') || NOT_RECORDS.includes(name)) return undefined
  const named = linkedFile.exec(name)
  if (named) return {id: named[1], file}
  return {file}
}

/** `{[key]: value}`, or nothing when there's no value. */
const optional = (key, value) => (value === undefined ? {} : {[key]: value})

/** Whether a link target is a path in this repository: not a URL, an anchor or an absolute path. */
const relativeTarget = target => !/^[a-z][a-z0-9+.-]*:|^#|^\//iu.test(target)

/** A body without its code: fenced and indented blocks and code spans, whose text only shows links rather than making them. */
function withoutCode(body) {
  const lines = body.split('\n')
  const code = codeLines(lines)
  return lines
    .map((line, index) => (code[index] ? '' : line))
    .join('\n')
    .replaceAll(codeSpan, '')
}

/** An inline link's or image's target, without its optional `<…>` or title: `[text](target "title")`. */
const inlineLink = /(?<!\\)\[(?:[^\]\\]|\\.)*\]\(<?([^)\s>]+)>?(?:\s[^)]*)?\)/gu

/** A link reference definition's name and target. */
const namedDefinition = /^ {0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?/gmu

/**
 * A reference link's text and label: full (`[text][label]`), collapsed (`[text][]`) or shortcut (`[label]`, followed by
 * none of `(`, `[` or `:`, which would make it an inline link, a full reference or a definition).
 */
const referenceLink = /(?<!\\)\[([^\]]+)\](?:\[([^\]]*)\]|(?![([:]))/gu

/** A body's link reference definitions, outside code, by their names in lowercase: `[name]: target "title"`. */
function definitionsOf(body) {
  return new Map([...withoutCode(body).matchAll(namedDefinition)].map(match => [(match[1] ?? '').toLowerCase(), match[2] ?? '']))
}

/**
 * The targets of the links a text makes outside code, in order: inline links and images, then reference links as
 * `definitions` give them. A definition no link uses makes no link, and a bracket escaped with `\` is no link.
 */
function linkTargets(text, definitions) {
  const plainText = withoutCode(text)
  const inline = [...plainText.matchAll(inlineLink)].map(match => match[1] ?? '')
  const referenced = [...plainText.matchAll(referenceLink)].flatMap(match => {
    const target = definitions.get((match[2] || match[1] || '').toLowerCase())
    return target === undefined ? [] : [target]
  })
  return [...inline, ...referenced]
}

/** The targets of the links a body makes. */
const bodyLinks = body => linkTargets(body, definitionsOf(body))

/**
 * Where the Decision section's links point, in order, its reference links as the body defines them. The Decision's
 * text keeps only their words (`plain`), so a link that changes where it points changes these.
 */
const decisionLinks = body => linkTargets(section(body, DECISION_SECTION, SECTION_LEVEL) ?? '', definitionsOf(body))

/** The records a record links to: its `links` (repository-relative) and the links its body makes (file-relative). */
function references(file, links, body) {
  const fromLinks = links.filter(relativeTarget).map(recordTarget)
  const fromBody = bodyLinks(body)
    .filter(relativeTarget)
    .map(target => recordTarget(path.posix.join(path.posix.dirname(file), target)))
  const found = new Map()
  for (const reference of [...fromLinks, ...fromBody]) {
    if (reference && reference.file !== file) found.set(reference.file, reference)
  }
  return [...found.values()].toSorted((a, b) => a.file.localeCompare(b.file))
}

/**
 * One record's facts. `file` is repository-relative; `parseYaml` parses its front matter. Every list is present,
 * empty when the record has none; a scalar field is absent when the record doesn't write it.
 */
export function readRecord(file, content, parseYaml) {
  const name = path.posix.basename(file)
  const {yaml, body} = splitFrontMatter(content)
  const fields = frontMatter(yaml, parseYaml)
  const front = fields ?? {}
  const lists = Object.fromEntries(Object.entries(LIST_FIELDS).map(([key, field]) => [field, strings(front[key])]))
  const declaredId = scalar(front.id)
  const [, fileId] = fileName.exec(name) ?? []
  return {
    file,
    name,
    ...(fileId ? {fileId} : {}),
    frontMatter: fields !== undefined,
    ...(declaredId ? {id: normalizeId(declaredId)} : {}),
    ...optional('title', scalar(front.title)),
    ...optional('status', scalar(front.status)),
    ...optional('kind', scalar(front.kind)),
    ...optional('date', scalar(front.date)),
    ...lists,
    supersedes: lists.supersedes.map(normalizeId),
    supersededBy: lists.supersededBy.map(normalizeId),
    sections: sections(body),
    decision: decisionOf(body),
    decisionLinks: decisionLinks(body),
    alternatives: alternatives(body),
    references: references(file, lists.links, body),
  }
}
