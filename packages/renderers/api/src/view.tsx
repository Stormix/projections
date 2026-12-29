import {useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode} from 'react'
import type {Entity} from '@githubnext/projections-schemas'
import {identifier, presentationFields, stripeAttribute, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'
import type {RendererProjection} from '@githubnext/projections-renderer-sdk/protocol'
import {
  changeMark,
  type ChangesScope,
  type Folded,
  foldList,
  isAnnounced,
  isChanged,
  isDrawn,
  keptBeyondScope,
  listCap,
  listedMark,
  statusParts,
} from '@githubnext/projections-renderer-kit'
import {
  BreakableText,
  ChangeFooter,
  EmptyDomain,
  Fold,
  Group,
  Identifier,
  Notice,
  Prose,
  Replacement,
  type RendererProps,
  useDrawnItem,
  useScopeKept,
  useSelectControl,
} from '@githubnext/projections-renderer-kit/react'
import {comparisonNames, comparisonRows, compactRows, declarationLimit, declarationNoun, limitEntries, revisionRows} from './model.js'
import {apiSection, declarationSections, rowSection, sectionOrder, type SectionId} from './sections.js'
import {sectionCount} from './section-count.js'
import {routeMethod} from './routes.js'
import {plainPill, routePill, showsPreviousLabel, type RoutePill} from './route-pill.js'
import {rowNames, type Names} from './row-names.js'
import {breakingFirst, compatibilityOf, reasonText, type Compatibility} from './compatibility.js'
import type {Side} from './signature.js'
import {CompatibilityFooter, CompatibilityNotices} from './compatibility-view.js'
import {Attributes} from './attributes-view.js'
import {PreviousLabel} from './label-view.js'
import {DiffSignature, RevisionSignature} from './signature-view.js'
import {DataChanges} from './data-changes-view.js'
import type {accepts} from './accepts.js'
import {showsAfter} from '@githubnext/projections-renderer-sdk/crossover'
import {useNameCuts} from './name-fit.js'
import {DeclarationName} from './name-view.js'
import {apiControls} from './controls.js'
import {isMcpSurface} from './mcp.js'
import {McpView} from './mcp-view.js'
import {breaksWithParts, type PartOptions, RoutePartList, routesPrefix, useRouteParts, useRoutePartsDisclosure} from './route-parts-view.js'
import type {RouteParts} from './route-parts.js'

export {apiControls} from './controls.js'

/** A section's title, with the path prefix its routes share when its compact rows leave it out: `Routes under /api`. */
function sectionTitle(title: string, prefix: string | undefined): ReactNode {
  if (prefix === undefined) return title
  // The group gives a text title its tooltip; this one gives its own, so a prefix the band cuts stays readable.
  return (
    <span title={`${title} under ${prefix}`}>
      {title} under <Identifier>{prefix}</Identifier>
    </span>
  )
}

/** The declaration's qualified name, when it says more than its label: `old → new` when it changed. */
function Identity({ids, labels}: {ids: string[]; labels: string[]}) {
  if (ids.every((id, index) => id === labels[index])) return null
  return (
    <code className="semantic-id" {...identifier}>
      {ids.length > 1 && ids[0] !== ids[1] ? (
        // The kit's replacement in text: `old → new` where they fit, the new one under the old (↳) where not.
        <Replacement
          text
          was={
            <del>
              <BreakableText text={ids[0] ?? ''} />
            </del>
          }
          now={
            <span>
              <span className="sr-only"> now </span>
              <BreakableText text={ids[1] ?? ''} />
            </span>
          }
        />
      ) : (
        <BreakableText text={ids.at(-1) ?? ''} />
      )}
    </code>
  )
}

/** Inline style with CSS custom properties. */
type Style = CSSProperties & Record<`--${string}`, number | string>

/** A row's emphasis as `--emphasis`, which the kit's change pills in its header fade with. */
function emphasisStyle(emphasis: number): Style {
  return {'--emphasis': emphasis}
}

/**
 * One declaration row. In a comparison it ends in a change footer (kit
 * `ChangeFooter`) spanning the row: every row reserves it, and it states the
 * change (`+ Added`, `→ Renamed ~ Modified`) while `emphasis` is above 0.
 */

function Declaration({
  row,
  entity,
  previous,
  pill = plainPill,
  emphasis,
  comparing,
  selected,
  onSelect,
  compatibility,
  diff,
  names,
  compactNames,
  routePrefix,
  routes,
  compact,
  side,
  parts,
  children,
}: {
  row: EntityChange<Entity>
  entity: Entity
  previous?: Entity | undefined
  /** What its route's method pill shows in the diff (`routePill`). */
  pill?: RoutePill
  emphasis: number
  comparing: boolean
  selected: boolean
  onSelect: (id: string) => void
  compatibility: Compatibility | undefined
  diff: boolean
  /** Qualified names of each revision's declarations, by ID. */
  names: Names
  /** Each revision's names as a compact list writes them: from a declaration's package down (`comparisonNames`). */
  compactNames: Names
  /** The path prefix its section shows once, which a compact route's name leaves out (`sharedRoutePrefix`). */
  routePrefix: string | undefined
  /** Whether it is in the Routes section, whose names lead with their request method, drawn as the kit's pill. */
  routes: boolean
  /**
   * In a compact list a nested declaration is named by its qualified name alone, on one line, from its package down
   * and cut at its start when it doesn't fit, its whole name in the tooltip.
   */
  compact: boolean
  /** The revision a pane shows, whose names it uses; none in the diff. */
  side?: Side | undefined
  /** The comparison's route parts, which a route draws inside it after `children` (`RoutePartList`). */
  parts: {parts: RouteParts; options: PartOptions}
  children: ReactNode
}) {
  const selectControl = useSelectControl()
  const disclosure = useRoutePartsDisclosure(row, parts.parts, parts.options)
  // A declaration is one thing the list draws, a change when it changed.
  useDrawnItem(isChanged(row))
  const classified = compatibility?.changes.get(row.id)
  const relabelled = showsPreviousLabel(previous, entity, pill)
  const shown = previous ? [previous, entity] : [entity]
  const {ids, qualified, short, shortRuns} = rowNames({entity, previous, side, names, compactNames, compact, routePrefix})
  return (
    <section
      className={`api-declaration${selected ? ' selected' : ''}`}
      data-entity-id={row.id}
      {...{[stripeAttribute]: ''}}
      {...listedMark()}
      {...(diff ? changeMark(row) : {})}
      {...(disclosure.presents.length ? {[entityAliasesAttribute]: JSON.stringify(disclosure.presents)} : {})}
    >
      <div className="api-declaration-name">
        <span className="api-declaration-head" style={emphasisStyle(emphasis)}>
          {relabelled && (
            <span className="api-previous-label">
              <span className="sr-only">Previously </span>
              <PreviousLabel previous={previous} />
              <span aria-hidden="true"> →</span>
            </span>
          )}
          <DeclarationName
            entity={entity}
            qualified={qualified}
            runs={shortRuns}
            shown={short}
            method={routes ? routeMethod(short ?? qualified ?? entity.label) : undefined}
            change={pill.change}
            was={pill.was}
            select={selectControl(selected)}
            onClick={() => onSelect(row.id)}
          />
        </span>
        {!qualified && <Identity ids={ids} labels={shown.map(item => item.label)} />}
      </div>
      <div className="api-declaration-signature">
        {children}
        <RoutePartList route={row} parts={parts.parts} disclosure={disclosure} {...parts.options} />
        {diff && classified && (
          <p
            className="api-compatibility-reason"
            data-compatibility={classified.level}
            style={{visibility: isDrawn(emphasis) ? 'visible' : 'hidden', opacity: Math.min(1, emphasis)}}
            aria-hidden={!isAnnounced(emphasis)}
          >
            <Prose>{reasonText(classified)}</Prose>
          </p>
        )}
      </div>
      {comparing &&
        (compatibility ? (
          <CompatibilityFooter row={row} emphasis={emphasis} classified={classified} diff={diff} />
        ) : (
          <ChangeFooter className="api-declaration-footer" change={row} emphasis={emphasis} />
        ))}
    </section>
  )
}

/**
 * The Changes scope's folds of a list drawn in sections (kit `useFolds`, run by run): each run of declarations it
 * doesn't show folds within its section, never across two, and a fold opens by its first declaration's ID until the
 * scope shows something else.
 */
function useSectionFolds(
  items: readonly EntityChange<Entity>[],
  sectionOf: (row: EntityChange<Entity>) => SectionId,
  scope: Pick<ChangesScope, 'shown'> | undefined,
): {entries: Folded<EntityChange<Entity>>[]; expand: (key: string) => void; collapse: (key: string) => void} {
  const shownKey = scope ? [...scope.shown].toSorted().join('\n') : ''
  const [expanded, setExpanded] = useState<{key: string; folds: ReadonlySet<string>}>({key: shownKey, folds: new Set()})
  const folds = expanded.key === shownKey ? expanded.folds : new Set<string>()
  const toggle = useCallback(
    (fold: string, open: boolean) =>
      setExpanded(previous => {
        const next = new Set(previous.key === shownKey ? previous.folds : [])
        if (open) next.add(fold)
        else next.delete(fold)
        return {key: shownKey, folds: next}
      }),
    [shownKey],
  )
  const expand = useCallback((fold: string) => toggle(fold, true), [toggle])
  const collapse = useCallback((fold: string) => toggle(fold, false), [toggle])
  const entries = sectionOrder.flatMap(id =>
    foldList(
      items.filter(row => sectionOf(row) === id),
      row => row.id,
      scope?.shown,
      folds,
    ),
  )
  return {entries, expand, collapse}
}

/** The API: an MCP server's surface as tables of what it lists (`McpView`), any other API as its declarations. */
export function ApiView(props: RendererProps<typeof accepts>) {
  return isMcpSurface(props.model) ? <McpView {...props} /> : <DeclarationsView {...props} />
}

/**
 * Exported declarations, one row each. In `diff` mode every declaration of
 * both revisions is listed once, in ID order (past the limit, drawing its
 * changes first), with its signature diff and its change status; otherwise (an extraction, or a
 * side-by-side pane at progress 0 or 1) one revision's declarations are
 * listed, and with highlighting each pane marks its side of the changes. In a
 * comparison every row reserves its status, so status never moves a row.
 */
function DeclarationsView(props: RendererProps<typeof accepts>) {
  const {
    model,
    init,
    diff,
    comparing,
    progress,
    highlighting,
    selectedId,
    selectionVersion,
    onSelect,
    emphasis: emphasisOf,
    controls,
    declareControls,
    scope,
  } = props
  const side: Side = comparing && !showsAfter(progress) ? 'before' : 'after'
  const compatibility = useMemo(() => (init.mode === 'comparison' ? compatibilityOf(init.comparison.metadata) : undefined), [init])
  useEffect(() => declareControls(compatibility ? apiControls : []), [compatibility, declareControls])
  const breakingOnly = Boolean(compatibility && controls.breakingOnly === true)
  // Each declaration's section (Routes, the other declarations, Security schemes), by its outermost container's kind.
  const sections = useMemo(() => ({before: declarationSections(model.before), after: declarationSections(model.after)}), [model])
  // The `data` fields that only say how a declaration reads (its `written` form), never a change of their own.
  const presentation = useMemo(() => presentationFields(model), [model])
  const sectionOf = useCallback((row: EntityChange<Entity>) => rowSection(row, sections, diff ? undefined : side), [sections, diff, side])
  // What a route contains that isn't a route (an operation's parameters, its body's properties) is drawn inside its row.
  const {parts: routeParts, effectiveScope, capChanges} = useRouteParts(model, diff ? undefined : side, scope)
  const all = useMemo(() => {
    // Every row stays in order, section by section: under the Changes scope, which folds what it doesn't show, and past
    // the limit.
    const ordered = diff
      ? breakingFirst(comparisonRows(model), compatibility, row => breaksWithParts(row, routeParts, compatibility))
      : revisionRows(model, side)
    const declarations = ordered.filter(row => !routeParts.routes.has(row.id))
    const listed = breakingOnly ? declarations.filter(row => breaksWithParts(row, routeParts, compatibility)) : declarations
    return sectionOrder.flatMap(id => listed.filter(row => sectionOf(row) === id))
  }, [model, diff, side, compatibility, breakingOnly, sectionOf, routeParts])
  // What the view presents (the Changes scope's, or every row) and, past the limit, what it draws of it: every change,
  // each with the declarations containing it, however many, then the rest up to the limit (kit `listCap`), so the
  // limit only ever leaves out declarations that didn't change.
  const presented = useMemo(() => (effectiveScope ? all.filter(row => effectiveScope.shown.has(row.id)) : all), [effectiveScope, all])
  const cap = useMemo(() => listCap(model, presented, declarationLimit, capChanges), [model, presented, capChanges])
  const drawnIds = cap.include
  // The Changes scope folds each run of declarations it doesn't show (both panes alike, from the union's IDs), and the
  // limit counts only the declarations it draws.
  const shownScope = useMemo(() => {
    if (!effectiveScope) return undefined
    const within = (ids: ReadonlySet<string>) => new Set([...ids].filter(id => drawnIds.has(id)))
    return {changes: within(effectiveScope.changes), context: within(effectiveScope.context), shown: drawnIds}
  }, [effectiveScope, drawnIds])
  const rows = presented.filter(row => drawnIds.has(row.id))
  const scopeTotal = presented.length
  const folded = useSectionFolds(shownScope ? all : rows, sectionOf, shownScope)
  const {expand, collapse} = folded
  // The limit counts what is drawn: declarations outside a fold, and an opened fold's run.
  const {entries, drawn} = useMemo(() => limitEntries(folded.entries, declarationLimit, row => cap.kept.has(row.id)), [folded.entries, cap])
  // A lone declaration kept between two the scope shows is drawn, so the host doesn't count it hidden.
  const kept = useMemo(() => (scope ? keptBeyondScope(entries, row => row.id, scope.shown) : []), [entries, scope])
  useScopeKept(scope, kept)
  // In scope but past the limit, or opened beyond it: what the notice counts as not drawn.
  const total = shownScope ? folded.entries.filter(entry => entry.type === 'item').length + (scopeTotal - rows.length) : all.length
  const names = useMemo(() => comparisonNames(model), [model])
  const compactNames = useMemo(() => comparisonNames(model, true), [model])
  // The path prefix every route of the revision shown shares (After in the diff, as the summary bar counts), which a
  // compact list shows once on its Routes section. Taken from that revision alone, an unchanged route reads the same
  // whatever the other adds or removes; a removed route outside the prefix keeps its whole path (`withoutRoutePrefix`).
  const routePrefix = useMemo(() => routesPrefix(model, sections[side], side), [model, sections, side])
  // The definition's words for its kinds, as the summary bar counts them (`presentation.kinds.<kind>.noun`).
  const kinds = (init.projection as RendererProjection | undefined)?.kinds
  const noun = (items: readonly EntityChange<Entity>[], count: number) =>
    declarationNoun(
      items.flatMap(row => row[side] ?? row.after ?? row.before ?? []),
      kinds,
      count,
    )
  // One status cell width for every row, from the longest change status this comparison can show.
  const parts = Math.max(1, ...rows.map(row => statusParts(row).length))
  const statusWidth: Style = {'--pk-status-width': parts > 1 ? '21ch' : '11ch'}
  const style = comparing ? statusWidth : undefined
  const compact = entries.filter(entry => entry.type === 'item').length > compactRows
  const root = useRef<HTMLDivElement>(null)
  // A compact name wraps where its row has room, and is cut only where wrapping would make a one-line row taller:
  // measured again whenever what the list draws changes.
  const drawnRows = useMemo(() => ({entries, side}), [entries, side])
  useNameCuts(root, compact, drawnRows)
  const sectionOfEntry = (entry: Folded<EntityChange<Entity>>): SectionId => {
    const first = entry.type === 'item' ? entry.item : entry.items[0]
    return first ? sectionOf(first) : 'declarations'
  }
  // The drawn entries, section by section. Each header counts the rows its section lists (kit `listedCount`): a pane's
  // revision's declarations, or in the diff both revisions', a removed declaration too (which the header then names, as
  // the summary bar counts only After's), each folded one counted; and past the limit, of how many the section holds.
  const groups = sectionOrder.flatMap(id => {
    const inSection = entries.filter(entry => sectionOfEntry(entry) === id)
    if (!inSection.length) return []
    // Its title says what the section holds in what is shown (a pane's revision, or both in the diff), whatever
    // **Breaking only** leaves of it.
    const entities = model.entities
      .filter(row => (diff || row[side]) && !routeParts.routes.has(row.id) && sectionOf(row) === id)
      .flatMap(row => (diff ? (row.after ?? row.before) : row[side]) ?? [])
    const count = sectionCount(
      inSection,
      all.filter(row => sectionOf(row) === id),
      props.locale,
      noun,
      diff,
    )
    const prefix = compact && id === 'routes' ? routePrefix : undefined
    return [{section: apiSection(id, entities), entries: inSection, count, prefix}]
  })
  const notices = (compatibility?.notices.length ?? 0) > 0 || total > drawn
  const partList = {
    parts: routeParts,
    options: {side, diff, comparing, emphasis: emphasisOf, compatibility, onSelect, selectedId, selectionVersion, presentation},
  }
  const row = (entry: Folded<EntityChange<Entity>>) => {
    if (entry.type === 'fold') {
      return (
        <Fold
          key={`fold:${entry.key}`}
          count={entry.items.length}
          noun={noun(entry.items, entry.items.length)}
          open={entry.open}
          onToggle={() => (entry.open ? collapse : expand)(entry.key)}
        />
      )
    }
    const item = entry.item
    const routes = sectionOf(item) === 'routes'
    const prefix = routes ? routePrefix : undefined
    const common = {
      row: item,
      comparing,
      selected: selectedId === item.id,
      onSelect,
      compatibility,
      diff,
      names,
      compactNames,
      routePrefix: prefix,
      routes,
      compact,
      parts: partList,
    }
    if (diff) {
      const pill = routePill(item, routes)
      return (
        <Declaration
          key={item.id}
          {...common}
          entity={(item.after ?? item.before)!}
          previous={item.after && item.before}
          pill={pill}
          emphasis={emphasisOf(item)}
        >
          <div className="api-signature-line">
            <DiffSignature row={item} />
            <Attributes row={item} emphasized={emphasisOf(item) > 0} />
          </div>
          <DataChanges
            row={item}
            emphasis={emphasisOf(item)}
            methods={pill}
            presentation={presentation.of('entities', item.before, item.after)}
          />
        </Declaration>
      )
    }
    // A held pane's emphasis is the host's highlighting of its own changes (`props.emphasis` knows the pane).
    const emphasis = emphasisOf(item)
    return (
      <Declaration key={item.id} {...common} entity={item[side]!} emphasis={emphasis} side={side}>
        <div className="api-signature-line">
          <RevisionSignature row={item} side={side} emphasized={emphasis > 0} />
          <Attributes row={item} side={side} emphasized={emphasis > 0} />
        </div>
      </Declaration>
    )
  }
  // What a view without declarations to list says: no breaking changes when that is all it shows, else no declarations.
  const emptyNotice = () => {
    if (breakingOnly) return <EmptyDomain title="No breaking changes">No declaration in this comparison breaks its consumers.</EmptyDomain>
    return (
      <EmptyDomain title="No declarations">
        {comparing ? 'Neither revision exports declarations.' : 'This revision exports no declarations.'}
      </EmptyDomain>
    )
  }
  return (
    <div
      ref={root}
      className="api-view pk-stage"
      data-highlighting={highlighting > 0 ? 'on' : 'off'}
      style={style}
      data-projections-content=""
    >
      {notices && (
        <div className="api-panel pk-frame">
          {compatibility && <CompatibilityNotices compatibility={compatibility} />}
          <Notice shown={drawn} total={total} noun={noun(all, total)} />
        </div>
      )}
      {/* Folded wholly (a pane whose declarations are all context elsewhere), a pane still lists its folds. */}
      {!(shownScope ? all.length : rows.length)
        ? emptyNotice()
        : // A section per kind of declaration, led by its subject. Without a classification, a comparison's status is a
          // column beside the signature, not a line under it.
          groups.map(({section, entries: sectionEntries, count, prefix}) => (
            <Group
              key={section.id}
              title={sectionTitle(section.title, prefix)}
              icon={section.icon}
              count={count}
              className="api-section"
              flush
            >
              <div
                className="api-declarations"
                {...(comparing && !compatibility ? {'data-status-column': ''} : {})}
                {...(compact ? {'data-density': 'compact'} : {})}
              >
                {sectionEntries.map(row)}
              </div>
            </Group>
          ))}
    </div>
  )
}
