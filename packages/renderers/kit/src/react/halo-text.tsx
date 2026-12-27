import {Children, cloneElement, isValidElement, type CSSProperties, type ReactNode, type SVGProps} from 'react'

/** The class of `HaloText`'s first pass, its halo: the text's stroke alone (kit `text.css`). */
export const haloTextHalo = 'pk-text-halo'
/** The class of `HaloText`'s second pass, its letters: the text's fill alone (kit `text.css`). */
export const haloTextInk = 'pk-text-ink'

const withClass = (className: string | undefined, pass: string) => (className ? `${className} ${pass}` : pass)

/** Props that make an element something to reach, name or hold on to, besides `aria-*` and `on*` handlers. */
const reachableProps = new Set(['tabIndex', 'role', 'focusable', 'id', 'ref'])

/**
 * Whether a prop makes the element it's on something to reach, name or hold on to (focus, a role, an accessible name
 * or state, an event handler, an `id` or a `ref`): the letters keep those, and the halo, only drawn, never takes them.
 */
function reachable(name: string): boolean {
  if (reachableProps.has(name)) return true
  else if (name.startsWith('aria-')) return true
  else return /^on[A-Z]/u.test(name)
}

/** `props` without the ones that make an element reachable (`reachable`), for the halo. */
const drawnOnly = (props: Record<string, unknown>) => Object.fromEntries(Object.entries(props).filter(([name]) => !reachable(name)))

/** An SVG link's destination, which makes it focusable with no `tabIndex`: the halo's copy of a link has none. */
const linkProps = ['href', 'xlinkHref']

/** What clears a prop in `cloneElement`: `null` for `ref`, which it keeps when given `undefined`. */
const clearedValue = (name: string) => (name === 'ref' ? null : undefined)

/** The halo's copy of `children`: each element in it (a `tspan`, a `textPath`) and those inside, without what's `reachable`. */
function drawnChildren(children: ReactNode): ReactNode {
  return Children.map(children, child => {
    if (!isValidElement<{children?: ReactNode}>(child)) return child
    // A link is focusable by its destination alone; a `textPath` keeps its `href`, the path it follows.
    const destination = child.type === 'a' ? linkProps : []
    const cleared = Object.fromEntries(
      [...Object.keys(child.props).filter(reachable), ...destination].map(name => [name, clearedValue(name)]),
    )
    return cloneElement(child, cleared, drawnChildren(child.props.children))
  })
}

/**
 * SVG text on a halo: its stroke (the ground's color, in the caller's styles) under every letter, so the words read
 * over fills and break the lines they cross. `paint-order: stroke` can't do it: browsers paint stroke then fill per
 * run of glyphs, and along a `textPath`, or across `tspan`s, each glyph or span is a run of its own, so each one's halo
 * covers the edge of the letter before it. This draws the text twice instead, with the same children: a copy with its
 * stroke alone, hidden from assistive technology, never focused and never selected, then the text with its fill alone,
 * which keeps its `id`, `ref`, focus, role, accessible name and handlers, and its children's, and is the one read. A
 * `textPath` inside may refer to one path from both. An `opacity`, as a prop or in `style`, fades the two as one, in a
 * group round them, so the halo never shows through the letters.
 */
export function HaloText({children, className, id, opacity, style, ...props}: SVGProps<SVGTextElement>) {
  const {opacity: styleOpacity, ...passStyle}: CSSProperties = style ?? {}
  const shared = style === undefined ? props : {...props, style: passStyle}
  const passes = (
    <>
      <text {...drawnOnly(shared)} className={withClass(className, haloTextHalo)} aria-hidden="true">
        {drawnChildren(children)}
      </text>
      <text {...shared} id={id} className={withClass(className, haloTextInk)}>
        {children}
      </text>
    </>
  )
  if (opacity === undefined && styleOpacity === undefined) return passes
  else {
    return (
      <g opacity={opacity} style={styleOpacity === undefined ? undefined : {opacity: styleOpacity}}>
        {passes}
      </g>
    )
  }
}
