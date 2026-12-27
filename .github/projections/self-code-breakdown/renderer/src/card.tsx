import type {ReactNode} from 'react'
import {tokenVar} from '@githubnext/projections-sdk/renderer'
import {fieldLines, type ComparisonModel, type FieldLine} from '@githubnext/projections-sdk/kit'
import {EntityCard, Fact, Facts, Group, Swatch, useDrawnItem, ValueChange, ValueText} from '@githubnext/projections-sdk/kit/react'
import {OTHER_KIND_WORDS, OTHER_NOTE_KINDS, SEGMENTS, type Segment} from './constants.js'
import {breakdownOf, drawnChanged, lines, percent, type Breakdown} from './data.js'
import {StackedBar} from './bar.js'
import {segmentColor} from './colors.js'

type Count = 'product' | 'test' | 'other' | 'proved' | 'mutationChecked' | 'propertyTested'

/** The verification levels a card names when either revision has some, with their words. */
const VERIFIED: readonly {key: Count & Segment['key']; words: string}[] = [
  {key: 'proved', words: 'proved by Verus'},
  {key: 'mutationChecked', words: 'mutation-checked'},
  {key: 'propertyTested', words: 'property-tested'},
]
/** Fields an area's card draws in its own words, or that only place it. */
const DRAWN = new Set([
  'product',
  'test',
  'other',
  'proved',
  'mutationChecked',
  'propertyTested',
  'languages',
  'path',
  'group',
  'otherKinds',
])

/** What an area's other lines mostly are: its largest kinds. */
function otherNote(b: Breakdown): string | undefined {
  const kinds = Object.entries(b.otherKinds).filter(([, count]) => count > 0)
  if (!kinds.length || !b.other) return undefined
  return kinds
    .toSorted(([a, x], [c, y]) => y - x || (a < c ? -1 : 1))
    .slice(0, OTHER_NOTE_KINDS)
    .map(([kind]) => OTHER_KIND_WORDS[kind] ?? kind)
    .join(', ')
}

/** A bar's name beside it, on the project's totals, where the two bars it draws need telling apart. */
const BarCaption = ({children}: {children: string}) => (
  <span className="cb-caption" aria-hidden="true">
    {children}
  </span>
)

const colors = new Map(SEGMENTS.map(entry => [entry.key, segmentColor(entry)]))
const swatch = (key: Segment['key']) => <Swatch category={key} color={colors.get(key) ?? tokenVar('color-border-emphasis')} />

/** What a card's body draws: a breakdown at each end and as it stands, and how it shows what changed. */
interface BodyProps {
  before: Breakdown
  after: Breakdown
  /** What the body shows of each count: its current value, or how it changed. */
  shows: Breakdown
  /** Changed values shown as changes, old and new (diff and held panes); else each as it stands. */
  showsChange: boolean
  /** Diff mode, where a drawn count changed: the Before bar drawn over the After one. */
  redrawn: boolean
  /** The two bars named Before and After beside them: the project's totals, where they lead the page. */
  captioned: boolean
  /**
   * Changes in their hues (`ValueChange`), as an area's are; or, for the project's totals, which are its areas' sum and
   * change only as they do, in words and the strike alone (`ValueText` `paint={false}`), no change hue of their own.
   */
  paint: boolean
  /** Other changed fields, by name, after the other lines' kinds: an area's. */
  rest?: readonly FieldLine[]
}

/** Kinds of other lines whose count differs between two breakdowns, in the order either names them. */
function changedKinds(before: Breakdown, after: Breakdown): string[] {
  const kinds = [...new Set([...Object.keys(before.otherKinds), ...Object.keys(after.otherKinds)])]
  return kinds.filter(kind => (before.otherKinds[kind] ?? 0) !== (after.otherKinds[kind] ?? 0))
}

/**
 * A card's body: the stacked bar of its product (by verification) and test lines, then its counts in a line, its
 * languages, and how much of its product code is proved or tested beyond examples. The languages follow the counts
 * rather than sit under the name, so a long list never pushes a card's bar below its neighbors' in a row. A changed
 * count shows its old and new value, and so do its languages, in their line, and any other changed field, by name (its
 * other lines' kinds), so a modified card always says what changed.
 */
function BreakdownBody({before, after, shows, showsChange, redrawn, captioned, paint, rest = []}: BodyProps) {
  const change = (was: string, now: string): ReactNode =>
    paint ? <ValueChange variant="text" layout="inline" before={was} after={now} /> : <ValueText paint={false} before={was} after={now} />
  const value = (key: Count): ReactNode =>
    showsChange && before[key] !== after[key] ? change(lines(before[key]), lines(after[key])) : lines(shows[key])
  // The line holds every level either revision has, so it never mounts partway through a step; animated mode names a
  // level only while the bar has some, so each endpoint reads as that revision alone, in the line's reserved room.
  const verified = VERIFIED.filter(level => before[level.key] || after[level.key])
  const named = verified.filter(level => showsChange || shows[level.key] > 0)
  const note = otherNote(shows)
  const kinds = showsChange ? changedKinds(before, after) : []
  const languagesChanged = showsChange && before.languages.join(',') !== after.languages.join(',')
  // An area of only docs, fixtures or tooling (in both revisions) has no bar and no product or test counts to draw.
  const code = [before, after, shows].some(b => b.product || b.test)
  // Every count is keyed by its dot, unless it is none on both sides: a dot keys what the bar (or the legend) draws.
  const keyed = (key: Count, segment: Segment['key']) => (before[key] || after[key] || shows[key] ? swatch(segment) : undefined)
  return (
    <div className="cb-body" data-reserve-line={verified.length > 0 && named.length === 0 ? '' : undefined}>
      {code && (
        <span className="cb-bars" data-captioned={captioned ? '' : undefined}>
          {captioned && <BarCaption>Before</BarCaption>}
          {redrawn && <StackedBar breakdown={before} quiet label="Before" />}
          {captioned && <BarCaption>After</BarCaption>}
          <StackedBar breakdown={shows} label={redrawn ? 'After' : undefined} />
        </span>
      )}
      <p className="cb-line">
        {code && (
          <>
            <span className="cb-count">
              {keyed('product', 'unverified')}
              <span className="cb-figure">{value('product')}</span> product
            </span>
            <span className="cb-count">
              {keyed('test', 'test')}
              <span className="cb-figure">{value('test')}</span> test
            </span>
          </>
        )}
        <span className="cb-count cb-quiet">
          {keyed('other', 'other')}
          {value('other')} other{note && ` (${note})`}
        </span>
      </p>
      {/* Mounted while either revision has languages, a line reserved, so an animated step that drops the last one
          mid-step (counts still mixing) blanks the line rather than closing it up under the cards below. */}
      {[before, after, shows].some(b => b.languages.length > 0) && (
        <p className="cb-line cb-quiet cb-languages cb-reserved">
          {languagesChanged && paint && <ValueChange variant="text" before={before.languages} after={after.languages} />}
          {languagesChanged && !paint && (
            <ValueText paint={false} before={before.languages.join(' · ')} after={after.languages.join(' · ')} />
          )}
          {!languagesChanged && shows.languages.join(' · ')}
        </p>
      )}
      {named.length > 0 && (
        <p className="cb-line cb-reserved">
          {named.map(level => (
            <span key={level.key} className="cb-count">
              {swatch(level.key)}
              <span className="cb-figure">{value(level.key)}</span> {level.words}
              <span className="cb-quiet"> {percent(shows[level.key], shows.product)}</span>
            </span>
          ))}
        </p>
      )}
      {(kinds.length > 0 || rest.length > 0) && (
        <Facts className="cb-facts">
          {kinds.map(kind => (
            <Fact key={`other:${kind}`} label={`Other, ${OTHER_KIND_WORDS[kind] ?? kind}`}>
              {change(lines(before.otherKinds[kind] ?? 0), lines(after.otherKinds[kind] ?? 0))}
            </Fact>
          ))}
          {rest.map(line => (
            <Fact key={line.key} label={line.key}>
              <ValueChange variant="text" before={line.before} after={line.after} members={line.members} />
            </Fact>
          ))}
        </Facts>
      )}
    </div>
  )
}

export interface CardProps {
  id: string
  row: ComparisonModel['entities'][number]
  /** What the card shows of each count: its current value, or how it changed (diff and held panes). */
  shows: Breakdown
  /** Diff and held panes: show changed values as changes (`ValueChange`); animated: plain, as they play. */
  changes: boolean
  /** Diff mode: the change the card marks, and the Before bar drawn over the After one. */
  mark?: Parameters<typeof EntityCard>[0]['mark']
  label: string
  emphasis: number
  presence?: number
  selected: boolean
  onSelect: (id: string) => void
}

/**
 * One area's card: its name, its breakdown (`BreakdownBody`), and in a comparison its change status in the kit's
 * footer band, its edge and tint in the change's hue, as every kit card states it.
 */
export function BreakdownCard(props: CardProps) {
  const {row} = props
  const before = breakdownOf(row.before)
  const after = breakdownOf(row.after)
  const both = row.before !== undefined && row.after !== undefined
  const showsChange = props.changes && both
  return (
    <EntityCard
      id={props.id}
      label={props.label}
      titleFont="code"
      selected={props.selected}
      onSelect={props.onSelect}
      change={row}
      emphasis={props.emphasis}
      presence={props.presence}
      mark={props.mark}
    >
      <BreakdownBody
        before={before}
        after={after}
        shows={props.shows}
        showsChange={showsChange}
        // Diff mode draws the Before bar over the After one only where a drawn count changed: elsewhere they're the same.
        redrawn={props.mark !== undefined && both && drawnChanged(before, after)}
        captioned={false}
        paint
        rest={showsChange ? fieldLines(row).filter(line => !DRAWN.has(line.key)) : []}
      />
    </EntityCard>
  )
}

export interface TotalsProps {
  before: Breakdown
  after: Breakdown
  /** What the totals show: the After totals in the diff, a held pane's own, or the areas' as they play. */
  shows: Breakdown
  /** Diff mode: each changed total as its old and new value, and the Before bar over the After one. */
  diff: boolean
}

/**
 * The whole project's totals: every area added up, as a section of its own above the areas. It is a summary, not an
 * item: it changes only as its areas do, so it states no change status of its own and takes no change hue; in the diff
 * each changed total says its old and new value in words.
 */
export function ProjectTotals({before, after, shows, diff}: TotalsProps) {
  const redrawn = diff && drawnChanged(before, after)
  // One summary standing for every area, reported as one drawn item: presenting changes where the diff shows any.
  useDrawnItem(diff && totalsChanged(before, after))
  return (
    <Group title="Whole project" meta="Every area below, added up" padded className="cb-totals">
      <BreakdownBody before={before} after={after} shows={shows} showsChange={diff} redrawn={redrawn} captioned={redrawn} paint={false} />
    </Group>
  )
}

/** Whether any total the body draws differs between two revisions: a count, the languages or a kind of other lines. */
function totalsChanged(before: Breakdown, after: Breakdown): boolean {
  const counts: readonly Count[] = ['product', 'test', 'other', 'proved', 'mutationChecked', 'propertyTested']
  return (
    counts.some(key => before[key] !== after[key]) ||
    before.languages.join(',') !== after.languages.join(',') ||
    changedKinds(before, after).length > 0
  )
}
