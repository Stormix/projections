// What a person sees at a glance in each unit: boxed values, boxes that touch, tables whose cells repeat their headings,
// lines with more than one emphasis, card status outside the kit's status primitives, and text in the wrong font (code
// in the UI font, words in monospace) (probe call `craft`). The craft checks read it.
import type {CraftReport} from '../types.js'
import {familyHues} from './accents/hues.js'
import {describe} from './paint.js'
import {boxesIn, edgeTouching, touching, valueParts} from './craft/boxes.js'
import {mixedLines} from './craft/lines.js'
import {repeatedHeadings} from './craft/tables.js'
import {looseStatuses} from './craft/bands.js'
import {codeFonts} from './craft/fonts.js'
import {shown} from './craft/shared.js'
import {craftExamples, selectableBoxWeight} from '../constants.js'
import {offSystem} from './off-system.js'

const unitSelector = '[data-projections-unit], [data-entity-id]'

/** The text a unit shows, outside nested units, `sr-only` text, SVG and subtrees off the design system. */
function textLength(unit: Element): number {
  let length = 0
  const exempt = offSystem(unit)
  const walker = document.createTreeWalker(unit, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    if (!parent || parent.closest('svg') || exempt(parent) || !shown(parent)) continue
    length += node.textContent?.trim().length ?? 0
  }
  return length
}

/**
 * Each top-level unit's craft measurements, outermost units only, the document's tables that repeat their headings, its
 * card status that no kit band, status cell or chip holds, and its text in the wrong font. Everything but the tables
 * (`repeated-headers`, a behavior check) passes subtrees marked off the design system by (`offSystem`).
 */
export function craft(root: Element = document.body): CraftReport {
  const exempt = offSystem(root)
  const units = [...root.querySelectorAll(unitSelector)].filter(
    unit => !unit.parentElement?.closest(unitSelector) && !exempt(unit) && shown(unit),
  )
  const hues = familyHues()
  return {
    units: units.map(unit => {
      const boxes = boxesIn(unit, hues)
      // Chips are the boxes that aren't change marks or the kit's parts of a value (`valueParts`).
      const chips = boxes.filter(box => !box.changed && !box.element.matches(valueParts))
      return {
        unit: describe(unit),
        text: textLength(unit),
        boxes: chips.reduce((sum, box) => sum + (box.selectable ? selectableBoxWeight : 1), 0),
        examples: chips.slice(0, craftExamples).map(box => describe(box.element)),
        touching: touching(boxes),
        edges: edgeTouching(unit, boxes),
        mixed: mixedLines(unit, hues),
      }
    }),
    tables: repeatedHeadings(root),
    bands: looseStatuses(root),
    fonts: codeFonts(root),
  }
}
