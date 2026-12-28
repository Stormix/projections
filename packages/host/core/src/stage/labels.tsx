import {useRef, type CSSProperties, type ReactNode} from 'react'
import type {Side} from '../modes.js'
import {paneGeometry} from './arrangement.js'
import {PaneHeading, paneRevisionLabel, srOnly} from './pane-heading.js'
import {useWholePixels} from './whole-pixels.js'
import {labelPadding, chipHeight, chipTop, chipPadding} from '../constants.js'

/** `PaneLabel`'s edge, which its heading's rule repeats. */
const labelBorder = '1px solid var(--projections-color-border, #d1d9e0)'

const labelStyle: CSSProperties = {
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  gap: labelPadding,
  width: 'fit-content',
  maxWidth: 'calc(50% - 16px)',
  height: 22,
  margin: 0,
  paddingBlock: 0,
  paddingInline: labelPadding,
  fontSize: '0.8em',
  fontWeight: 400,
  lineHeight: 1,
  overflow: 'hidden',
  whiteSpace: 'nowrap',
  border: labelBorder,
  borderRadius: 'var(--projections-radius-sm, 6px)',
  background: 'var(--projections-color-bg, #ffffff)',
  color: 'var(--projections-color-fg, #1f2328)',
  boxShadow: 'var(--projections-shadow-sm, 0 1px 2px rgba(0, 0, 0, 0.08))',
}

/**
 * A revision's label as a small chip overlaid on its pane (top-left by
 * default), so labels take no height from the renderer: the pane's heading
 * (`PaneHeading`) in its own colour (`style.color` recolours it all), its side at the corner's edge. It ignores the pointer, so
 * the renderer underneath stays clickable.
 */
export function PaneLabel({
  side,
  children,
  id,
  corner = 'left',
  as: Element = 'span',
  className,
  style,
}: {
  side: Side
  children: ReactNode
  id?: string
  corner?: 'left' | 'right'
  as?: 'span' | 'h3'
  className?: string
  style?: CSSProperties
}) {
  return (
    <Element
      id={id}
      className={className ?? 'ph-pane-label'}
      data-side={side}
      style={{
        ...labelStyle,
        flexDirection: corner === 'left' ? 'row' : 'row-reverse',
        position: 'absolute',
        insetBlockStart: 8,
        ...(corner === 'left' ? {insetInlineStart: 8} : {insetInlineEnd: 8}),
        zIndex: 1,
        pointerEvents: 'none',
        ...style,
      }}
      {...titleOf(paneRevisionLabel(side, children))}
    >
      <PaneHeading side={side} label={children} rule={labelBorder} />
    </Element>
  )
}

/** A long revision name is cut to fit; the whole name shows on hover. */
function titleOf(label: ReactNode) {
  return typeof label === 'string' ? {title: label} : {}
}

/** The chip's edge, which its heading's rule repeats. */
const chipBorder = 'var(--ph-pane-chip-border, var(--ph-utility-border, 1px solid var(--projections-color-divider, #d1d9e0)))'

/**
 * A revision's label as a chip overlaid on its pane's frame (`ProjectionStage`'s `paneLabels: 'chips'`): it sits on
 * the renderer's own stage, over the frame's top corner, and takes no height from it. `inset` lines it up with where
 * the renderer's content starts (or ends, for a right-hand chip), and it sits as far below the frame's top; the stage
 * measures it over the frame and sends it as the frame's `stage-cover`, with the band it takes (`paneChipClearance`)
 * as its `stage-inset-top`, so a renderer that honours them keeps its content clear of the chip. It takes the pointer,
 * as the playback bar does, so hovering it shows its whole label (`title`: a cut subject and the revision's age); the
 * renderer's content is kept clear of it, and the stage around it still reaches the frame.
 *
 * A solid box in the stage's playback bar's own surface, edge and corners (`UtilityArea`'s `--ph-utility-bg`,
 * `--ph-utility-border` and `--ph-utility-radius`), 28px tall with 10px of padding, holding the pane's heading
 * (`PaneHeading`) 10px apart: its side in words at weight 600 in the text colour, at the chip's outer edge (the left for
 * a chip at its pane's left, the right for one at its right), a rule in the chip's edge from its top edge to its bottom,
 * then the revision's name in mono at regular weight in the bar's muted text colour (`--ph-utility-muted`) and its
 * commit subject in the text face (`ChipText`). Its text is centred by cap height.
 * A host restyles the chip alone with `--ph-pane-chip-bg`, `--ph-pane-chip-border`, `--ph-pane-chip-radius`,
 * `--ph-pane-chip-fg` (the subject) and `--ph-pane-chip-name`.
 */
export function PaneChip({
  side,
  children,
  id,
  align,
  inset,
  maxWidth,
  as: Element = 'span',
  className,
}: {
  side: Side
  children: ReactNode
  id: string
  align: 'left' | 'right'
  inset: number
  /** The widest it may be, CSS px (swipe's chips keep to their halves, so they never meet); by default its pane less its insets. */
  maxWidth?: number | undefined
  as?: 'span' | 'h3'
  className: string
}) {
  // A pane under a host's header can rest at a fractional offset: the chip keeps its edges on whole pixels.
  const chip = useRef<HTMLHeadingElement & HTMLSpanElement>(null)
  useWholePixels(chip, {width: true})
  return (
    <Element
      ref={chip}
      id={id}
      className={className}
      data-side={side}
      data-pane-chip=""
      data-stage-cover=""
      style={{
        position: 'absolute',
        insetBlockStart: chipTop,
        ...(align === 'left' ? {insetInlineStart: inset} : {insetInlineEnd: inset}),
        zIndex: 1,
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: align === 'left' ? 'row' : 'row-reverse',
        alignItems: 'center',
        gap: chipPadding,
        maxWidth: maxWidth ?? `calc(100% - ${2 * inset}px)`,
        height: chipHeight,
        margin: 0,
        paddingBlock: 0,
        paddingInline: chipPadding,
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        fontSize: 'var(--projections-font-size-xs, 12px)',
        fontWeight: 400,
        lineHeight: 1,
        borderRadius: 'var(--ph-pane-chip-radius, var(--ph-utility-radius, var(--projections-radius, 8px)))',
        pointerEvents: 'auto',
        cursor: 'default',
        // The playback bar's look (`UtilityArea`'s `--ph-utility-*`), so the stage's chips and bar read as one family.
        background: 'var(--ph-pane-chip-bg, var(--ph-utility-bg, var(--projections-color-surface-header, #f6f8fa)))',
        color: 'var(--ph-pane-chip-fg, var(--projections-color-fg-subtle, #818b98))',
        border: chipBorder,
        backdropFilter: 'var(--ph-utility-backdrop, none)',
        WebkitBackdropFilter: 'var(--ph-utility-backdrop, none)',
      }}
      {...titleOf(paneRevisionLabel(side, children))}
    >
      <PaneHeading side={side} label={children} rule={chipBorder} tone="chip" />
    </Element>
  )
}

/**
 * The space a pane chip takes at the top of its frame, CSS px: its gap, its height and as much again below it, which
 * the stage measures and sends to the frames chips overlay as their `stage-inset-top` theme token.
 */
export const paneChipClearance = chipTop + chipHeight + chipTop

/**
 * A revision's label as a slim header band above its pane (side by side and swipe), so the label never covers the
 * renderer's content: the band surface with a divider rule, in the token set's shared surface scale, holding the pane's
 * heading (`PaneHeading`, as the chips do) in the band's own colour, its side at the band's outer edge and its rule in
 * the band's. Band and frame
 * sit inside one pane card (`paneCard`), whose single edge is the outline of both. `hidden` keeps the band only for
 * assistive technology: it takes no space and still names its pane. A host restyles it with `--pj-pane-band-bg`,
 * `--pj-pane-band-fg` and `--pj-pane-band-rule`, as the default UI does to match its own bands, and lines its label up
 * with its own layout with `--pj-pane-band-inset` (10px), or `--pj-pane-band-inset-start` and `-end` apart.
 */
export function PaneBand({
  side,
  children,
  id,
  align,
  as: Element = 'span',
  className,
  hidden = false,
}: {
  side: Side
  children: ReactNode
  id: string
  align: 'left' | 'right'
  as?: 'span' | 'h3'
  className: string
  hidden?: boolean
}) {
  if (hidden) {
    return (
      <Element id={id} className={className} data-side={side} data-pane-band="hidden" style={srOnly}>
        {side === 'before' ? 'Before revision: ' : 'After revision: '}
        {paneRevisionLabel(side, children)}
      </Element>
    )
  }
  // The rule under the band, which its heading's rule repeats.
  const rule = '1px solid var(--pj-pane-band-rule, var(--projections-color-divider, #818b98))'
  return (
    <Element
      id={id}
      className={className}
      data-side={side}
      data-pane-band=""
      style={{
        display: 'flex',
        flex: 'none',
        // The side at the band's outer edge: the right for a pane label at its pane's right.
        flexDirection: align === 'left' ? 'row' : 'row-reverse',
        alignItems: 'center',
        gap: 10,
        boxSizing: 'border-box',
        minWidth: 0,
        // The card's top edge is the band's other pixel.
        height: paneGeometry.band - 1,
        margin: 0,
        padding: 0,
        // A host lines the label up with its own layout through these, without overriding the band's style.
        paddingInlineStart: 'var(--pj-pane-band-inset-start, var(--pj-pane-band-inset, 10px))',
        paddingInlineEnd: 'var(--pj-pane-band-inset-end, var(--pj-pane-band-inset, 10px))',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        fontSize: 'var(--projections-font-size-xs, 12px)',
        fontWeight: 400,
        lineHeight: 1,
        // A host's chrome restyles the band to match its own bands (the default UI's header surface and divider, which an
        // app theme lays flat on the app's own color); without one, it takes the theme tokens.
        color: 'var(--pj-pane-band-fg, var(--projections-color-fg, #1f2328))',
        background: 'var(--pj-pane-band-bg, var(--projections-color-surface-header, #f6f8fa))',
        // The pane card around band and frame draws the outer edge; the band only rules itself off from the frame.
        borderBlockEnd: rule,
      }}
      // A long revision name is cut to fit; the whole name shows on hover.
      {...titleOf(paneRevisionLabel(side, children))}
    >
      <PaneHeading side={side} label={children} rule={rule} />
    </Element>
  )
}
