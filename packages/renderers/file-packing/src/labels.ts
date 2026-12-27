import type {Entity} from '@githubnext/projections-schemas'
import {isChanged, statusLine, statusParts} from '@githubnext/projections-renderer-kit'
import type {Circle} from './transition.js'
import {
  arcEndReach,
  edgeInset,
  halfwayIn,
  labelEpsilon,
  labelHalfLine,
  shortestFolderName,
  folderArc,
  folderNameRadius,
  glyphEms,
  glyphPadding,
  leastFitted,
  nameBoxPadding,
  nameChordDepth,
  nameLift,
  namePadding,
  nameRadius,
  statusAdvance,
  statusHalfLine,
  statusLinePadding,
  statusPlacement,
} from './constants.js'
import {crossfaded} from '@githubnext/projections-renderer-sdk/crossover'

/** Truncates text to `room` characters with an ellipsis, or nothing when fewer than three fit. */
export function fitText(text: string, room: number): string | undefined {
  if (room >= text.length) return text
  if (room < leastFitted) return undefined
  return `${text.slice(0, room - 1)}…`
}

export const nameOf = (entity: Entity, path: string | undefined) => {
  const base = (path ?? entity.label).split('/').findLast(Boolean)
  return base ?? entity.label
}

/** Width of a status line in CSS px (its glyph, a space and its one string), estimated from the label size (sans, about 0.56 em per character). */
export function statusWidth(row: Circle['row'], font: number): number {
  const line = statusLine(statusParts(row))
  return line ? (line.label.length + 2) * font * statusAdvance : 0
}

/** Chord length of a circle of radius `r` at distance `y` from its centre. */
export const chord = (r: number, y: number) => (Math.abs(y) >= r ? 0 : 2 * Math.sqrt(r * r - y * y))

/** Where a circle's name and change status are drawn, relative to its centre. */
export interface Decoration {
  text?: string
  labelY: number
  /**
   * Where a folder's name goes: along the top of its outline; along the bottom when the top is taken; or, when both
   * are, straight across just inside its top or bottom edge (`inside`, at `labelY`).
   */
  arc?: 'top' | 'bottom' | 'inside'
  status?: 'line' | 'glyph'
  statusY: number
}

interface Box {
  left: number
  right: number
  top: number
  bottom: number
}

/** A filled circle's name as drawn: whole when it fits, truncated, or nothing on small circles. */
function nameText(circle: Circle, name: string, entity: Entity, charWidth: number, font: number): string | undefined {
  const {r} = circle
  if (r >= nameRadius) {
    return fitText(entity.kind === 'directory' ? `${name}/` : name, Math.floor((chord(r, font * nameChordDepth) - namePadding) / charWidth))
  }
  return undefined
}

/**
 * A folder's name as it may be drawn along its outline (a 110° arc): whole when it fits, else abbreviated, never
 * below `shortestFolderName` characters. Folders too small for any are left unnamed.
 */
export function folderText(r: number, name: string, charWidth: number): string | undefined {
  if (r < folderNameRadius) return undefined
  const room = Math.floor((r * folderArc) / charWidth)
  if (name.length <= room) return name
  return room >= shortestFolderName ? fitText(name, room) : undefined
}

/** The box a name takes: across a filled circle's middle, or along the top or bottom of a folder's outline. */
function nameBox(circle: Circle, width: number, labelY: number, font: number, arc: 'top' | 'bottom' = 'top'): Box {
  const {r} = circle
  if (circle.filled) {
    return {
      left: circle.x - width / 2,
      right: circle.x + width / 2,
      top: circle.y + labelY - font * labelHalfLine,
      bottom: circle.y + labelY + font * labelHalfLine,
    }
  }
  // Along the arc: the text spans an angle of width / r, and its ends turn in from the top (or bottom) of the circle.
  const half = Math.min(Math.PI / 2, width / r / 2)
  const reach = r * Math.sin(half) + font * arcEndReach
  const inner = r * Math.cos(half) - font * labelHalfLine,
    outer = r + font * labelHalfLine
  return {
    left: circle.x - reach,
    right: circle.x + reach,
    top: arc === 'top' ? circle.y - outer : circle.y + inner,
    bottom: arc === 'top' ? circle.y - inner : circle.y + outer,
  }
}

/** Where a changed circle's status may go, in order of preference: its status line, else its glyph. */
function statusCandidates(circle: Circle, named: boolean, font: number): {status: 'line' | 'glyph'; y: number; width: number}[] {
  const {r} = circle
  const {filledLine, namedGlyph, unnamedGlyph, folderLine, folderGlyph} = statusPlacement
  const line = statusWidth(circle.row, font) + statusLinePadding,
    glyph = (statusLine(statusParts(circle.row)) ? 1 : 0) * font * glyphEms + glyphPadding
  return circle.filled
    ? [
        ...(r >= filledLine.radius && chord(r, font * filledLine.chordDepth) >= line
          ? [{status: 'line' as const, y: font * filledLine.y, width: line}]
          : []),
        ...(named && r >= namedGlyph.radius ? [{status: 'glyph' as const, y: -font * namedGlyph.lift, width: glyph}] : []),
        ...(!named && r >= unnamedGlyph.radius ? [{status: 'glyph' as const, y: 0, width: glyph}] : []),
      ]
    : [
        ...(r >= folderLine.radius && chord(r, r - font) >= line + 2 ? [{status: 'line' as const, y: r - font, width: line}] : []),
        ...(r >= folderGlyph.radius ? [{status: 'glyph' as const, y: r - font * folderGlyph.inset, width: glyph}] : []),
      ]
}

/**
 * Which circles are labelled, and where change status goes. A file's name
 * goes across its middle when it fits, a folder's along the top of its
 * outline when it fits a 110° arc (abbreviated when it doesn't). Status
 * goes in a band reserved inside the circle (`+ Added` below a file's name, at
 * the bottom of a folder), or as its glyph alone where the band doesn't fit.
 * Names are placed first (shallow folders, then larger files), then status;
 * anything that would overlap text already placed is left out or falls back
 * to the glyph, so nothing prints over anything else. A folder whose top is
 * taken (a crowded parent's name runs along it) is named along the bottom of
 * its outline instead, once every status is placed, or failing that straight
 * across inside it (just inside its top or bottom edge, else as near them as an
 * abbreviated name fits, else across its middle), so a group is named wherever
 * there is room. All of it depends on the circles alone, never on
 * emphasis, so nothing moves when status appears; each circle's accessible
 * name always carries its name and status.
 */
export function placeLabels(
  circles: readonly Circle[],
  paths: ReadonlyMap<string, string>,
  charWidth: number,
  font: number,
): Map<string, Decoration> {
  const result = new Map<string, Decoration>()
  const placed: Box[] = []
  const free = (box: Box) =>
    !placed.some(other => other.left < box.right && box.left < other.right && other.top < box.bottom && box.top < other.bottom)
  const order = circles.toSorted(
    (a, b) => Number(a.filled) - Number(b.filled) || (a.filled ? b.r - a.r : a.depth - b.depth || b.r - a.r) || (a.id < b.id ? -1 : 1),
  )
  const bottomNames: {circle: Circle; text: string; name: string}[] = []
  for (const circle of order) {
    const {row, r} = circle
    const entity = crossfaded(row, circle.local)!
    const name = nameOf(entity, paths.get(circle.id))
    const text = circle.filled ? nameText(circle, name, entity, charWidth, font) : folderText(r, name, charWidth)
    const labelY = circle.filled && text && r >= nameLift.radius ? -font * nameLift.ems : 0
    if (!text) {
      result.set(circle.id, {labelY, statusY: 0})
      continue
    }
    const box = nameBox(circle, text.length * charWidth + nameBoxPadding, labelY, font)
    if (free(box)) {
      placed.push(box)
      result.set(circle.id, {text, labelY, ...(circle.filled ? {} : {arc: 'top' as const}), statusY: 0})
    } else {
      result.set(circle.id, {labelY: 0, statusY: 0})
      if (!circle.filled) bottomNames.push({circle, text, name})
    }
  }
  for (const circle of order) {
    if (!isChanged(circle.row)) continue
    const decoration = result.get(circle.id)!
    const candidates = statusCandidates(circle, decoration.text !== undefined, font)
    for (const candidate of candidates) {
      const box = {
        left: circle.x - candidate.width / 2,
        right: circle.x + candidate.width / 2,
        top: circle.y + candidate.y - font * statusHalfLine,
        bottom: circle.y + candidate.y + font * statusHalfLine,
      }
      if (!free(box)) continue
      placed.push(box)
      result.set(circle.id, {...decoration, status: candidate.status, statusY: candidate.y})
      break
    }
  }
  for (const {circle, text, name} of bottomNames) {
    const width = text.length * charWidth + nameBoxPadding
    const inside = (labelY: number, wide: number) => ({
      left: circle.x - wide / 2,
      right: circle.x + wide / 2,
      top: circle.y + labelY - font * labelHalfLine,
      bottom: circle.y + labelY + font * labelHalfLine,
    })
    // Straight across inside the circle: just inside its top, then bottom, edge, then halfway in; abbreviated to the
    // chord there, never under `shortestFolderName` characters. A small folder (a phone's) whose chord there is too
    // short tries the line nearest its top, then bottom, edge where that many fit, then its middle.
    const reach =
      Math.sqrt(Math.max(0, circle.r ** 2 - ((shortestFolderName * charWidth + nameBoxPadding) / 2) ** 2)) -
      font * labelHalfLine -
      labelEpsilon
    const insides = [circle.r - font * edgeInset, circle.r * halfwayIn, ...(reach > 0 ? [reach] : [])].flatMap(offset => [-offset, offset])
    insides.push(0)
    const candidates = [
      {arc: 'bottom' as const, labelY: 0, text, box: nameBox(circle, width, 0, font, 'bottom')},
      ...insides.flatMap(labelY => {
        const room = Math.floor((chord(circle.r, Math.abs(labelY) + font * labelHalfLine) - nameBoxPadding) / charWidth)
        const fitted = room >= shortestFolderName ? fitText(name, room) : undefined
        return fitted
          ? [{arc: 'inside' as const, labelY, text: fitted, box: inside(labelY, fitted.length * charWidth + nameBoxPadding)}]
          : []
      }),
    ]
    const found = candidates.find(candidate => free(candidate.box))
    if (!found) continue
    placed.push(found.box)
    result.set(circle.id, {...result.get(circle.id)!, text: found.text, arc: found.arc, labelY: found.labelY})
  }
  return result
}
