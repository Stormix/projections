import './styles.css'
import {useMemo} from 'react'
import {
  createStagedTimeline,
  diffModel,
  type ChangeClassification,
  type ComparisonModel,
  type Extraction,
  type SummaryFacts,
} from '@githubnext/projections-sdk/kit'
import {
  CardGrid,
  ContentView,
  EmptyDomain,
  Group,
  useHeldPane,
  useLegend,
  type RendererProps,
  type StepSlotsOf,
  type ViewOptions,
} from '@githubnext/projections-sdk/kit/react'
import {GROUP_ORDER, SEGMENTS} from './constants.js'
import {breakdownOf, isArea, mix, testsPerHundred, total, type Breakdown} from './data.js'
import {BreakdownCard, ProjectTotals} from './card.js'
import {declaredNouns} from './nouns.js'
import {legendSwatch} from './colors.js'

/** An extraction's totals: its areas added up. */
const totalOf = (extraction: Extraction) => total(extraction.entities.filter(isArea).map(breakdownOf))

/** The project's counts in the host's summary bar: lines by category, proved lines and the test ratio, each with its net change. */
const facts: SummaryFacts = ({model}) => {
  if (!model.after.entities.some(isArea) && !model.before.entities.some(isArea)) return []
  const before = totalOf(model.before)
  const after = totalOf(model.after)
  const comparing = model.mode === 'comparison'
  const figure = (id: string, now: number, was: number, singular: string, plural: string, description: string) => ({
    type: 'fact' as const,
    id,
    count: now,
    noun: {singular, plural},
    ...(comparing && now > was ? {added: now - was} : {}),
    ...(comparing && now < was ? {removed: was - now} : {}),
    description,
  })
  return [
    figure(
      'product',
      after.product,
      before.product,
      'product line',
      'product lines',
      'Lines of shipped code, comments and blank lines left out.',
    ),
    figure(
      'test',
      after.test,
      before.test,
      'test line',
      'test lines',
      'Lines of tests, inline Rust test modules included; fixtures are other.',
    ),
    figure(
      'proved',
      after.proved,
      before.proved,
      'line proved by Verus',
      'lines proved by Verus',
      'Product lines inside verus! blocks of a crate Verus checks.',
    ),
    figure(
      'tests-per-hundred',
      testsPerHundred(after),
      testsPerHundred(before),
      'test line per 100 product lines',
      'test lines per 100 product lines',
      'Test lines for every hundred product lines.',
    ),
  ]
}

/**
 * A step that changes no area (an older extraction's `project` entity leaving, which the view leaves out) takes no
 * playback time: no window, hold or Previous/Next stop for nothing drawn.
 */
const stepSlots: StepSlotsOf = (steps, {model}) => {
  const rows = new Map(model.entities.map(row => [row.id, row]))
  return steps.map(step => (step.entities.some(id => isArea(rows.get(id)?.after ?? rows.get(id)?.before)) ? undefined : 0))
}

export const options: ViewOptions = {nouns: declaredNouns, facts, stepSlots}

/** The legend, in the host's current theme: a mixed segment's swatch is its color in that theme (`legendSwatch`). */
const legendOf = (theme: RendererProps['environment']['theme']) => ({
  title: 'Lines of code',
  items: SEGMENTS.map(segment => ({label: segment.label, ...legendSwatch(segment, theme)})),
})

/** One drawn card: its row, what it shows and how it is marked. */
interface Item {
  id: string
  row: ComparisonModel['entities'][number]
  shows: Breakdown
  label: string
  group: string
  mark?: ChangeClassification
  presence?: number
}

const groupRank = (group: string) => {
  const index = GROUP_ORDER.indexOf(group)
  return index === -1 ? GROUP_ORDER.length : index
}

/** Items in their sections, the sections in `GROUP_ORDER`, each section's items by label. */
function sections(items: readonly Item[]): [string, Item[]][] {
  const byGroup = new Map<string, Item[]>()
  for (const item of items) byGroup.set(item.group, [...(byGroup.get(item.group) ?? []), item])
  return [...byGroup]
    .map(([group, entries]): [string, Item[]] => [group, entries.toSorted((a, b) => (a.label < b.label ? -1 : 1))])
    .toSorted(([a], [b]) => groupRank(a) - groupRank(b) || (a < b ? -1 : 1))
}

/**
 * The project's totals as they stand: the diff's After totals; a held pane's own revision's; else each area's counts
 * as its card shows them, added up, so the totals move as the cards they sum do: a changed area's mixed through its
 * step, and an added or removed one's in as far as its card has faded in or out (`presence`).
 */
function shownTotals(
  model: ComparisonModel,
  ends: {before: Breakdown; after: Breakdown},
  diff: boolean,
  pane: 'before' | 'after' | undefined,
  timeline: ReturnType<typeof createStagedTimeline>,
  progress: number,
): Breakdown {
  if (diff || pane === 'after') return ends.after
  else if (pane === 'before') return ends.before
  else {
    const areas = model.entities.filter(row => isArea(row.after ?? row.before))
    return total(areas.map(row => mix(breakdownOf(row.before), breakdownOf(row.after), towardAfter(row, timeline, progress))))
  }
}

/** How far a row's counts have gone from Before to After: through its step where it has both, else as it fades. */
function towardAfter(row: ComparisonModel['entities'][number], timeline: ReturnType<typeof createStagedTimeline>, progress: number) {
  if (row.before && row.after) return timeline.local(row.id, progress)
  else if (row.after) return timeline.presence(row.id, progress)
  else return 1 - timeline.presence(row.id, progress)
}

/**
 * The code breakdown: the project's totals, then a card per area in its section, each a bar of its product lines (by
 * how far they are verified) and test lines, then its counts. Diff mode draws the union, a changed card with its
 * Before bar over its After one and every changed count as old → new; side by side shows each revision's own bars;
 * animated grows each bar through its step.
 */
export function View(props: RendererProps) {
  const {model, diff, selectedId, onSelect} = props
  const pane = useHeldPane()
  const legend = useMemo(() => legendOf(props.environment.theme), [props.environment.theme])
  useLegend(props.reportLegend, legend)
  const timeline = useMemo(() => createStagedTimeline(model, props.schedule), [model, props.schedule])
  const items = useMemo(() => itemsOf(model, diff, timeline, props.progress), [model, diff, timeline, props.progress])
  const ends = useMemo(() => ({before: totalOf(model.before), after: totalOf(model.after)}), [model])
  const totals = useMemo(
    () => shownTotals(model, ends, diff, pane, timeline, props.progress),
    [model, ends, diff, pane, timeline, props.progress],
  )

  if (!items.length) return <EmptyDomain>This extraction counts no lines.</EmptyDomain>
  const changes = diff || pane !== undefined
  const card = (item: Item) => (
    <BreakdownCard
      key={item.id}
      id={item.id}
      row={item.row}
      shows={item.shows}
      changes={changes}
      mark={diff ? item.mark : undefined}
      label={item.label}
      emphasis={props.emphasis(item.row)}
      presence={item.presence}
      selected={selectedId === item.id}
      onSelect={onSelect}
    />
  )
  return (
    <ContentView>
      <ProjectTotals before={ends.before} after={ends.after} shows={totals} diff={diff} />
      {sections(items).map(([group, entries]) => (
        <Group key={group} title={group}>
          <CardGrid label={group}>{entries.map(card)}</CardGrid>
        </Group>
      ))}
    </ContentView>
  )
}

/**
 * Every area's card to draw: the union in diff mode, else each row as it stands at `progress`, its counts mixed through
 * its step.
 */
function itemsOf(model: ComparisonModel, diff: boolean, timeline: ReturnType<typeof createStagedTimeline>, progress: number): Item[] {
  if (diff) {
    return diffModel(model)
      .entities.filter(entry => isArea(entry.entity))
      .map(entry => ({
        id: entry.id,
        row: entry.row,
        shows: breakdownOf(entry.entity),
        label: entry.entity.label,
        group: breakdownOf(entry.entity).group,
        mark: entry.change,
      }))
  }
  return model.entities
    .filter(row => isArea(row.after ?? row.before))
    .map(row => {
      const local = timeline.local(row.id, progress)
      const entity = row.after ?? row.before
      const shows = row.before && row.after ? mix(breakdownOf(row.before), breakdownOf(row.after), local) : breakdownOf(entity)
      return {
        id: row.id,
        row,
        shows,
        label: entity?.label ?? row.id,
        group: breakdownOf(entity).group,
        presence: timeline.presence(row.id, progress),
      }
    })
}
