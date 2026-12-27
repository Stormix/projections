// A modified card's badges in the diff, and how each changed, never marking a presentation field's.
import type {CardBadge} from './badges.js'
import {unionBadges} from './badge-captions.js'

const text = (badge: CardBadge): string => (typeof badge === 'string' ? badge : badge.text)
const tone = (badge: CardBadge) => (typeof badge === 'string' ? undefined : badge.tone)
const field = (badge: CardBadge) => (typeof badge === 'string' ? undefined : badge.field)
/** A badge is its text and the field it shows: the same words from another field are another badge. */
const identity = (badge: CardBadge) => JSON.stringify([text(badge), field(badge) ?? null])

/** How a badge changed in the diff: one only the after revision has is `added`, one only the before revision has `removed`. */
export type BadgeChange = 'added' | 'removed' | undefined

/** Each badge's identity in a card: its caption's and its own (`identity`), as `badgeKeys` gives it with fields. */
function keysOf(badges: readonly CardBadge[]): string[] {
  let caption = ''
  return badges.map(badge => {
    if (tone(badge) === 'caption') caption = identity(badge)
    return JSON.stringify([caption, identity(badge)])
  })
}

/** A caption, or none for the badges before any, and the badges under it. */
interface Section {
  caption?: CardBadge
  items: CardBadge[]
}

/** `badges` by caption, in order: those before any caption first. */
function sections(badges: readonly CardBadge[]): Section[] {
  let current: Section = {items: []}
  const all = [current]
  for (const badge of badges) {
    if (tone(badge) === 'caption') {
      current = {caption: badge, items: []}
      all.push(current)
    } else {
      current.items.push(badge)
    }
  }
  return all
}

/** Whether a badge stands for a value: a note only says something about the others. */
const counted = (badge: CardBadge) => tone(badge) !== 'note'

/**
 * `badges` without those `drop` says, and without a section (its caption and notes too) all of whose badges but its
 * notes it drops.
 */
function without(badges: readonly CardBadge[], drop: (badge: CardBadge) => boolean): CardBadge[] {
  return sections(badges).flatMap(({caption, items}) => {
    const kept = items.filter(badge => !drop(badge))
    if (items.some(counted) && !kept.some(counted)) {
      return []
    } else if (caption === undefined) {
      return kept
    } else {
      return [caption, ...kept]
    }
  })
}

/**
 * A caption's change: its own (`own[index]`) where every badge under it but a note has that change too, or it has
 * none, so a caption over badges that didn't change (a presentation field's) is never marked.
 */
function captionChange(badges: readonly CardBadge[], own: readonly BadgeChange[], index: number): BadgeChange {
  const next = badges.findIndex((badge, at) => at > index && tone(badge) === 'caption')
  const under = own.slice(index + 1, next < 0 ? undefined : next).filter((_, at) => tone(badges[index + 1 + at] ?? '') !== 'note')
  return under.every(change => change === own[index]) ? own[index] : undefined
}

/**
 * A modified card's badges in the diff (`unionBadges`), and how each changed (`changes`, by index). A badge is its
 * caption, its text and the field it shows (`CardBadge.field`), so the same words from another field are another
 * badge. A note is never marked. Nor is a badge of one of the pair's `presentation` fields, whose differences are never
 * a change: of those, only the after revision's are drawn (none where it has none), so the diff shows the after
 * revision's values, as it does for a field that didn't change, and a caption showing one is the after revision's. A
 * section left with only its notes goes too. A caption is marked only as the badges under it are.
 */
export function diffBadges(
  before: readonly CardBadge[],
  after: readonly CardBadge[],
  presentation?: ReadonlySet<string>,
): {badges: CardBadge[]; changes: BadgeChange[]} {
  const quiet = (badge: CardBadge) => {
    const shown = field(badge)
    return shown !== undefined && presentation?.has(shown) === true
  }
  // A presentation field's caption is the after revision's, so the badges under it keep their identity.
  const captions = new Map(after.filter(badge => tone(badge) === 'caption' && quiet(badge)).map(badge => [field(badge), badge]))
  const aligned = before.map(badge => (tone(badge) === 'caption' && quiet(badge) ? (captions.get(field(badge)) ?? badge) : badge))
  const badges = unionBadges(without(aligned, quiet), after, identity)
  const was = new Set(keysOf(aligned)),
    now = new Set(keysOf(after))
  const keys = keysOf(badges)
  const own = badges.map((badge, index): BadgeChange => {
    const key = keys[index] ?? ''
    if (tone(badge) === 'note' || quiet(badge)) {
      return undefined
    } else if (!was.has(key)) {
      return 'added'
    } else if (!now.has(key)) {
      return 'removed'
    } else {
      return undefined
    }
  })
  const changes = own.map((change, index) => (tone(badges[index] ?? '') === 'caption' ? captionChange(badges, own, index) : change))
  return {badges, changes}
}
