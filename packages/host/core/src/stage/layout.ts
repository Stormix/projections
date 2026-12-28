import type {CSSProperties} from 'react'
import type {ComparisonMode, Side} from '../modes.js'
import {paneGeometry} from './arrangement.js'

/**
 * How side by side and swipe label their panes (`ProjectionStageProps.paneLabels`): a header band above each pane, a
 * chip overlaid on its frame's top corner, or only for assistive technology.
 */
export type PaneLabels = 'visible' | 'chips' | 'hidden'

/** The stage's accent: the connector and, unless a host sets `--ph-swipe-edge`, the swipe divider. */
export const accent = 'var(--projections-color-accent, #0969da)'

/**
 * The edge of a pane: a CSS `border` shorthand (1px wide, or none) and a `border-radius`; with `between` (a 1px `border`
 * shorthand), left and right panes in side by side meet at that rule, drawn on the after pane's left, with no gutter.
 */
export interface PaneEdge {
  border: string
  radius: string
  between?: string
}

/** The space between left and right panes with this edge: none but its rule (`between`), or the gutter. */
export const columnGapOf = (edge: PaneEdge) => (edge.between ? paneGeometry.ruleGap : paneGeometry.columnGap)

/**
 * The space between stacked panes with this edge, and the gutter beside them: panes that meet at a rule (`between`)
 * meet at it stacked too, the after pane's top, full width and with no gutter (the connector runs over the panes' own
 * stage inset); separate cards keep the row gap and the connector gutter.
 */
export const stackedGapsOf = (edge: PaneEdge) =>
  edge.between ? {rowGap: paneGeometry.ruleGap, gutter: 0} : {rowGap: paneGeometry.rowGap, gutter: paneGeometry.gutter}

/**
 * A pane of side by side or swipe: one card around its label band and its frame. Its edge is a border, drawn inside
 * its box like every edge the stage draws, and it clips band and frame to its corners, so band and frame share one
 * continuous outline whose sides can't drift apart.
 */
const paneCard = (edge: PaneEdge): CSSProperties => ({
  boxSizing: 'border-box',
  // Each side apart, so a pane can draw the rule between panes on one side without mixing a shorthand with it.
  borderBlockStart: edge.border,
  borderInlineEnd: edge.border,
  borderBlockEnd: edge.border,
  borderInlineStart: edge.border,
  borderRadius: edge.radius,
  overflow: 'clip',
})

/**
 * How far a pane's frame extends past its start and end edges, for a stage that bleeds `bleed` CSS px past its own
 * (see `ProjectionStageProps.bleed`): every frame on both sides, except where left and right panes meet.
 */
export function paneBleed(mode: ComparisonMode, stacked: boolean, side: Side | 'main', bleed: number): {start: number; end: number} {
  if (mode !== 'side-by-side' || stacked || side === 'main') return {start: bleed, end: bleed}
  return side === 'before' ? {start: bleed, end: 0} : {start: 0, end: bleed}
}

/** Whether this engine rounds lengths in CSS (`round()`); without it the panes share their space in fractions. */
const roundsLengths = typeof CSS !== 'undefined' && CSS.supports('width', 'round(down, 10.5px, 1px)')

/**
 * Two grid tracks sharing the grid's space less `gap`: the first a whole number of pixels, the second the rest. CSS
 * works it out in the same layout pass that sizes the grid, so the split never trails a resize by a render (a split
 * from a measured size did, and a stage that grew drew its panes twice, after its renderer had acknowledged painting).
 */
export const wholeHalves = (gap: number) =>
  roundsLengths ? `round(down, calc((100% - ${gap}px) / 2), 1px) minmax(0, 1fr)` : 'repeat(2, minmax(0, 1fr))'

/**
 * The stage body's layout for a mode: one section (animated or diff), side by side's grid of two cards (left and
 * right, or stacked beside the connector gutter), or swipe's two stacked layers clipped at the divider (`percent`).
 * When filling, every section passes the height on to its pane. With `bleed`, sections no longer clip their frames,
 * and swipe's layers clip at the divider but `bleed` past the stage's outer edges. Side by side's first pane takes a
 * whole number of pixels of what the two share and the second the rest (`wholeHalves`), so the second pane, its edge
 * and what floats over it start on a whole pixel even when that space is odd.
 */
export function stageLayout({
  mode,
  fill,
  stacked,
  percent,
  paneEdge,
  bleed = 0,
}: {
  mode: ComparisonMode
  fill: boolean
  stacked: boolean
  percent: string
  paneEdge: PaneEdge
  bleed?: number
}) {
  const spacing = stacked ? paneGeometry.rowGap : paneGeometry.columnGap
  const gap = paneEdge.between ? 0 : spacing
  const filled: CSSProperties = fill ? {display: 'flex', flexDirection: 'column', minHeight: 0} : {}
  const layer: CSSProperties = {position: 'relative', gridArea: '1 / 1', minWidth: 0, ...filled}
  const paneStyle: CSSProperties = fill
    ? {position: 'relative', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column'}
    : {position: 'relative', minWidth: 0}
  const sectionStyle = (side: Side): CSSProperties => {
    if (mode === 'swipe') {
      return {
        ...layer,
        ...paneCard(paneEdge),
        ...(bleed > 0 ? {overflow: 'visible'} : {}),
        ...(side === 'before'
          ? {zIndex: 1, clipPath: `inset(0 calc(100% - ${percent}) 0 ${-bleed}px)`}
          : {clipPath: `inset(0 ${-bleed}px 0 ${percent})`}),
      }
    }
    if (mode !== 'side-by-side') return {position: 'relative', minWidth: 0, ...filled}
    return {
      ...paneStyle,
      ...paneCard(paneEdge),
      ...(bleed > 0 ? {overflow: 'visible'} : {}),
      ...(side === 'after' && paneEdge.between ? meetingRule(paneEdge.between, stacked) : {}),
    }
  }
  const sectionClass = (side: Side) => {
    if (mode === 'swipe') return `ph-swipe-layer ph-swipe-${side}`
    return mode === 'side-by-side' ? 'ph-pane' : 'ph-single'
  }
  const fillBody: CSSProperties = fill
    ? {flex: '1 1 0', minHeight: 0, gridTemplateRows: mode === 'side-by-side' && stacked ? wholeHalves(gap) : 'minmax(0, 1fr)'}
    : {}
  // The body by mode: a swipe's layered grid, two panes' columns (or rows, stacked), else the one pane.
  const bodyStyles: Partial<Record<ComparisonMode, CSSProperties>> = {
    swipe: {
      '--ph-split': percent,
      position: 'relative',
      display: 'grid',
      minWidth: 0,
      isolation: 'isolate',
      overflow: bleed > 0 ? 'visible' : 'clip',
      ...fillBody,
    } as CSSProperties,
    'side-by-side': {
      position: 'relative',
      display: 'grid',
      minWidth: 0,
      gridTemplateColumns: stacked ? 'minmax(0, 1fr)' : wholeHalves(gap),
      gap,
      paddingInlineStart: stacked ? stackedGapsOf(paneEdge).gutter : 0,
      ...fillBody,
    },
  }
  const bodyStyle = bodyStyles[mode] ?? {position: 'relative', display: 'grid', minWidth: 0, ...fillBody}

  return {sectionStyle, sectionClass, bodyStyle}
}

/** Where two panes meet at a rule: on the after pane's inline start side by side; stacked, at its block start. */
function meetingRule(between: string, stacked: boolean): CSSProperties {
  return stacked ? {borderBlockStart: between} : {borderInlineStart: between}
}

/** The stage body's class by mode: a swipe, two panes, or else the one pane. */
export function stageBodyClass(mode: ComparisonMode): string {
  if (mode === 'swipe') return 'ph-swipe'
  return mode === 'side-by-side' ? 'ph-panes' : 'ph-single-stage'
}

/** Which way the connector between two panes runs: vertical when stacked, else horizontal; none without one. */
export function connectorAxis(connector: {vertical: boolean} | undefined | null): 'vertical' | 'horizontal' | 'none' {
  if (!connector) return 'none'
  return connector.vertical ? 'vertical' : 'horizontal'
}
