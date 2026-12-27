// A pill's status as a tab hanging off its bottom edge at its left, or flush with a pill no wider than it.
import {useLayoutEffect, useRef} from 'react'
import {variedBeyond} from '@githubnext/projections-renderer-sdk/presentation'
import {classifyChange, statusLine, statusParts} from '../emphasis.js'
import {useKitMessages} from './messages.js'
import type {StatusChange} from '../svg-status.js'
import {Icon} from './icons.js'
import {VariedMarker} from './components.js'
import {surfaceMark} from '../surfaces.js'
import {isDrawn} from '../policy/emphasis.js'
import {pixelTolerance} from '../constants.js'

/**
 * A pill's or chip's status as a tab hanging off its bottom edge: one icon and
 * one string (`statusLine`), filled and edged in the status hue, joined to the pill and
 * rounded on its free corners. Render it inside the pill (positioned:
 * `position: relative` or otherwise), which keeps its single-line box; the
 * pill's container reserves `--pk-tab-height` below every pill, so nothing
 * moves when status appears, but an unchanged pill draws nothing there. The
 * tab joins the pill at its left, its left side on the pill's left border and
 * the pill's bottom-left corner squared; the pill's content is centred. Where
 * the pill is too narrow to keep its bottom-right corner radius clear of the
 * tab, the tab spans the pill's full width, its sides on the pill's borders,
 * and both the pill's bottom corners are squared, so pill and tab read as one
 * shape. The squared corners and the hidden bottom edge follow the pill's
 * `--emphasis`, so they fade with the tab; the pill's corners are expected to
 * be `--projections-radius`. A pill must
 * be at least as wide as its tab: `measure` draws the tab at full strength
 * and its natural width, for measuring the room a pill needs (the wider of its
 * content and `.pk-status-tab`). It fades with `emphasis` and is absent at 0.
 * The pill's accessible name carries the status, so the tab is hidden from
 * assistive technology.
 */
export function StatusTab({change, emphasis, measure = false}: {change: StatusChange; emphasis: number; measure?: boolean}) {
  const shown = measure ? 1 : emphasis
  const messages = useKitMessages()
  const line = isDrawn(shown) ? statusLine(statusParts(change, messages), messages) : undefined
  const varied = variedBeyond(change)
  const room = useRef<HTMLSpanElement>(null)
  const drawn = `${line?.label ?? ''}${varied ? ' varied' : ''}`
  useLayoutEffect(() => {
    const element = room.current
    if (!element || measure) return undefined
    const update = () => {
      element.removeAttribute('data-flush')
      const tab = element.firstElementChild
      if (!(tab instanceof HTMLElement)) return
      const pill = element.parentElement
      if (!pill) return
      // Layout widths, unscaled by a zoomed or fitted drawing, at the tab's natural width, and the pill's corner as
      // drawn (its top corner, which the tab never squares; a radius larger than half its height draws as half).
      const radius = Math.min(Number.parseFloat(getComputedStyle(pill).borderTopRightRadius) || 0, pill.offsetHeight / 2)
      // The tab starts on the pill's left border, so only the right corner needs clearing.
      if (tab.offsetWidth + radius > pill.offsetWidth + pixelTolerance) element.setAttribute('data-flush', '')
    }
    update()
    if (typeof ResizeObserver === 'undefined') return undefined
    // The pill resizes with its slot, and the tab with its font; a flush tab is stretched, so its parts are observed
    // for their natural widths.
    const observer = new ResizeObserver(update)
    observer.observe(element)
    const tab = element.firstElementChild
    if (tab) for (const box of [tab, ...tab.children]) observer.observe(box)
    return () => observer.disconnect()
  }, [drawn, measure])
  return (
    <span className="pk-status-tab-room" aria-hidden="true" ref={room} {...surfaceMark('status')}>
      {line && (
        <span className="pk-status-tab pk-region" data-change={classifyChange(change)} style={{opacity: Math.min(1, shown)}}>
          <span className={`pk-status-part ${line.status}`} data-change-status={line.status}>
            <Icon name={line.icon} />
            <span className="pk-label">{line.label}</span>
          </span>
          {varied && <VariedMarker />}
        </span>
      )}
    </span>
  )
}
