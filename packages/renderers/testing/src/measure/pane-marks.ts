// What each item of a held pane marks (probe call `paneMarks`): the status words it shows, and the change hues of its
// edge and of the band that holds those words.
import type {AccentFamily, ChangeFamily, PaneMark} from '../types.js'
import {describe, visible, visuallyHidden} from './paint.js'
import {colorsIn, familyHues, isPainted, paintsOf} from './accents/hues.js'
import {edgeHues} from './accents/edges.js'
import {svgFill} from './accents/surfaces.js'
import {inlineRun} from './text-runs.js'
import {edgeSlack, paintedAlpha, tallestChip} from '../constants.js'

/**
 * A status shown on screen: text that is only a status word, in a run of text that is only that word too (see
 * `inlineRun`), so a name that contains one isn't status, even where it is set a word to a text node (`BreakableText`).
 */
const shownStatus = /^\s*(Added|Removed|Modified|Renamed|Moved)\s*$/u
/** A status said to assistive technology: hidden text that starts with one ("Added: ", "Renamed and modified"). */
const saidStatus = /^\s*(Added|Removed|Modified|Renamed|Moved)\b/u
const changeFamilies: ReadonlySet<AccentFamily> = new Set(['added', 'removed', 'modified', 'moved'])

const isChange = (family: AccentFamily): family is ChangeFamily => changeFamilies.has(family)

/** Whether `element` is part of `unit` itself, not of another item drawn inside it. */
const ownPart = (unit: Element, element: Element) => element.closest('[data-entity-id]') === unit

const sameBox = (a: DOMRect, b: DOMRect) =>
  Math.abs(a.left - b.left) <= edgeSlack &&
  Math.abs(a.top - b.top) <= edgeSlack &&
  Math.abs(a.right - b.right) <= edgeSlack &&
  Math.abs(a.bottom - b.bottom) <= edgeSlack

/** Whether a style paints a surface (a background, or an SVG shape's fill) in any color, neutral included. */
const surface = (element: Element, style: CSSStyleDeclaration) =>
  element instanceof SVGElement
    ? svgFill(element, style)
    : isPainted(style.backgroundColor) || colorsIn(style.backgroundImage).some(isPainted)

const contains = (outer: DOMRect, inner: DOMRect) =>
  inner.left >= outer.left - 1 && inner.top >= outer.top - 1 && inner.right <= outer.right + 1 && inner.bottom <= outer.bottom + 1

/**
 * Every visible item (an element with `data-entity-id`; an item inside another, such as a chip, is measured on its own)
 * that states a status or paints a change hue: the status words it shows on screen and says to assistive technology,
 * the change hues its edge is painted in (a border, inset shadow or SVG stroke on an element as large as the item, or
 * its `::before` or `::after`), and the change hues of the surfaces across it behind its shown words (a band's fill or
 * background, the item's own tint; not a badge's), and whether a band of its own (a surface across it behind its shown
 * words, other than its own) holds those words. What isn't painted (hidden, transparent, faded out) paints no hue.
 */
export function paneMarks(): PaneMark[] {
  const hues = familyHues()
  const marks: PaneMark[] = []
  for (const unit of document.querySelectorAll('[data-entity-id]')) {
    if (!visible(unit)) continue
    const shown: string[] = []
    const said: string[] = []
    const wordBoxes: DOMRect[] = []
    const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement
      if (!parent || !ownPart(unit, parent) || getComputedStyle(parent).display === 'none') continue
      const text = node.textContent ?? ''
      if (visuallyHidden(parent, getComputedStyle(parent))) {
        const word = saidStatus.exec(text)?.[1]
        if (word) said.push(word)
        continue
      }
      const word = visible(parent) ? shownStatus.exec(text)?.[1] : undefined
      // A word in a status mark (`data-change-status`) is status; elsewhere, only a word that is its whole run.
      if (!word || !(parent.closest('[data-change-status]') || shownStatus.test(inlineRun(node, unit)))) continue
      shown.push(word)
      const range = document.createRange()
      range.selectNodeContents(node)
      wordBoxes.push(range.getBoundingClientRect())
    }
    const box = unit.getBoundingClientRect()
    const edge = new Set<ChangeFamily>()
    const band = new Set<ChangeFamily>()
    let banded = false
    for (const element of [unit, ...unit.querySelectorAll('*')]) {
      if (!ownPart(unit, element) || !visible(element)) continue
      const own = element.getBoundingClientRect()
      const framing = sameBox(own, box)
      // A band spans the item, as its tint does; a badge or pill holding the words is not the item's band.
      const behindWords = own.width >= box.width - 2 * edgeSlack && wordBoxes.some(word => contains(own, word))
      if (!framing && !behindWords) continue
      // Text says a change in its hue; only what encloses the words is their band.
      const text = element instanceof SVGTextContentElement
      const sources: [CSSStyleDeclaration, boolean][] = [[getComputedStyle(element), false]]
      if (element instanceof HTMLElement) {
        for (const pseudo of ['::before', '::after']) {
          const style = getComputedStyle(element, pseudo)
          const painted = style.visibility !== 'hidden' && Number(style.opacity) > paintedAlpha
          if (style.content !== 'none' && style.content !== 'normal' && painted) sources.push([style, true])
        }
      }
      for (const [style, pseudo] of sources) {
        if (behindWords && !framing && !text && surface(element, style)) banded = true
        if (framing) for (const family of edgeHues(element, style, hues)) if (isChange(family)) edge.add(family)
        if (!behindWords || text) continue
        for (const paint of paintsOf(element, style, hues, pseudo)) {
          if (isChange(paint.family) && ['background-color', 'background-image', 'fill'].includes(paint.property)) band.add(paint.family)
        }
      }
    }
    if (!shown.length && !said.length && !edge.size && !band.size) continue
    marks.push({
      id: unit.getAttribute('data-entity-id') ?? '',
      element: describe(unit),
      card: box.height > tallestChip,
      words: [...new Set([...shown, ...said])],
      shown: [...new Set(shown)],
      edge: [...edge],
      band: [...band],
      banded,
    })
  }
  return marks
}
