import {useLayoutEffect, useRef, useState, type RefObject} from 'react'
import {changedValue} from '@githubnext/projections-renderer-sdk/presentation'
import {showsAfter} from '@githubnext/projections-renderer-sdk/crossover'
import {transitionArrow} from '../../diff-card/transition.js'
import {placeMetrics, type MetricSlot} from '../../card-metrics.js'
import {CardIconGlyph} from './card-icon.js'
import {valueSwap} from './revision-mix.js'
import type {CardLinesLayout} from './card-lines.js'

/** Describe exactly the numbers on the card, including transitions the field list leaves out. */
export function metricWords({slots}: CardLinesLayout['metrics'], diff: boolean, local: number): string {
  return slots
    .map(({was, now, changed, unit}) => {
      if (diff && changed) return `, ${was ?? 'absent'} to ${now ?? 'absent'} ${unit}`
      const value = changed && !showsAfter(local) ? was : now
      const displayed = changed ? value : (now ?? was)
      return displayed === undefined ? '' : `, ${displayed} ${unit}`
    })
    .join('')
}

/**
 * Each slot's widest text as drawn (`getComputedTextLength`, its value or transition with its unit, in card units),
 * measured before paint and again whenever a text's drawn size changes (a font loads, or the environment changes the
 * type); none outside a browser, where `placeMetrics` uses the estimate.
 * Every value a slot can show is drawn at every progress (a change crossfades), so the widest is measurable now.
 */
function useMeasuredWidths(
  slots: readonly MetricSlot[],
  diff: boolean,
): {
  refs: RefObject<(SVGGElement | null)[]>
  widths: readonly (number | undefined)[]
} {
  const refs = useRef<(SVGGElement | null)[]>([])
  const [widths, setWidths] = useState<readonly (number | undefined)[]>([])
  const count = slots.length
  // What the slots draw (each slot's key names its field, unit and icon, so a new key is a new group of texts): they
  // are a new array on every render, so they are measured again only when this changes.
  const drawn = JSON.stringify([diff, slots.map(({key, was, now, changed}) => [key, was, now, changed])])
  useLayoutEffect(() => {
    const measure = () => {
      const next = Array.from({length: count}, (_, index) => {
        const texts = [...(refs.current[index]?.querySelectorAll('text') ?? [])]
        return texts.length ? Math.max(...texts.map(text => text.getComputedTextLength())) : undefined
      })
      setWidths(known => (next.every((width, index) => width === known[index]) && next.length === known.length ? known : next))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    // Moving a text doesn't resize it, so placing the slots never measures them again.
    const observer = new ResizeObserver(measure)
    for (const group of refs.current.slice(0, count)) for (const text of group?.querySelectorAll('text') ?? []) observer.observe(text)
    return () => observer.disconnect()
  }, [drawn, count])
  return {refs, widths}
}

/**
 * The card's header metrics, each ending at its slot's right edge, the last at the card's right text inset (see
 * `placeMetrics`): the unit and icon hold still as the value changes with the card's own step, one value giving
 * way to the other (`valueSwap`), never drawn over it.
 */
export function HeaderMetrics({text, diff, local}: {text: CardLinesLayout; diff: boolean; local: number}) {
  const {metrics, textRight, kindY} = text
  const {refs, widths} = useMeasuredWidths(metrics.slots, diff)
  const placed = placeMetrics(metrics.slots, textRight + metrics.reserve, widths)
  return placed.map(({slot: {key, was, now, unit, glyph, changed, neutral}, textRight: x, glyphX}, index) => {
    const both = was !== undefined && now !== undefined
    const changing = changed && diff
    const fade = now === undefined ? 1 - local : local
    const suffix = ` ${unit}`
    const inStep = local > 0 && local < 1
    return (
      <g
        key={key}
        ref={group => {
          refs.current[index] = group
        }}
        data-card-metric={unit}
        opacity={changed && !diff && !both ? fade : 1}
      >
        {glyph && <CardIconGlyph name={glyph} x={glyphX} baseline={kindY} />}
        {changed && both && !diff ? (
          <>
            {/* Each value gives way to the other. While the step plays, each ends where its unit starts (a hidden copy
             holds the unit's room) and the unit is drawn once, holding still; at Before and After each carries its
             unit, as an unchanged slot draws it. Every text stays drawn, so the slot measures its widest. */}
            {[was, now].map((value, side) => (
              <text
                key={side ? 'after' : 'before'}
                className="node-detail"
                x={x}
                y={kindY}
                textAnchor="end"
                opacity={valueSwap(local)[side]}
              >
                {value}
                {inStep ? <tspan visibility="hidden">{suffix}</tspan> : suffix}
              </text>
            ))}
            {inStep && (
              <text className="node-detail" x={x} y={kindY} textAnchor="end">
                {unit}
              </text>
            )}
          </>
        ) : (
          <text className="node-detail" x={x} y={kindY} textAnchor="end">
            {changing && was !== undefined && <tspan {...(neutral ? {} : {className: 'pk-svg-was', ...changedValue})}>{was}</tspan>}
            {changing && both && <tspan className="pk-svg-arrow">{transitionArrow}</tspan>}
            {changing && now !== undefined && <tspan {...(neutral ? {} : {className: 'pk-svg-now', ...changedValue})}>{now}</tspan>}
            {!changing && (now ?? was)}
            {suffix}
          </text>
        )}
      </g>
    )
  })
}
