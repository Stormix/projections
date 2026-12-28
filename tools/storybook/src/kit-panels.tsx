// The renderer kit's components drawn as a renderer frame draws them, in the default theme light and dark, for the
// "Renderer kit" stories.
import type {CSSProperties, ReactNode} from 'react'
import {hostTheme, themeStyle} from '@githubnext/projections-host'
import kitStyles from '@githubnext/projections-renderer-kit/react.css?inline'
import {ContentView, HeldPane} from '@githubnext/projections-renderer-kit/react'
import {ScopedStyles} from './scoped-styles.js'

/** Where a story's components are drawn: the diff, or one held pane of side by side. */
export type KitView = 'diff' | 'before' | 'after'

const viewTitles: Record<KitView, string> = {diff: 'Diff', before: 'Before pane', after: 'After pane'}
const modes = ['light', 'dark'] as const

const panels: CSSProperties = {display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(22rem, 1fr))', gap: '16px', padding: '16px'}
const heading: CSSProperties = {margin: '0', paddingBlock: '12px 0', paddingInline: '12px', font: '600 13px/20px system-ui, sans-serif'}

/**
 * `render` in each of `views`, in the kit's root (`pk`, a comparison, on its stage) as `mountRenderer` creates it, with
 * the default theme's tokens light and dark side by side, and the kit's stylesheet in the document only while shown.
 */
export function KitPanels({views, render}: {views: readonly KitView[]; render: (view: KitView) => ReactNode}) {
  return (
    <ScopedStyles css={kitStyles} marker="kit-styles">
      <div style={panels}>
        {modes.map(mode => (
          <section key={mode} style={{...(themeStyle(hostTheme(mode)) as CSSProperties), colorScheme: mode}} data-kit-panel={mode}>
            {views.map(view => (
              <div key={view} className="pk" data-mode="comparison" data-color-mode={mode}>
                <h2 style={{...heading, color: 'var(--projections-color-fg)'}}>
                  {viewTitles[view]}, {mode}
                </h2>
                <HeldPane value={view === 'diff' ? undefined : view}>
                  <ContentView>{render(view)}</ContentView>
                </HeldPane>
              </div>
            ))}
          </section>
        ))}
      </div>
    </ScopedStyles>
  )
}
