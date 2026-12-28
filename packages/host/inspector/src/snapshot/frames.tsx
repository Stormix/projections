// How the snapshot page frames the stage, the legend and the summary bar (`SnapshotSettings.frame`).

import {useLayoutEffect, useRef, type CSSProperties, type ReactNode} from 'react'
import {ProjectionLegend, ProjectionStage, twoPaneMode, type ProjectionController} from '@githubnext/projections-host'
import {ScopedRoot} from '@githubnext/projections-host/ui/components'
import {SummaryBar} from '@githubnext/projections-host/ui'
import type {SnapshotSettings} from './settings.js'
import {useNaturalWidth, usePairedHeight, useRequestedWidth, useSummaryWidth} from './frame-measures.js'

export interface SnapshotFrameProps {
  projection: ProjectionController
  settings: SnapshotSettings
  comparing: boolean
  failure: string | undefined
  labels: {before: ReactNode; after: ReactNode} | undefined
}

/** A hairline in the theme's quiet rule colour: the card's edge and the rules between its sections. */
const hairline = '1px solid var(--projections-color-border)'

/**
 * The snapshot page in its frame: `card`, one rounded card with a hairline edge on no background (or the matte),
 * the stage on top, then the legend and the summary bar, each ruled off by a hairline and drawn flat inside it;
 * `none`, the stage alone, edge to edge; `page`, the Inspector's look: the stage edge to edge, then the legend and the
 * summary bar as bands below it. A hugging card or bare stage (`hug`) gives its stage the height the renderer asks for
 * (with two panes, what both need in their arrangement: `pairedHeight`), and at least `tall`, at most the page's, so the
 * card ends where the content's stage padding does; one that fills (`fill`) is as tall as the page, whatever its
 * content asks for. Either way it marks the height and widths its content asks for (`data-requested-height`,
 * `data-requested-width`, `data-natural-width`) and the page width its summary bar takes on one line
 * (`data-summary-width`) and wraps to (`data-summary-least`). Its summary bar, drawn for the static medium
 * (`ProjectionOptions.medium`), wraps rather than hide figures behind "…", and has nothing to press.
 */
export function SnapshotFrame({projection, settings, comparing, failure, labels}: SnapshotFrameProps) {
  const {frame} = settings
  const stageBox = useRef<HTMLDivElement>(null)
  const hugging = Boolean(settings.hug && frame !== 'page')
  const paired = usePairedHeight(stageBox, projection, hugging && comparing && twoPaneMode(projection.mode))
  const wide = useRequestedWidth(stageBox, projection, hugging, comparing)
  const natural = useNaturalWidth(stageBox, projection, hugging, comparing)
  const summary = useSummaryWidth(stageBox, hugging && frame === 'card')
  // The page's own background shows outside the card's corners: none, so they are transparent, or the matte.
  useLayoutEffect(() => {
    if (frame !== 'card') return undefined
    const root = document.documentElement
    root.style.background = settings.matte ?? 'transparent'
    return () => {
      root.style.background = ''
    }
  }, [frame, settings.matte])
  const main: CSSProperties = {
    ...projection.themeStyle,
    boxSizing: 'border-box',
    height: '100vb',
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    color: 'var(--projections-color-fg)',
    fontFamily: 'var(--projections-font-family)',
  }
  const alert = failure ? (
    <p role="alert" style={{margin: 0, padding: 12}}>
      {failure}
    </p>
  ) : undefined
  // Its panes are labelled as the Inspector's are: a chip over each pane's top corner.
  const stage = (legend: boolean) => (
    <ProjectionStage
      projection={projection}
      fill
      legend={legend}
      paneLabels="chips"
      // A snapshot is captured only once every pane has painted without a failure, so no status shows in it; a renderer
      // contract diagnostic isn't drawn into the image either.
      renderStatus={null}
      {...(labels ? {labels} : {})}
    />
  )
  const mode = comparing ? projection.mode : 'extraction'

  const twoPanes = comparing && twoPaneMode(projection.mode)
  // Two panes in a card keep their own cards, set in from the card's edge.
  const inset = frame === 'card' && twoPanes ? 12 : 0
  const asked = twoPanes ? paired : projection.panes.main.height
  const hugged = settings.hug ? asked : undefined
  // At least `tall`, once the renderer has asked: `--png` gives a stage the content's own height when it asked for less.
  const height = hugged === undefined || settings.tall === undefined ? hugged : Math.max(hugged, settings.tall)
  // A box that fills the page grows into it, its stage taking the rest; one that hugs ends where its content does.
  const grow = hugged === undefined || settings.fill ? 1 : '0 1 auto'
  // The height and widths the renderers ask for, so a capture can tell when the page cuts their content off, and how
  // wide a hugging image is.
  const measuredStage = (
    <div
      ref={stageBox}
      data-snapshot-stage=""
      data-requested-height={height}
      data-requested-width={wide}
      data-natural-width={natural}
      data-summary-width={summary?.width}
      data-summary-least={summary?.least}
      style={{
        flex: grow,
        minHeight: settings.fill ? (settings.tall ?? 0) : 0,
        padding: inset,
        ...(height === undefined || settings.fill ? {} : {height}),
      }}
    >
      {stage(false)}
    </div>
  )

  if (frame === 'none') {
    return (
      <ScopedRoot colorMode={settings.theme} className="pi pi-snapshot">
        <main id="snapshot" data-mode={mode} data-frame="none" style={{...main, background: 'var(--projections-color-bg)'}}>
          {alert ??
            (settings.hug ? (
              <div data-snapshot-box="" style={{flex: grow, minHeight: 0, display: 'flex', flexDirection: 'column'}}>
                {measuredStage}
              </div>
            ) : (
              <div style={{flex: 1, minHeight: 0}}>{stage(false)}</div>
            ))}
        </main>
      </ScopedRoot>
    )
  }

  if (frame === 'page') {
    return (
      <ScopedRoot colorMode={settings.theme} className="pi pi-snapshot">
        <main id="snapshot" data-mode={mode} data-frame="page" style={{...main, background: 'var(--projections-color-bg)'}}>
          {alert ?? (
            <>
              <div style={{flex: 1, minHeight: 0}}>{stage(true)}</div>
              {/* The summary bar, as every view has it: totals per kind, and a comparison's changes. */}
              <SummaryBar projection={projection} />
            </>
          )}
        </main>
      </ScopedRoot>
    )
  }

  return (
    <ScopedRoot colorMode={settings.theme} className="pi pi-snapshot" style={{background: 'transparent'}}>
      {/* A pixel of the image's room (`room`), so the card's anti-aliased edge is never cut by the image's. */}
      <main id="snapshot" data-mode={mode} data-frame="card" style={{...main, padding: settings.room ?? 1}}>
        <div
          className="pi-snapshot-card"
          data-snapshot-box=""
          style={{
            flex: grow,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            boxSizing: 'border-box',
            border: hairline,
            borderRadius: 'var(--projections-radius-lg)',
            overflow: 'clip',
            background: 'var(--projections-color-surface-raised)',
          }}
        >
          {alert ?? (
            <>
              {measuredStage}
              <ProjectionLegend
                projection={projection}
                style={{flexShrink: 0, paddingBlock: '8px', paddingInline: '10px', borderBlockStart: hairline, background: 'transparent'}}
              />
              <div style={{flexShrink: 0, borderBlockStart: hairline, paddingBlock: '2px', paddingInline: '4px'}}>
                {/* The snapshot's static medium wraps the bar rather than hide figures in a "…" an image can't open. */}
                <SummaryBar
                  projection={projection}
                  className="pj:h-6 pj:border-0 pj:bg-transparent pj:[--pj-summary-surface:var(--pj-surface-raised)] pj:px-0.5"
                />
              </div>
            </>
          )}
        </div>
      </main>
    </ScopedRoot>
  )
}
