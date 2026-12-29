import type {ViewScope} from '@githubnext/projections-renderer-sdk/presentation'
import type {ProjectionController} from '../projection.js'
import {scopeChoice} from '../view-model.js'
import {SegmentedControl, SegmentedControlItem} from './components/segmented-control.js'
import {cn} from './lib/utils.js'
import {useHostMessages} from './messages.js'

/**
 * The "Scope" radio group (arrow keys select): Changes and All, their counts in the tooltip ("… (4)"), and Noise while
 * it is the scope (chosen from Settings or the summary bar). When the Changes scope hides nothing, a note says so
 * instead ("Changes · nothing hidden"), in the same room. Hidden unless comparing.
 */
export function ScopeSwitch({projection: p}: {projection: ProjectionController}) {
  const words = useHostMessages()
  if (!p.comparing) return null
  // Every item is a change or gives one context: Changes and All show the same, so there is nothing to switch.
  const {nothingHidden, noteTitle, options} = scopeChoice(p)
  // Both forms share one cell, the other one invisible, so the slot keeps its width when the form changes.
  const form = (shown: boolean) => cn('pj:col-start-1 pj:row-start-1', !shown && 'pj:invisible')
  return (
    <span className="ph-scope-slot pj:inline-grid pj:shrink-0 pj:items-center pj:justify-items-start">
      <span
        className={cn(
          'ph-scope ph-scope-note pj:inline-flex pj:h-8 pj:shrink-0 pj:items-center pj:gap-1.5 pj:px-2 pj:text-sm pj:text-muted-foreground',
          form(nothingHidden),
        )}
        title={noteTitle}
        data-scope="none"
        aria-hidden={!nothingHidden || undefined}
      >
        <span className="pj:font-medium pj:text-foreground">{words['scope.changes']}</span>
        <span aria-hidden="true">·</span>
        <span>{words['scope.nothing-hidden']}</span>
      </span>
      <SegmentedControl
        aria-label={words['scope.label']}
        aria-hidden={nothingHidden || undefined}
        value={p.scope}
        onValueChange={value => p.setScope(value as ViewScope)}
        className={cn('ph-scope pj:shrink-0', form(!nothingHidden))}
      >
        {options.map(({scope, label, title}) => (
          <SegmentedControlItem key={scope} value={scope} data-scope={scope} title={title} className="pj:px-2">
            <span className="ph-scope-label">{label}</span>
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </span>
  )
}
