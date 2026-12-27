import {classifyChange, isChanged, isDrawn, type IconName} from '@githubnext/projections-renderer-kit'
import {EntityCard, Icon, Prose, ValueChange, ValueList, type ValueItem} from '@githubnext/projections-renderer-kit/react'
import type {ReactNode} from 'react'
import {dataOf} from './sections.js'
import {asText, facts, lockText} from './facts.js'
import {warningChanges} from './warnings.js'
import {WarningText} from './warning-text.js'
import {NamedChange} from './named-change.js'
import type {Direction, Entry, Section, Side, WorkflowItem} from './model.js'
import type {Frame} from './frame.js'
import {inlineChange} from './constants.js'

/** The icon beside a finding's direction: a warning for a wider workflow, information for a narrower one. */
const directionIcons: Record<Direction, IconName> = {widened: 'warning', narrowed: 'info', changed: 'changed'}

/** Sections every card shows, even empty: what a reviewer always asks of an agent. */
const always = new Set(['triggers', 'network', 'outputs'])

const directionWords: Record<Direction, string> = {widened: 'Widened', narrowed: 'Narrowed', changed: 'Changed'}

/**
 * A section's direction labels: words with an icon, never color alone, while the change is emphasized. They sit over
 * the end of the section's title line, out of the flow, so they never move anything.
 */
function Directions({directions, strength}: {directions: readonly Direction[]; strength: number}) {
  if (!directions.length || !isDrawn(strength)) return null
  return (
    <span className="aw-directions">
      {directions.map(direction => (
        <span
          key={direction}
          className="aw-direction"
          data-direction={direction}
          {...(direction === 'widened' ? {'data-change-hue': 'modified'} : {})}
          style={{opacity: Math.min(1, strength)}}
        >
          <Icon name={directionIcons[direction]} className="aw-icon" />
          {directionWords[direction]}
        </span>
      ))}
    </span>
  )
}

/** An entry's text as one run, so its words and code spans wrap together. */
const Words = ({children}: {children: string}) => (
  <span className="aw-words">
    <Prose>{children}</Prose>
  </span>
)

/**
 * An entry as lines of a section's list. In the diff, arriving or leaving entries take their sign and hue, and one
 * changed in place reads old → new: the same text at every emphasis, whose hue follows it. A side-by-side pane draws its
 * own revision's entries, each in its change's hue (one changed in place in the modified hue), with no signs and
 * nothing struck: the kit's `ValueList` draws a held pane so. A named value (`lock.compiler`) reads as its name once
 * and its value old → new.
 */
function items(entry: Entry, side: Side): ValueItem[] {
  if (side === 'diff' && entry.named) return [{key: entry.key, label: <NamedChange {...entry.named} />}]
  if (side === 'diff' && entry.mark === 'modified' && entry.was !== undefined) {
    // Too long to read as old → new on one line: the old entry leaves and the new one arrives, a line each.
    if (entry.was.length + entry.text.length > inlineChange) {
      return [
        {key: `${entry.key}|was`, label: <Words>{entry.was}</Words>, change: 'removed'},
        {key: entry.key, label: <Words>{entry.text}</Words>, change: 'added'},
      ]
    }
    return [{key: entry.key, label: <Words>{entry.text}</Words>, was: <Words>{entry.was}</Words>, change: 'modified'}]
  }
  return [{key: entry.key, label: <Words>{entry.text}</Words>, change: entry.mark}]
}

/** A prose entry as a line of a `layout="lines"` list: in the diff, one reworded in place is a word diff of its two wordings. */
export function proseItem(entry: Entry, side: Side): ValueItem {
  if (side === 'diff' && entry.mark === 'modified' && entry.was !== undefined) {
    return {key: entry.key, label: entry.text, was: entry.was, change: 'modified'}
  }
  return {key: entry.key, label: entry.text, change: entry.mark}
}

function SectionRow({section, strength, frame}: {section: Section; strength: number; frame: Frame}) {
  // What a section shows depends only on the revisions drawn, never on emphasis or the comparator.
  const shown = section.entries
  if (!shown.length && !always.has(section.spec.id)) return null
  // Prose a person wrote (a description) reads as passages, after the section's other entries.
  const listed = shown.filter(entry => !entry.prose)
  const passages = shown.filter(entry => entry.prose)
  return (
    <div className="aw-section" data-section={section.spec.id}>
      <dt className="aw-section-title">
        <Icon name={section.spec.icon} className="aw-icon aw-muted" />
        <span>{section.spec.title}</span>
        <Directions directions={section.directions} strength={strength} />
      </dt>
      <dd className="aw-section-body">
        {listed.length > 0 && (
          <ValueList items={listed.flatMap(entry => items(entry, frame.side))} label={section.spec.title} layout="stack" />
        )}
        {passages.length > 0 && (
          <ValueList items={passages.map(entry => proseItem(entry, frame.side))} label={section.spec.title} layout="lines" />
        )}
        {!shown.length && <span className="aw-muted">{section.spec.empty}</span>}
      </dd>
    </div>
  )
}

/** One fact of the meta line: in the diff, a fact that changed reads old → new. */
function Fact({was, now}: {was: ReactNode; now: ReactNode}) {
  return was === undefined ? <>{now}</> : <ValueChange variant="text" before={was} after={now} />
}

/**
 * The engine and model, the lock file's state and strict mode, as one muted line. The diff reads both revisions of a
 * workflow on both sides, so an engine, strict mode or lock state that changes reads old → new.
 */
function Meta({item, diff}: {item: WorkflowItem; diff: boolean}) {
  const now = facts(item.entity)
  const was = diff && item.before && item.after ? facts(item.before) : undefined
  const strictWords = (strict: boolean) => (strict ? 'strict mode on' : 'strict mode off')
  const lock = (status: string | undefined) =>
    status === undefined ? undefined : (
      <span className="aw-lock" data-lock={status}>
        {status !== 'current' && <Icon name="warning" className="aw-icon" />}
        <span className="pk-label">{lockText(status)}</span>
      </span>
    )
  return (
    <p className="aw-meta">
      <span>
        <Fact was={was && was.engine !== now.engine ? <Prose>{was.engine}</Prose> : undefined} now={<Prose>{now.engine}</Prose>} />
      </span>
      {was && was.strict !== now.strict ? (
        <Fact was={strictWords(was.strict)} now={strictWords(now.strict)} />
      ) : (
        !now.strict && <span>{strictWords(false)}</span>
      )}
      {was && was.lock !== now.lock && was.lock !== undefined && now.lock !== undefined ? (
        <Fact was={lock(was.lock)} now={lock(now.lock)} />
      ) : (
        lock(now.lock)
      )}
    </p>
  )
}

/**
 * The extractor's warnings about the presented revision: a stale lock file, unknown or renamed fields. The diff also
 * lists, in words, those the change resolved, which the after revision no longer has, and draws one that still applies
 * with a fact changed (a newer compiler's release) with that fact old → new.
 */
function Notes({item, diff}: {item: WorkflowItem; diff: boolean}) {
  const warnings = warningChanges(diff && item.before && item.after ? item.before : undefined, item.entity)
  if (!warnings.length) return null
  return (
    <ul className="aw-notes" aria-label="Warnings">
      {warnings.map(({warning, change, was}) =>
        change === 'removed' ? (
          <li key={`resolved:${warning.key}`} className="aw-note" data-resolved="">
            <Icon name="info" className="aw-icon" />
            <span>
              Resolved: <WarningText warning={warning} />
            </span>
          </li>
        ) : (
          <li key={warning.key} className="aw-note">
            <Icon name="warning" className="aw-icon" />
            <span>
              <WarningText warning={warning} was={was} />
            </span>
          </li>
        ),
      )}
    </ul>
  )
}

/** One workflow: its name, engine and lock, then a row per section, and its warnings. */
export function WorkflowCard({item, frame}: {item: WorkflowItem; frame: Frame}) {
  const strength = frame.strength(item.row)
  const data = dataOf(item.entity)
  const name = typeof data.name === 'string' ? data.name : undefined
  const changed = frame.comparing && isChanged(item.row)
  const mark = frame.side === 'diff' && changed ? classifyChange(item.row) : undefined
  return (
    <EntityCard
      id={item.row.id}
      label={name ?? <code className="pk-code">{item.entity.label}</code>}
      identifier={asText(data.path ?? item.entity.label)}
      selected={frame.props.selectedId === item.row.id}
      onSelect={frame.props.onSelect}
      {...(frame.comparing ? {change: item.row, emphasis: strength} : {})}
      {...(mark ? {mark} : {})}
    >
      <Meta item={item} diff={frame.side === 'diff'} />
      <dl className="aw-sections">
        {item.sections.map(section => (
          <SectionRow key={section.spec.id} section={section} strength={changed ? strength : 0} frame={frame} />
        ))}
      </dl>
      <Notes item={item} diff={frame.side === 'diff'} />
    </EntityCard>
  )
}
