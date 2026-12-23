// Lines that break inside a word, and kind labels cut at their start or before their note (probe calls `textBreaks`
// and `kindLines`).
import type {KindLineCut, WordBreak} from '../types.js'
import {describe, visible, visuallyHidden} from './paint.js'
import {loneSeparators} from './separators.js'
import {breakContext, listedFindings} from '../constants.js'

// The SDK's `identifierAttribute`, `wrapAttribute`, `kindAttribute` and `kindNoteAttribute`, spelled out: the probe
// imports nothing from the SDK.
const identifierAttribute = 'data-projections-identifier'
const wrapAttribute = 'data-projections-wrap'
const kindAttribute = 'data-projections-kind'
const kindNoteAttribute = 'data-projections-kind-note'

const word = /[\p{L}\p{N}]/u
const separator = /[_./\-,:]/u
const upper = /\p{Lu}/u
const digit = /\p{N}/u
const lowerLetter = /\p{Ll}/u
const space = /\s/u
const opening = /[([<]/u
const closing = /[)\]]/u
/**
 * The end of text a line never breaks inside, read on the two characters either side of a break and the one before:
 * a run of separators (`:|:`) or the dot inside a number or version (`3.|11`).
 */
const unbroken = /(?:[_./\-,:]{2}|\p{N}\.\p{N})$/u

/**
 * Whether a line break between `previous` and `current` (`next` after it) falls inside a word: between two letters or
 * digits, except before a capital that starts a word inside a camelCase name (`order|Service`, `HTTP|Server`,
 * `Base64|Encoder`, not `I|Clock` or `4C8|P`: after a digit, only a capital a lowercase letter follows starts a word);
 * before a separator rather than after it (`Foo|.Bar`); between two separators (`:|:`); after the `.` inside a
 * number or version (`3.|11`); or inside a bracket, right
 * after an opening `(`, `[` or `<` or right before a closing `)` or `]` (`categorize(|transactions)`). A break after a
 * space or one of `, . _ / - :`, before a bracket that opens an argument list, index or generic
 * (`categorize|(transactions)`), before or after other punctuation, or after an ellipsis is fine.
 */
export function breaksWord(previous: string, current: string, next = '', beforePrevious = ''): boolean {
  if (opening.test(previous) && !space.test(current)) return true
  if (closing.test(current) && !space.test(previous)) return true
  if (unbroken.test(`${beforePrevious}${previous}${current}`)) return true
  if (!word.test(previous)) return false
  if (separator.test(current)) return true
  if (!word.test(current)) return false
  const wordFollows = lowerLetter.test(next)
  const acronym = upper.test(previous) && upper.test(beforePrevious) && wordFollows
  const camel = upper.test(current) && (lowerLetter.test(previous) || (digit.test(previous) && wordFollows) || acronym)
  return !camel
}

/** An element's visible text, in order: its text nodes, less a `<title>` or `<desc>` (a tooltip) and hidden text. */
export function textNodes(root: Element): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!(node instanceof Text) || !parent || parent.closest('title, desc, style, script')) continue
    if (parent instanceof HTMLElement && visuallyHidden(parent, getComputedStyle(parent))) continue
    nodes.push(node)
  }
  return nodes
}

const textOf = (element: Element) =>
  textNodes(element)
    .map(node => node.data)
    .join('')

/** The break between two lines, quoted: the end of the one and the start of the next. */
const quote = (before: string, after: string) => `${before.slice(-breakContext)}|${after.slice(0, breakContext)}`

/**
 * Lines of one value an SVG drawing wraps itself (marked `data-projections-wrap`, the same key on each line in its
 * entity, or in its presentation-only card, `data-graph-synthetic`), each pair of lines read in document order.
 */
function svgBreaks(root: Element): WordBreak[] {
  const groups = new Map<string, {holder: Element; lines: Element[]}>()
  const holders = new Map<Element, number>()
  for (const line of root.querySelectorAll(`[${wrapAttribute}]`)) {
    if (!visible(line)) continue
    const holder = line.closest('[data-entity-id], [data-graph-synthetic]') ?? root
    if (!holders.has(holder)) holders.set(holder, holders.size)
    const key = `${holders.get(holder)}\u0000${line.getAttribute(wrapAttribute)}`
    const group = groups.get(key) ?? {holder, lines: []}
    group.lines.push(line)
    groups.set(key, group)
  }
  const found: WordBreak[] = []
  for (const {holder, lines} of groups.values()) {
    const texts = lines.map(textOf)
    texts.slice(1).forEach((text, index) => {
      const before = texts[index] ?? ''
      const after = text.trimStart()
      const end = before.at(-1) ?? ''
      if (!end || !after || space.test(end)) return
      if (breaksWord(end, after.charAt(0), after.charAt(1), before.slice(0, -1).at(-1))) {
        found.push({element: describe(holder), text: quote(before, after)})
      }
    })
  }
  return found
}

/** A character's box as drawn, or undefined for one that draws nothing. */
function characterBox(range: Range, node: Text, offset: number): DOMRect | undefined {
  range.setStart(node, offset)
  range.setEnd(node, offset + 1)
  const box = range.getBoundingClientRect()
  return box.width || box.height ? box : undefined
}

/**
 * The items of a list, between which a line may break with no space: a kit `ValueList`'s items, its chips (a list of
 * chips wraps between its pills, `flex-wrap`, so the last letter of one pill and the first of the next are never one
 * word), and a change's sides (`ValueChange`'s pills, old and new, paperless-ngx trial F-ada7b9547114; a `Replacement`'s
 * old and new values in text, its arrow a glyph between them). Text holding them is read item by item, never as one
 * value.
 */
const replacementSide = '.pk-replacement > :not(.pk-replacement-now), .pk-replacement-now > :not(.pk-change-arrow)'
const listItem = `.pk-value-item, .pk-chip, .pk-change-pill, ${replacementSide}`
/**
 * List items read as one value each: a `ValueList` item (one holding a `Replacement` is read side by side instead), one
 * side of a change holding no list items (a pill, or a side of a `Replacement` in text), and a chip's label
 * that is data text (`BreakableText`). A chip's label that is structured (a stacked `ValueChange`) isn't, nor a side
 * of a change holding a list (`alpha`, `beta` stacked): what it holds is read instead, item by item.
 */
const valueItem = `.pk-value-item:not(:has(.pk-replacement)), .pk-change-pill:not(:has(.pk-value-item, .pk-chip)), .pk-chip-label:has(> .pk-breakable), :is(${replacementSide}):not(.pk-change-pill, :has(.pk-value-item, .pk-chip))`
/** HTML text whose lines break only between words: identifiers, and list items read as one value (`valueItem`). */
const wrapped = `[${identifierAttribute}], ${valueItem}`

/**
 * Whether an element is read as one value: a list item (`valueItem`) not inside another, or an identifier holding no
 * list items inside no other value read as one. An identifier holding items (a field's value marked as code around its
 * list, whose items each start a line of their own when stacked, or wrap between its chips) isn't, but what it holds
 * is: its items one by one, and an identifier beside them.
 */
function readAlone(element: Element): boolean {
  if (element.matches(valueItem)) return !element.parentElement?.closest(valueItem)
  if (element.querySelector(listItem)) return false
  // Inside a value read as one (an item, or an identifier holding no items), it is read with it.
  for (let around = element.parentElement?.closest(wrapped); around; around = around.parentElement?.closest(wrapped)) {
    if (around.matches(valueItem) || !around.querySelector(listItem)) return false
  }
  return true
}

/**
 * Identifiers in HTML (`data-projections-identifier`) and the kit's `ValueList` items, separator included (the
 * outermost of nested ones, each item of a list on its own), that the browser wraps onto more lines, each line break
 * between two characters found from where the characters are drawn. A separator alone on its line is reported too
 * (`loneSeparators`).
 */
function htmlBreaks(root: Element): WordBreak[] {
  const found: WordBreak[] = []
  const range = document.createRange()
  for (const element of root.querySelectorAll(wrapped)) {
    if (element.closest('svg') || !readAlone(element) || !visible(element)) continue
    range.selectNodeContents(element)
    const tops = new Set([...range.getClientRects()].filter(box => box.width > 0).map(box => Math.round(box.top)))
    if (tops.size < 2) continue
    const boxes: (DOMRect | undefined)[] = []
    let text = ''
    for (const node of textNodes(element)) {
      for (let offset = 0; offset < node.data.length; offset++) {
        const character = node.data.charAt(offset)
        text += character
        boxes.push(space.test(character) ? undefined : characterBox(range, node, offset))
      }
    }
    let previous = -1
    let last: DOMRect | undefined
    boxes.forEach((box, index) => {
      if (!box) return
      // A new line: this character's top is below the middle of the last one drawn.
      const broken = last !== undefined && box.top > last.top + last.height / 2
      const spaced = /\s/u.test(text.slice(previous + 1, index))
      if (broken && !spaced && breaksWord(text.charAt(previous), text.charAt(index), text.charAt(index + 1), text.charAt(previous - 1))) {
        found.push({element: describe(element), text: quote(text.slice(0, previous + 1), text.slice(index))})
      }
      previous = index
      last = box
    })
  }
  return found
}

/**
 * Line breaks inside a word: in an SVG value a renderer wraps itself (marked `data-projections-wrap`), and in HTML
 * text marked as an identifier or a kit `ValueList` item, as the browser wraps it. At most 20.
 */
export function wordBreaks(root: Element = document.body): WordBreak[] {
  return [...svgBreaks(root), ...htmlBreaks(root), ...loneSeparators(root, textNodes)].slice(0, listedFindings)
}

/**
 * Kind labels (`data-projections-kind`) cut at their start (`…dency`), or cut at their end while their note
 * (`data-projections-kind-note`, in the same parent) still shows.
 */
export function kindLineCuts(root: Element = document.body): KindLineCut[] {
  const found: KindLineCut[] = []
  for (const kind of root.querySelectorAll(`[${kindAttribute}]`)) {
    if (!visible(kind)) continue
    const text = textOf(kind).trim()
    const holder = kind.closest('[data-entity-id]') ?? kind
    if (text.startsWith('…')) {
      found.push({element: describe(holder), kind: text, cut: 'start'})
      continue
    }
    if (!text.endsWith('…')) continue
    const note = [...(kind.parentElement?.querySelectorAll(`[${kindNoteAttribute}]`) ?? [])].find(
      element => visible(element) && /[\p{L}\p{N}]/u.test(textOf(element)),
    )
    if (note) {
      found.push({
        element: describe(holder),
        kind: text,
        cut: 'before-note',
        note: textOf(note)
          .replace(/^\s*·\s*/u, '')
          .trim(),
      })
    }
  }
  return found.slice(0, listedFindings)
}
