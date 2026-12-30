// The projection as a function of its state and the embedder's options: `read` derives the whole controller, and
// `settle` the state changes a render implies (a new subject starts over; a renderer's declared controls take the
// definition's defaults). Both are pure, so React may render and discard a read; only `commit` keeps what one used.
import {noChangesWords} from '@githubnext/projections-renderer-sdk/presentation'
import {definitionNouns} from '../summary-nouns.js'
import {isControlValue, type AnnotationMark, type RendererOptions, type SummaryItem} from '@githubnext/projections-renderer-sdk/protocol'
import type {RendererFrame} from '../frame.js'
import {type ComparisonMode, type Side, twoPaneMode} from '../modes.js'
import {type Variation, type ViewSubject, subjectRows, subjectVariation} from '../model.js'
import {type PaneState, loadingPane} from '../pane.js'
import {endpointHoldMs, holdDuration, stepHoldMs, type Holds} from '../playback.js'
import {viewPresence} from '../presence.js'
import {summaryFigures} from '../summary.js'
import {selectionDetails} from '../details/renderer.js'
import {mergeMarks, placeAnnotations} from '../targets/annotations.js'
import {resolveTarget, rowTargets, type ProjectionSelection, type ProjectionTarget, type TargetAnnotation} from '../targets/target.js'
import {themeStyle} from '../theme.js'
import {resolveSummaryFilter, rowViolations, verificationAnnotations, verificationView} from '../verification.js'
import {type RequestChange, type ValueOf, speedRange, unit} from './controllable.js'
import {createHostEnvironment, locale, mediumOf, noMedia, viewSelectable, type Media} from './environment.js'
import {bothPanesDrawn, createRowFilter, filterActions, filterState} from './filtering.js'
import {initialInteraction, type Interaction, type InteractionEvent} from './interaction.js'
import {createMemos} from './memo.js'
import {paintState, type PaintState} from './paint.js'
import {createRendererPayloads} from './payloads.js'
import type {PlaybackController} from './playback-controller.js'
import {nextDirection, type PlaybackLifecycle, type PlaybackRun} from './playback-lifecycle.js'
import {createPlaybackPosition, type PlaybackPosition} from './playback-position.js'
import {
  createComparisonModes,
  createControlValues,
  rendererState,
  seedControls,
  unseeded,
  type DeclaredModes,
  type SeededControls,
} from './renderer-state.js'
import {anchorOf, selectedPaths, selectedTarget, selectionOf, targetSelection} from './selection.js'
import {initialSettings, restartedSettings, settingValue, type Settings} from './settings-store.js'
import {createStageBinding, type StageHandlers} from './stage-binding.js'
import type {PaneKey, ProjectionController, ProjectionOptions, RendererStatus} from './types.js'

/** Everything the core holds for one projection: what the embedder's options and the renderers' reports don't say. */
export interface ProjectionState {
  /** The subject the rest belongs to: a new one starts over. */
  readonly subject: ViewSubject
  readonly settings: Settings
  readonly panes: Readonly<Record<PaneKey, PaneState>>
  readonly interaction: Interaction
  readonly declaredModes: DeclaredModes
  readonly seeded: SeededControls
  /** The last action run, counted so running it again is news. */
  readonly action: {readonly id: string; readonly sequence: number} | undefined
  readonly media: Media
  readonly playback: PlaybackLifecycle
}

const loadingPanes: Record<PaneKey, PaneState> = {main: loadingPane, before: loadingPane, after: loadingPane}

/** A projection's state before anything happened, playback paused at `position`. */
export function initialState(options: ProjectionOptions, position: number): ProjectionState {
  return {
    subject: options.subject,
    settings: initialSettings(options),
    panes: loadingPanes,
    interaction: initialInteraction,
    declaredModes: {},
    seeded: unseeded,
    action: undefined,
    media: noMedia,
    playback: {kind: 'paused', position, direction: options.direction ?? 1, travelled: false, armed: null, stopping: false},
  }
}

/** What the core does for the controller's actions; the same functions for the projection's lifetime. */
export interface ProjectionPrimitives {
  request: RequestChange
  /** Changes the core's own settings directly. */
  setSettings: (change: (settings: Settings) => Settings) => void
  interact: (event: InteractionEvent) => void
  runAction: (id: string) => void
  /** The latest options, for callbacks. */
  latest: () => ProjectionOptions
  /** Runs an action: its writes and the handlers it calls reach listeners as one change. */
  batched: <T>(act: () => T) => T
  playback: () => PlaybackController
  frames: {current: Record<Side, RendererFrame | null>}
  stage: StageHandlers
}

/** What the core reconciles and reports after a read is shown. */
export interface ShownView {
  comparing: boolean
  subject: ViewSubject
  mode: ComparisonMode
  chosenMode: ComparisonMode | undefined
  modesKnown: boolean
  renderer: ProjectionController['renderer']
  paneKeys: PaneKey[]
  reducedMotion: boolean
  timing: PlaybackPosition
  plan: PlaybackRun
  playing: boolean
  /** Paused, with no play or stop waiting on the embedder. */
  still: boolean
  selectedId: string | null
  selection: ProjectionSelection | null
  status: RendererStatus
  paint: PaintState
  selectFrom: (pane: PaneKey, id: string | null, path?: string) => void
  activateAnnotation: (rowId: string) => void
}

/** One read: the state it used (settled), the controller and what the core reconciles once it is shown. */
export interface Read {
  readonly options: ProjectionOptions
  readonly state: ProjectionState
  readonly controller: ProjectionController
  readonly view: ShownView
}

/** The settings, renderer, modes and playback position a state and options give. */
function createBasics() {
  const memos = createMemos()
  const modesOf = createComparisonModes(memos)
  const positionOf = createPlaybackPosition(memos)
  const read = (state: ProjectionState, options: ProjectionOptions) => {
    const comparing = options.subject.mode === 'comparison'
    const value: ValueOf = key => settingValue(state.settings, options, key)
    const holds: Holds = value('holds') === 'pause' ? 'pause' : 'timeline'
    const speed = speedRange(value('speed'))
    const chosenMode: ComparisonMode | undefined = value('mode')
    const renderers = options.renderers ?? []
    const rendererName = value('rendererName')
    const renderer = renderers.find(entry => entry.name === rendererName) ?? renderers[0]
    const modes = modesOf({comparing, renderer, chosenMode, declaredModes: state.declaredModes})
    const timing = positionOf({
      options,
      comparing,
      mode: modes.mode,
      panes: state.panes,
      holds,
      speed,
      internalPosition: state.settings.position,
    })
    return {comparing, value, holds, speed, chosenMode, renderers, renderer, ...modes, timing}
  }
  return {read, commit: memos.commit}
}

/**
 * The state a read of `options` implies, before anything is derived from it: a new subject restarts the settings and
 * the interaction; a renderer's newly declared controls take the definition's defaults. The same state when neither.
 */
function settled(state: ProjectionState, options: ProjectionOptions, basics: ReturnType<typeof createBasics>): ProjectionState {
  let next = state
  if (options.subject !== state.subject) {
    const {toPosition} = basics.read(state, options).timing
    next = {
      ...next,
      subject: options.subject,
      settings: restartedSettings(next.settings, options, toPosition),
      interaction: initialInteraction,
    }
  }
  const {renderer, paneKeys} = basics.read(next, options)
  const seeding = seedControls(next.seeded, next.panes[paneKeys[0] ?? 'main'].controls, options.presentation, renderer)
  if (seeding) {
    next = {
      ...next,
      seeded: seeding.seeded,
      settings: {...next.settings, controlValues: {...seeding.values, ...next.settings.controlValues}},
    }
  }
  return next
}

/** The controller with each of its functions run as one change (see `ProjectionPrimitives.batched`). */
function batchActions(controller: ProjectionController, batched: ProjectionPrimitives['batched']): ProjectionController {
  const fields: Record<string, unknown> = {...controller}
  for (const [key, field] of Object.entries(fields)) {
    if (typeof field === 'function') {
      fields[key] = (...args: unknown[]) => batched(() => (field as (...args: unknown[]) => unknown)(...args))
    }
  }
  return fields as unknown as ProjectionController
}

/** Reads controllers for a projection whose actions go to `primitives`. */
export function createDerive(primitives: ProjectionPrimitives) {
  const {request, interact, latest, playback} = primitives
  const memos = createMemos()
  const {memo, byValue} = memos
  const basics = createBasics()
  const environmentOf = createHostEnvironment(memos)
  const rowFilter = createRowFilter()
  const payloadsOf = createRendererPayloads()
  const valuesOf = createControlValues(memos)
  const frameOptions = byValue<RendererOptions>()
  const stageOf = createStageBinding(memos, primitives.stage)
  const rowsOf = memo(subjectRows)
  const variationOf = byValue<Variation | undefined>()
  const variationFor = memo(subjectVariation)
  const placedOf = memo(
    (subject: ViewSubject, rows: ReturnType<typeof subjectRows>, annotations: readonly TargetAnnotation[] | undefined) =>
      placeAnnotations(subject, rows, annotations ?? []),
  )
  const marksOf = byValue<AnnotationMark[]>()
  const verificationOf = memo((document: ProjectionOptions['verification']) => (document ? verificationView(document) : undefined))
  const verificationPlacedOf = memo((subject: ViewSubject, rows: ReturnType<typeof subjectRows>, view: ReturnType<typeof verificationOf>) =>
    placeAnnotations(subject, rows, view ? verificationAnnotations(view) : []),
  )
  const mergedOf = memo(mergeMarks)
  const violatingOf = byValue<string[]>()
  const resolvedFilterOf = memo(resolveSummaryFilter)
  const summaryItemsOf = byValue<SummaryItem[] | undefined>()
  const drawnOf = memo(bothPanesDrawn)
  const summaryOf = memo((subject: ViewSubject, items: SummaryItem[] | undefined) => summaryFigures(subject, items))
  const localizedOf = memo(definitionNouns)
  const presenceOf = memo(viewPresence)
  const selectionFor = memo(selectionOf)
  const pathsOf = memo(selectedPaths)
  const nounOf = byValue<NonNullable<ProjectionOptions['presentation']>['noun']>()
  const noChangesOf = memo((title: string, noun: NonNullable<ProjectionOptions['presentation']>['noun']) => noChangesWords({title, noun}))

  function read(base: ProjectionState, options: ProjectionOptions): Read {
    const state = settled(base, options, basics)
    const {settings, panes, interaction} = state
    const {subject, projection} = options
    const {comparing, value, holds, speed, chosenMode, renderers, renderer, availableModes, modesKnown, mode, paneKeys, timing} =
      basics.read(state, options)
    const {colorMode, theme, reducedMotion} = environmentOf(options, state.media)
    const playing = comparing && value('playing')
    const loop = value('loop')
    const highlighting = value('highlighting')
    // Until the renderer is ready its capabilities are unknown, and the scope chosen is kept pending.
    const capabilities = panes[paneKeys[0] ?? 'main'].capabilities
    const changesScope = !renderer || !capabilities || Boolean(capabilities.changesScope && capabilities.filter)
    const filters = filterState(comparing, value, changesScope)
    // Where nothing can be selected, nothing is: the views and the frames agree on no selection.
    const selectable = viewSelectable(options)
    const selectedId = selectable ? value('selectedId') : null
    const {position, progress, toPosition, nextStep, previousStep} = timing
    const plan: PlaybackRun = {
      stops: timing.stepEnds,
      travelMs: timing.durationMs,
      loop: loop && !reducedMotion,
      stepHoldMs: holdDuration(stepHoldMs, speed),
      endpointHoldMs: holdDuration(endpointHoldMs, speed),
      timeline: timing.timeline,
      speed,
    }
    const lifecycle = state.playback
    const direction = options.direction ?? lifecycle.direction

    const rows = rowsOf(subject)
    const variation = variationOf(variationFor(subject, rows))
    const placed = placedOf(subject, rows, options.annotations)
    const verification = verificationOf(options.verification)
    const verified = verificationPlacedOf(subject, rows, verification)
    const annotationMarks = marksOf(mergedOf(placed.marks, verified.marks))
    const violatingRows = violatingOf(verified.marks.filter(mark => mark.tone === 'attention').map(mark => mark.id))
    const rowFilters = {...filters, summaryFilter: resolvedFilterOf(filters.summaryFilter, verification, violatingRows)}
    const reporting = twoPaneMode(mode) ? [panes.after, panes.before] : [panes.main]
    const summaryItems = reporting.find(pane => pane.summary)?.summary
    // The figures as the renderer words them, which the host's filters and scope notices read, and as the bar says them.
    const counted = summaryOf(subject, summaryItemsOf(summaryItems))
    const summary = localizedOf(counted, options.definitionCatalogs, locale())
    // What the renderer draws beyond the host's Changes scope, to place its changes: none of it is hidden.
    // Each pane's own, together: a pane may draw context the other doesn't.
    const drawnContext = drawnOf(reporting[0]?.scopeContext, reporting[1]?.scopeContext)
    const {
      visibleRows,
      filter,
      counts: scopeCounts,
      hidden: scopeHidden,
    } = rowFilter(rows, subject, rowFilters, counted, changesScope, drawnContext)
    const payloads = payloadsOf({options, renderer, mode, progress, direction, highlighting, theme, reducedMotion})
    const paint = paintState({renderer, comparing, mode, progress, panes, stage: payloads})
    const controls = panes[paneKeys[0] ?? 'main'].controls
    const controlValues = valuesOf(controls, options.controlValues, settings.controlValues)
    const status = rendererState(renderer, panes, paneKeys)
    // A renderer may declare controls more than once while it loads (static ones as it connects, then the document's),
    // so what it doesn't offer is known only once it has drawn: until then its notices would come and go.
    const seededNotices = status.status === 'ready' ? state.seeded.notices : []

    const selection = selectionFor(selectedId, rows, subject, interaction.pinned)
    const selectedPath = pathsOf(selection)
    const selectRow = (id: string | null, target?: ProjectionTarget) => {
      if (!selectable) return
      interact({type: 'selected', rowId: id, target})
      request('selectedId', id)
    }
    const resolve = (target: ProjectionTarget) => resolveTarget(subject, rows, target)
    // Asks for the selection's details, which open again though the selection is the same (`useDetailCard`).
    const revealDetails = () => {
      if (selectable) interact({type: 'revealed'})
    }
    const activateAnnotation = (rowId: string) => {
      selectRow(rowId)
      revealDetails()
      // A marker only the verification drew selects its row, whose details list the rules it breaks; it isn't the embedder's.
      if (verified.byRow.has(rowId) && !placed.byRow.has(rowId)) return
      const row = rows.find(candidate => candidate.id === rowId)
      latest().onAnnotationActivate?.({rowId, targets: row ? rowTargets(row, subject) : [], annotations: placed.byRow.get(rowId) ?? []})
    }
    const seek = (to: number) => playback().seek(to)
    const metrics = options.presentation?.rendererOptions?.metrics
    const settingsForFrame = Array.isArray(metrics) ? frameOptions({...controlValues, metrics}) : controlValues
    const stage = stageOf(payloads, settingsForFrame, state.action, filter, interaction.anchors, selectedPath, annotationMarks)

    const controller: ProjectionController = {
      subject,
      comparing,
      projection,
      noChanges: noChangesOf(projection.title, nounOf(options.presentation?.noun)),
      rows,
      visibleRows,
      selectedRow: selectedId === null ? undefined : rows.find(row => row.id === selectedId),
      notices: [...(options.rendererNotice ? [options.rendererNotice] : []), ...(options.notices ?? []), ...seededNotices],
      rendererErrors: status.errors,
      theme,
      colorMode,
      themeStyle: themeStyle(theme),
      reducedMotion,
      renderer,
      renderers,
      rendererDocuments: options.rendererDocuments,
      rendererStatus: status.status,
      panes,
      renderedProgress: panes.main.rendered,
      paint,
      position,
      progress,
      holds,
      playing,
      direction,
      loop,
      durationMs: timing.durationMs,
      baseDurationMs: timing.baseDurationMs,
      speed,
      stepEnds: timing.stepEnds,
      stepPositions: timing.stepPositions,
      nextStep,
      previousStep,
      mode,
      availableModes,
      modesKnown,
      swipePosition: unit(value('swipePosition')),
      highlighting,
      scope: filters.scope,
      scopeCounts,
      scopeHidden,
      changesOnly: filters.changesOnly,
      changesScope,
      variedOnly: filters.variedOnly,
      regeneratedOnly: filters.regeneratedOnly,
      variation,
      summary,
      presence: presenceOf(subject),
      summaryFilter: filters.summaryFilter,
      connector: value('connector'),
      selectable,
      medium: mediumOf(options),
      search: filters.search,
      selectedId,
      selection,
      hoveredId: selectable ? interaction.hoveredId : null,
      detailsRequests: interaction.reveals,
      annotationMarks,
      annotationsFor: rowId => placed.byRow.get(rowId) ?? [],
      unplacedAnnotations: placed.unplaced,
      verification,
      violatingRows,
      violationsFor: rowId => {
        const row = rows.find(candidate => candidate.id === rowId)
        return row ? rowViolations(verification, row, subject) : []
      },
      controls,
      controlValues,
      legend: twoPaneMode(mode) ? (panes.after.legend ?? panes.before.legend) : panes.main.legend,
      // In two panes, After's alone, as the protocol says: Before's may describe its own revision, or arrive first.
      rendererDetails: selectionDetails(twoPaneMode(mode) ? panes.after.details : panes.main.details, selectedId),
      seek,
      seekProgress: next => seek(toPosition(unit(next))),
      play: next => playback().play(next),
      pause: () => playback().pause(),
      toggle: next => playback().toggle(next),
      nextDirection: nextDirection({...lifecycle, direction}, reducedMotion),
      togglePlayback: () => playback().togglePlayback(),
      stepForward: () => {
        if (nextStep !== undefined) seek(nextStep)
      },
      stepBack: () => {
        if (previousStep !== undefined) seek(previousStep)
      },
      setSpeed: next => {
        if (Number.isFinite(next) && next > 0) request('speed', speedRange(next))
      },
      setLoop: next => request('loop', next),
      setHolds: next => request('holds', next),
      setMode: next => request('mode', next),
      setSwipePosition: next => request('swipePosition', unit(next)),
      setHighlighting: next => request('highlighting', next),
      ...filterActions(filters, value, request),
      setConnector: next => request('connector', next),
      select: id => selectRow(id),
      selectTarget: target => {
        const resolution = resolve(target)
        const chosen = targetSelection(target, resolution)
        if (chosen) selectRow(chosen.rowId, chosen.target)
        return resolution
      },
      resolveTarget: resolve,
      activateAnnotation,
      revealDetails,
      anchorFor: (rowId, side) =>
        anchorOf(interaction.anchors, primitives.frames, selection, rowId === undefined ? selectedId : rowId, side),
      hover: id => {
        if (selectable) interact({type: 'hovered', rowId: id})
      },
      setRenderer: name => {
        if (renderers.some(entry => entry.name === name)) request('rendererName', name)
      },
      setControl: (id, next) => {
        const control = controls.find(item => item.id === id)
        if (!control || !isControlValue(control, next)) return
        const current = latest()
        if (current.controlValues === undefined) {
          primitives.setSettings(previous => ({...previous, controlValues: {...previous.controlValues, [id]: next}}))
        }
        current.onControlChange?.(id, next)
      },
      runAction: id => {
        if (!controls.some(control => control.id === id && control.type === 'action')) return
        primitives.runAction(id)
        latest().onAction?.(id)
      },
      openSource: (path, line) => latest().onOpen?.(path, line),
      stage,
    }
    const view: ShownView = {
      comparing,
      subject,
      mode,
      chosenMode,
      modesKnown,
      renderer,
      paneKeys,
      reducedMotion,
      timing,
      plan,
      playing,
      still: lifecycle.kind === 'paused' && lifecycle.armed === null && !lifecycle.stopping,
      selectedId,
      selection,
      status: status.status,
      paint,
      selectFrom: (pane, id, path) => selectRow(id, selectedTarget(pane, id, path, rows, subject)),
      activateAnnotation,
    }
    return {options, state, controller: batchActions(controller, primitives.batched), view}
  }

  return {
    read,
    /** The state a read of `options` implies (see `read`), applied to the state as it is now. */
    settle: (state: ProjectionState, options: ProjectionOptions) => settled(state, options, basics),
    /** Keeps what the last read used, as what later reads compare with first. */
    commit() {
      basics.commit()
      memos.commit()
      rowFilter.commit()
      payloadsOf.commit()
    },
  }
}
