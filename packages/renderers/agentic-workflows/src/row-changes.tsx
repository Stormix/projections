// What changed in a matrix row whose capability cells show none of it, listed beside its status.
import {ValueChange, ValueList, type ValueItem} from '@githubnext/projections-renderer-kit/react'
import {plainProse} from '@githubnext/projections-renderer-kit'
import type {Entry, WorkflowItem} from './model.js'
import {facts, lockText} from './facts.js'
import {sentence, warningChanges, type WarningChange} from './warnings.js'
import {WarningText} from './warning-text.js'
import {NamedChange} from './named-change.js'
import {proseItem} from './card.js'

/** A section's entry that changed, as an item of a list of changes: one changed in place reads old → new. */
function listedItem(entry: Entry): ValueItem {
  if (entry.named) return {key: entry.key, label: <NamedChange {...entry.named} />}
  if (entry.mark === 'modified' && entry.was !== undefined) {
    return {key: entry.key, label: <ValueChange variant="text" before={plainProse(entry.was)} after={plainProse(entry.text)} />}
  }
  return {key: entry.key, label: plainProse(entry.text), change: entry.mark}
}

/**
 * A warning a change gained or resolved, as an item of a list of changes; one that still applies with a fact changed (a
 * newer release) reads with that fact old → new, like an engine that changed.
 */
function warningItem({warning, change, was}: WarningChange): ValueItem[] {
  if (change === 'unchanged') return []
  if (change === 'modified') {
    return [
      {
        key: `warning~${warning.key}`,
        label: (
          <>
            Warning: <WarningText warning={warning} was={was} />
          </>
        ),
      },
    ]
  }
  const sign = change === 'added' ? '+' : '-'
  return [{key: `warning${sign}${warning.key}`, label: `Warning: ${sentence(warning)}`, change}]
}

/**
 * Diff mode: what changed in a modified workflow whose capability cells show none of it, beside its status: its engine,
 * strict mode and lock file's state, then each section's entries that arrived, left or changed in place (an allowed
 * label added), as text.
 */
export function RowChanges({item}: {item: WorkflowItem}) {
  const [was, now] = [facts(item.before), facts(item.after)]
  const entries = item.sections.flatMap(section => section.entries.filter(entry => entry.mark !== 'unchanged'))
  const strict = (on: boolean) => (on ? 'strict mode on' : 'strict mode off')
  // Its engine and model, strict mode and lock file, each that changed, then its sections' entries.
  const changedFacts: ValueItem[] = [
    ...(was.engine !== now.engine
      ? [{key: 'engine', label: <ValueChange variant="text" before={plainProse(was.engine)} after={plainProse(now.engine)} />}]
      : []),
    ...(was.strict !== now.strict
      ? [{key: 'strict', label: <ValueChange variant="text" before={strict(was.strict)} after={strict(now.strict)} />}]
      : []),
    ...(was.lock !== now.lock && was.lock !== undefined && now.lock !== undefined
      ? [{key: 'lock', label: <ValueChange variant="text" before={lockText(was.lock)} after={lockText(now.lock)} />}]
      : []),
  ]
  const listed = entries.filter(entry => !entry.prose).map(listedItem)
  // Then the extractor's warnings it gained, changed and resolved.
  const warnings = warningChanges(item.before, item.after).flatMap(warningItem)
  // Prose a person wrote, as passages: a reworded one a word diff of its two wordings.
  const passages = entries.filter(entry => entry.prose).map(entry => proseItem(entry, 'diff'))
  const lists = (
    [
      ['stack', [...changedFacts, ...listed, ...warnings]],
      ['lines', passages],
    ] as const
  ).filter(([, items]) => items.length > 0)
  if (!lists.length) return null
  return (
    <>
      {lists.map(([layout, items]) => (
        <ValueList key={layout} className="aw-matrix-changes" items={items} label="What changed" layout={layout} />
      ))}
    </>
  )
}
