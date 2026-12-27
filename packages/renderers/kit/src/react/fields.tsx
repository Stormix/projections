// Raw data as a key-value list (`Fields`, `Field`): `Facts` whose keys, and by default values, are code.
import {use, useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react'
import {Identifier} from './components.js'
import type {TextFont} from './type.js'
import {codeValue, DeclaredValueFontContext, ValueFontContext} from './value-font.js'
import {declaredFont, identifierAttribute} from '@githubnext/projections-renderer-sdk/presentation'
import {shownValue, type ValueNode} from './shown-value.js'

const hasContent = (value: ReactNode) => value !== undefined && value !== null && value !== false && value !== ''

/** A list's own names, not those of a list inside one of its values. */
const namesOf = (list: HTMLElement) => [...list.querySelectorAll<HTMLElement>(':scope > .pk-field > dt')]

/**
 * The narrowest a value's column may be beside its names, in layout units: `--pk-fields-value-min` (`layout.css`), a
 * length in the list's value font (`data-value-font`), measured on a probe set as its values are (code as an identifier).
 */
function valueMinimum(list: HTMLElement, scale: number): number {
  const probe = list.ownerDocument.createElement('span')
  probe.className = 'pk-fields-value-min'
  // Code values are identifiers, a pixel smaller than the list's text (`text.css`), so the probe is one too.
  if (list.dataset.valueFont === 'code') probe.setAttribute(identifierAttribute, '')
  list.append(probe)
  const width = probe.getBoundingClientRect().width / scale
  probe.remove()
  return width
}

/**
 * A list's longest name doesn't fit its column: set on one line, it's wider than the names' column may be, half the
 * list's content width (`fit-content(50%)` in `layout.css`). Side by side helps only while every name fits on one line
 * there: a longer one wraps, its value wraps beside it into the other half, and the reader's eye zig-zags between two
 * narrow columns (a name as long as `InstanceModerationNote#destroy?` can leave its value too little room to draw at
 * all).
 */
const nameOverflows = (longest: number, content: number) => longest > content / 2

/**
 * A list's values have no room to read: beside its longest name and the gap after it, the values' column would be
 * narrower than `minimum` (`valueMinimum`), so a chip of `refresh_session_token` breaks a word to a line in a sliver,
 * as a narrow card's `callbacks` would leave it, though every name fits.
 */
const valuesSqueezed = (longest: number, content: number, gap: number, minimum: number) => content - longest - gap < minimum

/**
 * Whether a list of fields stacks: whether its longest name overflows its column (`nameOverflows`) or leaves its values
 * too narrow a column to read (`valuesSqueezed`). The decision is the whole list's, so its rows stay aligned with each
 * other, and it reads only the list's width, the names' own widths (measured at their widest, `data-pk-measuring`) and
 * the values' font, never a value or the layout it chooses, so it can't flip back and forth, nor over a comparison.
 */
function stacksFields(list: HTMLElement): boolean {
  const style = getComputedStyle(list)
  const content = list.clientWidth - Number.parseFloat(style.paddingInlineStart) - Number.parseFloat(style.paddingInlineEnd)
  const gap = Number.parseFloat(style.columnGap) || 0
  // Drawn widths include a transform around the list (a stage fitted or zoomed); its own layout width doesn't, so the
  // names are measured in layout units, and zoom never changes the decision.
  const drawn = list.getBoundingClientRect().width
  const scale = drawn > 0 && list.offsetWidth > 0 ? drawn / list.offsetWidth : 1
  list.setAttribute('data-pk-measuring', '')
  const longest = Math.max(0, ...namesOf(list).map(name => name.getBoundingClientRect().width / scale))
  const minimum = valueMinimum(list, scale)
  list.removeAttribute('data-pk-measuring')
  return nameOverflows(longest, content) || valuesSqueezed(longest, content, gap, minimum)
}

/** The font a name's text is set in (its `Identifier`'s, which may differ from its term's). */
const fontOf = (name: HTMLElement) => getComputedStyle(name.querySelector('.pk-identifier') ?? name).font

/**
 * What a list's stacking depends on: its width, its font and its values' (their minimum is in them), and its names and
 * the font each is set in.
 */
const measuredBy = (list: HTMLElement) =>
  [
    list.clientWidth,
    getComputedStyle(list).font,
    list.dataset.valueFont,
    ...namesOf(list).flatMap(name => [name.textContent, fontOf(name)]),
  ].join('\n')

/**
 * Whether the list `list` holds stacks (`stacksFields`), measured again when its width, its names or their font change:
 * on a render, when the list or a name's box resizes (a name's box hugs its text, so a theme's narrower or wider
 * monospace font resizes it), or when a font loads after the first frame. Its values don't count, so a value that
 * changes over a comparison never moves a name.
 */
function useStacked(list: RefObject<HTMLDListElement | null>): boolean {
  const [stacked, setStacked] = useState(false)
  const measured = useRef<string | null>(null)
  const measure = useRef<() => void>(() => undefined)
  const observing = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    const element = list.current
    if (!element) return
    measure.current = () => {
      measured.current = measuredBy(element)
      // Names that arrived since the observer started are watched too.
      for (const name of namesOf(element)) observing.current?.observe(name)
      setStacked(stacksFields(element))
    }
    if (measured.current !== measuredBy(element)) measure.current()
  })
  useLayoutEffect(() => {
    const element = list.current
    if (!element || typeof ResizeObserver === 'undefined') return undefined
    const update = () => measure.current()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    for (const name of namesOf(element)) observer.observe(name)
    observing.current = observer
    const fonts = element.ownerDocument.fonts as FontFaceSet | undefined
    fonts?.addEventListener('loadingdone', update)
    return () => {
      observing.current = null
      observer.disconnect()
      fonts?.removeEventListener('loadingdone', update)
    }
  }, [list])
  return stacked
}

/**
 * Name and value rows whose names are data keys, such as an entity's raw `data`: `Facts` with code labels and, by
 * default, code values, since a raw value is what a person would search for. While every name fits on one line in a
 * column half the list's width, and leaves its values a readable column beside it, names and values sit side by side;
 * once one doesn't (`posting:default:language`, `InstanceModerationNote#destroy?` in a narrow card), or the values'
 * column would be a sliver (chips beside `callbacks` in a card 220 px wide), the whole list stacks, each name on its
 * own line and its value indented under it, rather than wrapping both into two narrow columns. For human labels ("Runs on"),
 * use `Facts` and `Fact`; for values in words (a description), `valueFont="text"`, or `font="text"` on one `Field`.
 */
export function Fields({children, valueFont}: {children: ReactNode; valueFont?: TextFont}) {
  const list = useRef<HTMLDListElement>(null)
  const stacked = useStacked(list)
  return (
    <dl
      ref={list}
      className="pk-fields pk-facts"
      data-label-font="code"
      data-value-font={valueFont ?? 'code'}
      {...(stacked ? {'data-stacked': ''} : {})}
    >
      <ValueFontContext value={valueFont ?? 'code'}>
        <DeclaredValueFontContext value={valueFont}>{children}</DeclaredValueFontContext>
      </ValueFontContext>
    </dl>
  )
}

/**
 * One row of `Fields`: the name is a code name, in the monospace font, and the value is in `font`, by default the
 * list's `valueFont` (code in `Fields`). A font given here or as the list's `valueFont` is declared (`declaredFont`): the
 * `code-font` check takes it at its word, so a message set in words that quotes a version isn't flagged.
 */
export function Field({name, font, children: given}: {name: string; font?: TextFont; children: ValueNode}) {
  const children = shownValue(given)
  const listFont = use(ValueFontContext)
  const listDeclared = use(DeclaredValueFontContext)
  const declared = font ?? listDeclared
  return (
    <div className="pk-field pk-fact">
      <dt className="pk-type-label">
        <Identifier>{name}</Identifier>
      </dt>
      <dd {...declaredFont(declared)}>{(font ?? listFont) === 'code' && hasContent(children) ? codeValue(children) : children}</dd>
    </div>
  )
}
