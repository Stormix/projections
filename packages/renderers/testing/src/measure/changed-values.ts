// Which drawn items show what changed in them (probe call `changedValues`): a visible part of their own that shows a
// changed value or member.
import {paintOf, visible, visuallyHidden} from './paint.js'

// The SDK's `changedValueAttribute` and `statusOfAttribute`, spelled out: the probe imports nothing from the SDK's
// presentation module.
const changedValueAttribute = 'data-projections-changed-value'
const statusOfAttribute = 'data-projections-status-of'

/** A part that shows a changed value or member: the SDK's mark, or HTML's old and new text. */
const changedParts = `[${changedValueAttribute}], del, ins`

/** Whether `part`, or anything around it up to `unit`, is shown only to assistive technology (`sr-only`). */
function hiddenWithin(part: Element, unit: Element): boolean {
  for (let node: Element | null = part; node && node !== unit; node = node.parentElement) {
    if (visuallyHidden(node, getComputedStyle(node))) return true
  }
  return false
}

/** The change icons (the kit's `statusIcons`): a capability gained or lost in a matrix cell is shown by its icon alone. */
const changeIcons = ['added', 'removed', 'modified', 'renamed'].map(name => `[data-icon="${name}"]`).join(', ')

/**
 * Whether `part` shows something: visible text of its own, not only what it says to assistive technology or in a title,
 * or a change icon, which stands where a text sign did (decision 0044).
 */
const shows = (part: Element) => paintOf(part).text.trim() !== '' || [...part.querySelectorAll(changeIcons)].some(icon => visible(icon))

/**
 * Whether a part shows its item's change: the nearest mark at or around it in the item names no items, or names the item,
 * which shows what it presents too. Old and new text inside a part marked for other items is theirs.
 */
function names(part: Element, unit: Element): boolean {
  const marked = part.closest(`[${changedValueAttribute}]`)
  const ids = idsOf(marked && unit.contains(marked) ? marked.getAttribute(changedValueAttribute) : null)
  return ids.length === 0 || ids.includes(unit.getAttribute('data-entity-id') ?? '')
}

/** Whether `part` belongs to `unit`: no item is drawn between them, or the part is a marked item of its own in it. */
function ownPart(part: Element, unit: Element): boolean {
  const owner = part.hasAttribute('data-entity-id') ? part.parentElement?.closest('[data-entity-id]') : part.closest('[data-entity-id]')
  return owner === unit
}

/** The IDs a JSON array names; none when it is anything else. */
function idsOf(value: string | null): string[] {
  try {
    const ids: unknown = JSON.parse(value ?? '[]')
    return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** An element's `data-entity-aliases`, the SDK's JSON array of IDs; none when absent or unreadable. */
function aliasesOf(element: Element): string[] {
  return idsOf(element.getAttribute('data-entity-aliases'))
}

/**
 * For each of `ids`, whether it is drawn (a visible element with its `data-entity-id`, or a card presenting it alone in
 * `data-entity-aliases`, with some text of its own, its name or a title: a bare mark has no room for values, unless a
 * visible status drawn apart from it names it (`statusOfAttribute`), and an aggregate presenting several, such as a
 * fold, shows none of their changes) and whether one of those elements shows
 * what changed: a visible part of its own (not of an item drawn inside it, unless that item is itself marked, as a
 * member its list gained or lost), or the element itself, marked `data-projections-changed-value` with no IDs, or a
 * `<del>` or `<ins>`, with visible text; or a visible part anywhere whose mark names it (`changedValueOf`), which shows
 * only the items it names. An item drawn only in a card presenting it alone, not with its own ID, lists the cards'
 * IDs (`through`): a card that is another item (a dependency folded into its dependent) isn't the item drawn.
 */
export function changedValues(ids: readonly string[]): {id: string; drawn: boolean; shown: boolean; through?: string[]}[] {
  const wanted = new Set(ids)
  const drawn = new Set<string>(),
    shown = new Set<string>(),
    itself = new Set<string>(),
    through = new Map<string, string[]>()
  // Items whose status a visible part drawn apart from them states (`statusOfAttribute`).
  const stated = new Set<string>()
  for (const part of document.querySelectorAll(`[${statusOfAttribute}]`)) {
    if (!visible(part) || hiddenWithin(part, document.body) || !shows(part)) continue
    for (const id of idsOf(part.getAttribute(statusOfAttribute))) stated.add(id)
  }
  for (const unit of document.querySelectorAll('[data-entity-id]')) {
    if (!visible(unit) || hiddenWithin(unit, document.body)) continue
    // A bare mark, with no text of its own (a dot, a circle whose name is drawn apart), has no room for values, unless
    // its status is drawn: room to say it changed is room to say what changed.
    // its status is drawn: room to say it changed is room to say what changed. A card presenting one item alone is that
    // item's mark, so a status naming the item counts for it.
    const aliases = aliasesOf(unit)
    const marks = [unit.getAttribute('data-entity-id') ?? '', ...(aliases.length === 1 ? aliases : [])]
    if (unit.textContent.trim() === '' && !marks.some(id => stated.has(id))) continue
    const presents = marks.filter(id => wanted.has(id))
    if (!presents.length) continue
    const own = unit.getAttribute('data-entity-id') ?? ''
    for (const id of presents) {
      drawn.add(id)
      if (id === own) itself.add(id)
      else through.set(id, [...(through.get(id) ?? []), own])
    }
    // Its own parts, itself included, that show its change: a mark naming other items shows theirs instead.
    const showsOwn = [unit, ...unit.querySelectorAll(changedParts)].some(
      part =>
        part.matches(changedParts) &&
        names(part, unit) &&
        (part === unit || ownPart(part, unit)) &&
        visible(part) &&
        !hiddenWithin(part, unit) &&
        shows(part),
    )
    if (showsOwn) for (const id of presents) shown.add(id)
  }
  // Parts that name the items whose change they show, wherever they are drawn.
  for (const part of document.querySelectorAll(`[${changedValueAttribute}]:not([${changedValueAttribute}=""])`)) {
    if (!visible(part) || hiddenWithin(part, document.body) || !shows(part)) continue
    for (const id of idsOf(part.getAttribute(changedValueAttribute))) shown.add(id)
  }
  return ids.map(id => ({
    id,
    drawn: drawn.has(id),
    shown: shown.has(id),
    ...(drawn.has(id) && !itself.has(id) ? {through: through.get(id) ?? []} : {}),
  }))
}
