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
  statusLineRadius,
  folderArc,
  folderNameRadius,
  folderStatusClearance,
  glyphPadding,
  leastFitted,
  nameBoxPadding,
  nameChordDepth,
  nameLift,
  namePadding,
  nameRadius,
  statusAdvance,
  loneIconStep,
  statusIcon,
  statusHalfLine,
  statusLinePadding,
  statusPartGap,
  statusPlacement,
} from './constants.js'
import {lineStatus, noChanges, widestText, type ChangePart, type ChangeWordings} from './changes.js'
import {crossfaded} from '@githubnext/projections-renderer-sdk/crossover'
import {flagDots, ringRoom, visibleFill} from './ring.js'
import {flagsOf} from './files.js'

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

/** What a circle's item changed, as its status line may name it (`circleChanges`); none for a status alone. */
export type ChangesOf = (row: Circle['row']) => ChangeWordings

const unchanged: ChangesOf = () => noChanges

/** Which of a modified item's wordings (`ChangeWordings`) its status line draws. */
export type Wording = keyof ChangeWordings

/**
 * The wordings a circle's status line may take, most complete first, each with the changes it names: `full`, then
 * `compact` when it has one. A circle whose item names no change has its status alone, as `full` with none.
 */
function lineWordings(changes: ChangeWordings): [Wording, readonly ChangePart[]][] {
  if (!changes.full.length) return [['full', []]]
  if (!changes.compact.length) return [['full', changes.full]]
  return [
    ['full', changes.full],
    ['compact', changes.compact],
  ]
}

/**
 * Where a named file's glyph goes when its status line doesn't fit: below its name, in the line's place, on a circle
 * large enough for one (its name is lifted to make that room, see `placeLabels`); above its name on a smaller one.
 */
function namedGlyphY(r: number, font: number): number {
  if (r >= statusLineRadius) return font * statusPlacement.filledLine.y
  return -font * statusPlacement.namedGlyph.lift
}

/**
 * The words a status line draws: its status's one string (`Added`, `Renamed and modified`, see `lineStatus`), or for a
 * modified item what changed in it (`61 → 70 lines`), when `changes` names any, in place of `Modified`. Each change is measured at its widest
 * (`widestText`): a difference a held pane draws as its side's value, so a line placed fits there too.
 */
export function statusWords(row: Circle['row'], changes: readonly ChangePart[]): string[] {
  const {head, modified} = lineStatus(statusParts(row), changes)
  return [...(head ? [head.label] : []), ...(modified ? [changes.map(widestText).join(' ')] : [])]
}

/**
 * The pieces a status line draws, as `StatusLine` does: its status's one string after its one icon (`lineStatus`); and
 * for a modified item each change it names, a value's change without an icon (it states the change), a flag gained or lost
 * by name after its icon.
 */
function statusPieces(row: Circle['row'], changes: readonly ChangePart[]): {text: string; icon: boolean}[] {
  const {head, modified} = lineStatus(statusParts(row), changes)
  return [
    ...(head ? [{text: head.label, icon: true}] : []),
    ...(modified
      ? changes.map(change => (change.type === 'flag' ? {text: change.flag, icon: true} : {text: widestText(change), icon: false}))
      : []),
  ]
}

/**
 * Width of a status line in CSS px, its words estimated from the label size (sans, about 0.56 em per character), each
 * piece's icon and its gap where it has one (`statusIcon`), and `statusPartGap` between pieces.
 */
export function statusWidth(row: Circle['row'], font: number, changes: readonly ChangePart[] = []): number {
  const pieces = statusPieces(row, changes)
  const width = ({text, icon}: {text: string; icon: boolean}) =>
    text.length * font * statusAdvance + (icon ? font * (statusIcon.size + statusIcon.gap) : 0)
  return pieces.reduce((sum, piece) => sum + width(piece), 0) + (pieces.length - 1) * statusPartGap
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
  /** Which wording of a modified item's change its status line draws (`ChangeWordings`). */
  wording?: Wording
  statusY: number
  /**
   * Half the width and height of the box its status takes, as placed: for a file's icon alone, the box the icon paints,
   * which always lies on the fill its ring leaves.
   */
  statusHalf?: {width: number; height: number}
  /** A file's icon alone: its size, in layout units, shrunk from the label size to fit its fill (`loneIconSize`). */
  iconSize?: number
}

/** How far a point lies from a box of half-size `half` centred `y` below a circle's centre: 0 inside it. */
const boxReach = (point: {x: number; y: number}, y: number, half: {width: number; height: number}) =>
  Math.hypot(Math.max(0, Math.abs(point.x) - half.width), Math.max(0, Math.abs(point.y - y) - half.height))

/** Whether a box of half-size `half`, centred `y` below a circle's centre, lies inside a circle of radius `r`. */
export const liesWithin = (r: number, y: number, half: {width: number; height: number}) =>
  Math.hypot(half.width, Math.abs(y) + half.height) <= r

/**
 * Whether a circle's status, as placed, lies on the fill its ring and gap leave uncovered (a radius, `visibleFill`)
 * rather than crossing them: a file's icon alone always does, as it is placed and sized to (`loneIconSize`).
 */
export function statusLiesOnFill(
  {statusY, statusHalf, iconSize}: {statusY: number; statusHalf: Decoration['statusHalf'] | undefined; iconSize: number | undefined},
  fill: number,
): boolean {
  if (iconSize !== undefined) return true
  else if (statusHalf === undefined) return false
  else return liesWithin(fill, statusY, statusHalf)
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
  if (room >= shortestFolderName) return fitText(name, room)
  return undefined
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

/** A place a changed circle's status may take: a line in one of its wordings, or its glyph. */
interface StatusCandidate {
  status: 'line' | 'glyph'
  wording?: Wording
  y: number
  width: number
  /** A file's icon alone: its size, and half the box it paints. */
  icon?: {size: number; painted: {width: number; height: number}}
}

/**
 * The size a file's icon alone is drawn at, centered `y` below its circle's center: the largest from `full` down to
 * `least` whose square lies on the fill its ring leaves (`fill`, a radius) and `clear`s whatever else is drawn on it
 * (its flag dots); none below `least`, where the ring alone says the file changed.
 */
export function loneIconSize(
  fill: number,
  y: number,
  {full, least}: {full: number; least: number},
  clear: (half: number) => boolean = () => true,
): number | undefined {
  // The largest square centered `y` down whose far corner reaches `fill`: half² + (|y| + half)² = fill².
  const reach = 2 * fill * fill - y * y
  if (reach <= 0) return undefined
  let size = Math.min(full, Math.max(0, -Math.abs(y) + Math.sqrt(reach)))
  if (size < least) return undefined
  // Shrinks a step at a time to clear the dots, its last step landing on `least` itself rather than past it.
  while (!clear(size / 2)) {
    if (size <= least) return undefined
    size = Math.max(least, size - loneIconStep)
  }
  return size
}

/**
 * Where a changed circle's status may go, in order of preference: its status line, naming what changed in a modified
 * item as fully as fits (`lineWordings`: old → new, else the difference alone), else its glyph. Never a `Modified` that
 * says less than a line would: where no wording fits, the glyph does.
 */
function statusCandidates(circle: Circle, named: boolean, font: number, changes: ChangeWordings): StatusCandidate[] {
  const {r} = circle
  const {filledLine, namedGlyph, unnamedGlyph, folderLine, folderGlyph} = statusPlacement
  // One icon, for its one status line (`statusLine`).
  const iconRow = statusLine(statusParts(circle.row)) ? font * statusIcon.size : 0
  const glyph = iconRow + glyphPadding
  // Its flag dots, where the circle draws them (`FlagDots`), which an icon alone never covers.
  const dots = flagDots(r, flagsOf(crossfaded(circle.row, circle.local)).length, ringRoom(r))
  // A file's icon alone lies on the fill its ring and gap leave uncovered (`visibleFill`), clear of its flag dots:
  // shrunk to fit, down to the least size (`statusIcon.least`), or not drawn. Never across the ring or a dot.
  const lone = (y: number): StatusCandidate[] => {
    if (!iconRow) return []
    const size = loneIconSize(visibleFill(r, {folder: false, changed: true}), y, {full: iconRow, least: font * statusIcon.least}, half =>
      dots.every(dot => boxReach(dot, y, {width: half, height: half}) >= dot.r),
    )
    if (size === undefined) return []
    else return [{status: 'glyph', y, width: size + glyphPadding, icon: {size, painted: {width: size / 2, height: size / 2}}}]
  }
  // A line at `y` in each wording whose width `fits`, most complete first.
  const lines = (y: number, fits: (width: number) => boolean): StatusCandidate[] =>
    lineWordings(changes).flatMap(([wording, parts]) => {
      const width = statusWidth(circle.row, font, parts) + statusLinePadding
      return fits(width) ? [{status: 'line' as const, wording, y, width}] : []
    })
  return circle.filled
    ? [
        ...(r >= filledLine.radius ? lines(font * filledLine.y, width => chord(r, font * filledLine.chordDepth) >= width) : []),
        ...(named && r >= namedGlyph.radius ? lone(namedGlyphY(r, font)) : []),
        ...(!named && r >= unnamedGlyph.radius ? lone(0) : []),
      ]
    : [
        ...(r >= folderLine.radius ? lines(r - font, width => chord(r, r - font) >= width + 2) : []),
        ...(r >= folderGlyph.radius ? [{status: 'glyph' as const, y: r - font * folderGlyph.inset, width: glyph}] : []),
      ]
}

/**
 * Which circles are labelled, and where change status goes. A file's name
 * goes across its middle when it fits, a folder's along the top of its
 * outline when it fits a 110° arc (abbreviated when it doesn't). Status
 * goes in a band reserved inside the circle (its icon and `Added` below a file's name, at
 * the bottom of a folder; for a modified item, what changed in it as
 * `changesOf` names it, `61 → 70 lines`), or as its icon alone where the
 * band doesn't fit.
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
  changesOf: ChangesOf = unchanged,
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
  // What a folder holds, by how its circle contains theirs: its status is never drawn over any of them.
  const contentsOf = (folder: Circle) =>
    circles.filter(other => other !== folder && Math.hypot(other.x - folder.x, other.y - folder.y) + other.r <= folder.r + labelEpsilon)
  const clearOf = (box: Box, others: readonly Circle[]) =>
    others.every(other => {
      const x = Math.min(Math.max(other.x, box.left), box.right),
        y = Math.min(Math.max(other.y, box.top), box.bottom)
      return Math.hypot(other.x - x, other.y - y) >= other.r + folderStatusClearance
    })
  for (const circle of order) {
    if (!isChanged(circle.row)) continue
    const decoration = result.get(circle.id)!
    const contents = circle.filled ? [] : contentsOf(circle)
    const candidates = statusCandidates(circle, decoration.text !== undefined, font, changesOf(circle.row))
    for (const candidate of candidates) {
      const box = {
        left: circle.x - candidate.width / 2,
        right: circle.x + candidate.width / 2,
        top: circle.y + candidate.y - font * statusHalfLine,
        bottom: circle.y + candidate.y + font * statusHalfLine,
      }
      if (!free(box) || !clearOf(box, contents)) continue
      placed.push(box)
      result.set(circle.id, {
        ...decoration,
        status: candidate.status,
        ...(candidate.wording ? {wording: candidate.wording} : {}),
        statusY: candidate.y,
        statusHalf: candidate.icon?.painted ?? {width: candidate.width / 2, height: (box.bottom - box.top) / 2},
        ...(candidate.icon ? {iconSize: candidate.icon.size} : {}),
      })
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
