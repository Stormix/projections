// A card's badges under their captions: their identity, and both revisions' badges in one list for the diff.
import type {CardBadge} from './badges.js'

const text = (badge: CardBadge): string => (typeof badge === 'string' ? badge : badge.text)
const tone = (badge: CardBadge) => (typeof badge === 'string' ? undefined : badge.tone)

/** A card's badges by caption: those before any caption, then each caption's in turn, keyed by the caption's text. */
function captionSections(badges: readonly CardBadge[]): Map<string, CardBadge[]> {
  const sections = new Map<string, CardBadge[]>()
  let key = ''
  for (const badge of badges) {
    if (tone(badge) === 'caption') key = text(badge)
    sections.set(key, [...(sections.get(key) ?? []), badge])
  }
  return sections
}

/** Each badge's identity in a card: its caption's text and its own, so the same words under two captions stay apart. */
export function badgeKeys(badges: readonly CardBadge[]): string[] {
  let caption = ''
  return badges.map(badge => {
    if (tone(badge) === 'caption') caption = text(badge)
    return JSON.stringify([caption, text(badge)])
  })
}

/**
 * Both revisions' badges in one list: the after revision's, then those only the before revision has. Under captions,
 * each caption's badges are united alike, so a badge only the before revision has stays under its own caption, and a
 * caption only it has follows the after revision's. A note is context about its revision (`+6` more), so of a
 * revision's notes only the after revision's are drawn, unless it has no badges at all. A badge is the same as another
 * by its text, or by `identity`.
 */
export function unionBadges(
  before: readonly CardBadge[],
  after: readonly CardBadge[],
  identity: (badge: CardBadge) => string = text,
): CardBadge[] {
  if (!after.length) return [...before]
  const [was, now] = [captionSections(before.filter(badge => tone(badge) !== 'note')), captionSections(after)]
  const united: CardBadge[] = []
  // Badges before any caption stay before every caption, whichever revision has them.
  for (const key of new Set(['', ...now.keys(), ...was.keys()])) {
    const [then, current] = [was.get(key) ?? [], now.get(key) ?? []]
    const seen = new Set(current.map(identity))
    united.push(...current, ...then.filter(badge => !seen.has(identity(badge))))
  }
  return united
}
