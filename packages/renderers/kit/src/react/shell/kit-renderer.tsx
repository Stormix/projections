import {presentedEnvironment} from './environment.js'
import {useCallback, useEffect, useMemo, useRef, type ComponentProps, type ComponentType, type KeyboardEvent, type ReactNode} from 'react'
import {interactionCapabilities} from '@githubnext/projections-renderer-sdk/interactions'
import {useRenderer} from '@githubnext/projections-renderer-sdk/react'
import {sideAbsent, subjectPresence, type SummaryNouns} from '@githubnext/projections-renderer-sdk/presentation'
import {AbsentDomain} from '../absent.js'
import {NoChanges} from '../no-changes.js'
import {RendererBoundary} from '../components.js'
import {LegendContext} from '../legend-context.js'
import {SentenceSplitterProvider} from '../sentence-splitter.js'
import {DrawnContext, useDrawnReport} from '../drawn-report.js'
import {DefinedFieldPhrases, DefinedKindNouns, KindNouns, TouchedRows} from '../kind-nouns.js'
import {isChanged} from '../../emphasis.js'
import {declaredKindNoun, refinedNouns} from '../../summary.js'
import {declaredFieldPhrase} from '../../field-phrases.js'
import {useDocumentModel, useTimeline} from './document.js'
import {useLocalizedProjection} from './definition-words.js'
import {
  ContentAspect,
  ContentWidth,
  FrameFill,
  FrameSizing,
  FrameViewport,
  PaintGate,
  Selectable,
  Medium,
  Comparing,
  HeldPane,
  DiffEmphasis,
  StageCover,
  StageInset,
  StageMaxHeight,
  stageInsetOf,
  useFrameFill,
  StageInsetBottom,
  StageInsetTop,
} from './frame.js'
import {useStageCoverOf} from './cover.js'
import type {MountOptions, RendererProps} from './props.js'
import {
  useAspectReport,
  useWidthReport,
  useDeclaredControls,
  useFrameFillReport,
  useLegendReport,
  usePaintAcknowledgement,
  useStepsReport,
} from './reports.js'
import {focusContainers, focusedIds} from '../../focus.js'
import {showsNoChanges} from '../../scope.js'
import type {ComparisonModel} from '../../model.js'
import {partOwners} from '../../scope-filter.js'
import {ScopeKeptContext, useScopeContextReport, useScopeView} from './scope.js'
import {ScopeLandingContext, ScopeSwitchContext, useScopeGlide} from './scope-glide.js'
import {useFocusProbe, useHostFilter} from './focus.js'
import {useOpeningReveal} from './opening-reveal.js'
import {useSelection} from './selection.js'
import {useSummaryReport} from './summary.js'
import {useDetailsReport} from './details.js'
import {uncheckedSurfacesAttribute} from '../../surfaces.js'
import {stateHeight} from '../../constants/react.js'
import {KitMessagesContext, RendererMessagesContext, statusRoom, useFrameMessages, useKitMessage, type RendererWords} from '../messages.js'

const ignoreSelect = () => undefined

/** Connects a kit renderer component to its host through the renderer frame protocol. */
export function KitRenderer({
  component: Renderer,
  options,
}: {
  component: ComponentType<RendererProps>
  options: MountOptions<RendererWords>
}) {
  const interactive = options.interactions !== false
  const listeners = useRef(new Set<(id: string) => void>())
  // The kit reads a change's context (`changesScope`) and the comparison's groups, so its renderers are sent them.
  const capabilities = {
    context: true,
    groups: true,
    ...(interactive ? interactionCapabilities : {}),
    // A renderer that says how the Changes scope reaches it honors the scope the filter carries.
    ...(interactive && options.scope ? {changesScope: true} : {}),
    ...options.capabilities,
    ...(options.controls ? {controls: [...options.controls]} : {}),
  }
  // Whether the paint gate holds the acknowledgement now (`usePaintAcknowledgement`), which the client asks after a resize.
  const holdingRef = useRef<() => boolean>(() => false)
  const renderer = useRenderer({
    capabilities,
    ...(options.accepts ? {accepts: options.accepts} : {}),
    acknowledge: false,
    // Acknowledged again after a resize only while nothing holds the acknowledgement: what the resize lays out again
    // acknowledges as it releases it.
    acknowledgeResizes: () => !holdingRef.current(),
    onAction: id => {
      for (const listener of listeners.current) listener(id)
    },
  })
  const onAction = useCallback((listener: (id: string) => void) => {
    listeners.current.add(listener)
    return () => {
      listeners.current.delete(listener)
    }
  }, [])
  const {client, init, selection, selectionVersion} = renderer
  const {controls, declareControls, setControl} = useDeclaredControls(client, options.controls, renderer.options)
  const hold = usePaintAcknowledgement(client, init, renderer.progress, holdingRef)
  const root = useRef<HTMLDivElement>(null)
  const {filling, fill} = useFrameFillReport(client, root)
  const reportAspect = useAspectReport(client)
  const reportWidth = useWidthReport(client)
  const model = useDocumentModel(init)
  const resolved = model && !(model.model instanceof Error) ? model.model : undefined
  const owners = useMemo(() => partOwners(resolved), [resolved])
  const partOf = useCallback((id: string) => owners.get(id), [owners])
  // In a view where nothing can be selected (the host says so for every pane alike), clicks and hover select nothing.
  // The host's latest environment, else the one its `init` carried.
  const frameEnvironment = renderer.environment ?? init
  const selectable = frameEnvironment?.selectable !== false
  const selecting = useSelection(client, {selection, selectionVersion}, root, interactive, partOf, selectable)
  const selected = selectable ? selecting.selected : null
  const {setSelection} = selecting
  const onSelect = selectable ? selecting.onSelect : ignoreSelect
  const onOpen = useCallback((path: string, line?: number) => client?.open(path, line), [client])
  const onError = useCallback((message: string) => client?.error(message), [client])
  const requestDocument = useCallback(
    (name: string) => client?.requestDocument(name) ?? Promise.reject(new Error('The renderer is not connected')),
    [client],
  )
  const reportLegend = useLegendReport(client)
  const reportSteps = useStepsReport(client)
  // The renderer's words for its kinds: computed from the whole document when it gives `nounsOf`, so the summary bar's
  // words don't depend on whether the picture is drawn (`NoChanges`) or what the Changes scope shows.
  const documentNouns = useMemo((): SummaryNouns | undefined => {
    // Only from the document `init` names: a reused frame's new `init` arrives a render before its model.
    if (!options.nounsOf || !init || !resolved || model?.init !== init) return options.nouns
    // The document's words refine the renderer's static ones (`refinedNouns`).
    return refinedNouns(options.nouns, options.nounsOf({init, model: resolved, controls, rendererName: init.projection.renderer}))
  }, [options, init, resolved, model, controls])
  const summaryOptions = useMemo(() => ({facts: options.facts, nouns: documentNouns}), [options.facts, documentNouns])
  const declareNouns = useSummaryReport(client, init, summaryOptions, onError, {
    model: model && model.init === init ? model.model : undefined,
    controls,
  })
  const pane = frameEnvironment?.pane
  // A kind's declared words for the renderer's own text (a fold's `48 tables removed`), as the summary bar words its
  // count; none where neither the definition nor the renderer declares them (`kindCountText`).
  // The definition's own text in the frame's language, from the catalogs the host sends (`localizedProjection`).
  const projection = useLocalizedProjection(init?.projection, frameEnvironment)
  const definitionKinds = projection?.kinds
  const kindIcons = useMemo(
    () => new Map(Object.entries(definitionKinds ?? {}).flatMap(([kind, entry]) => (entry.icon ? [[kind, entry.icon] as const] : []))),
    [definitionKinds],
  )
  const nouns = useCallback((kind: string) => declaredKindNoun(kind, definitionKinds, documentNouns), [definitionKinds, documentNouns])
  // The definition's own words, apart from the renderer's: a card's kind line says them first (`useKindLabel`).
  const definedNouns = useCallback((kind: string) => declaredKindNoun(kind, definitionKinds), [definitionKinds])
  const definedPhrases = useCallback((kind: string, field: string) => declaredFieldPhrase(kind, field, definitionKinds), [definitionKinds])
  // The entity rows each changed relationship starts or ends at, so a card grid keeps their cards out of its bands.
  const touched = useMemo(() => {
    const rows = new Set<string>()
    for (const row of resolved?.relationships ?? []) {
      if (!isChanged(row)) continue
      for (const side of ['before', 'after'] as const) {
        const item = row[side]
        if (!item || !resolved) continue
        for (const end of [item.from, item.to]) {
          const id = resolved.entityRow[side].get(end)
          if (id !== undefined) rows.add(id)
        }
      }
    }
    return rows
  }, [resolved])
  const environment = useMemo(() => presentedEnvironment(frameEnvironment), [frameEnvironment])
  const sizing = frameEnvironment?.sizing
  const tokens = frameEnvironment?.theme.tokens
  const stageInset = stageInsetOf(tokens)
  const stageInsetTop = stageInsetOf(tokens, 'stage-inset-top')
  const stageInsetBottom = stageInsetOf(tokens, 'stage-inset-bottom')
  const stageMaxHeight = tokens?.['stage-max-height']
  const stageCover = useStageCoverOf(tokens?.['stage-cover'])
  const automatic = (options.steps ?? 'schedule') === 'schedule'
  const stepSlots = useMemo(() => (options.stepSlots ? {of: options.stepSlots, controls} : undefined), [options.stepSlots, controls])
  const filter = useHostFilter(renderer.filter)
  const {scope, document} = useScopeView(resolved, filter, model, options.scope, init?.projection.renderer, nouns)
  const reportKept = useScopeContextReport(client, resolved, options.scope, init?.projection.renderer)
  // A switch between Changes and All moves the page from the old scope's view to the new one's, once the page draws a
  // view (`content`): not the placeholder it shows until the host's first document is modeled.
  const {reportLanding, subscribeSwitch} = useScopeGlide(root, client, scope, frameEnvironment, Boolean(model))
  const {comparing, diff, position, schedule, highlighting, emphasis, sign} = useTimeline(
    init,
    document,
    {progress: renderer.progress, pane},
    automatic,
    reportSteps,
    stepSlots,
  )
  // A held pane is a static comparison of its own revision: the kit's change marks draw it so (`HeldPane`).
  const held = comparing && !diff ? pane : undefined
  useDetailsReport(client, options.details, {document: model, init, selected, partOf, controls, held})
  useEffect(() => {
    if (model?.model instanceof Error) onError(model.model.message)
  }, [model, onError])
  const focus = init?.focus
  const focused = useMemo(() => focusedIds(resolved, focus), [resolved, focus])
  const containers = useMemo(
    () => (focus?.id !== undefined && resolved ? focusContainers(resolved, focus.id) : undefined),
    [resolved, focus],
  )
  useOpeningReveal(root, focused, resolved, containers, client, subscribeSwitch)
  const reportDrawn = useDrawnReport(client, init, useFocusProbe(root, focus?.id, containers))

  const presence = useMemo(
    () =>
      init &&
      (init.mode === 'comparison' ? subjectPresence({before: init.before, after: init.after}) : subjectPresence({after: init.extraction})),
    [init],
  )
  // A held pane (`held`) or an extraction of a revision without what the projection describes says so rather than
  // drawing it empty. It draws `AbsentDomain` in place of the renderer, so it takes none of the pane's change marks.
  const absentSide = init?.mode === 'comparison' ? held : undefined
  const absent =
    presence !== undefined &&
    options.absent !== 'renderer' &&
    (init?.mode === 'extraction' || held !== undefined) &&
    sideAbsent(presence, absentSide)

  // The Changes scope of a comparison without changes says so (`showsNoChanges`) rather than drawing nothing.
  const unchanged = showsNoChanges(resolved, filter)

  // The kit's words, with the renderer's own replacements.
  const {messages, rendererWords} = useFrameMessages(options, renderer.environment, init)

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || selected === null) return
    if (event.target instanceof Element && event.target.closest('input, select, textarea')) return
    setSelection(null)
  }
  const content = () => {
    if (renderer.failure) return <Failure title="failure.not-connected" message={renderer.failure} />
    if (!init || !model || !presence) return <div className="pk-waiting" aria-busy="true" />
    if (model.model instanceof Error) return <Failure title="failure.comparison" message={model.model.message} />
    if (absent) {
      return (
        <FrameFill value={fill}>
          <AbsentPane presence={presence} side={absentSide} noun={options.subjectNoun} label={options.subjectLabel} />
        </FrameFill>
      )
    }
    if (unchanged) {
      return (
        <FrameFill value={fill}>
          <StatePane>
            <NoChanges projection={projection ?? init.projection} />
          </StatePane>
        </FrameFill>
      )
    }
    return (
      <ContentAspect value={reportAspect}>
        <ContentWidth value={reportWidth}>
          <FrameFill value={fill}>
            <FrameSizing value={sizing}>
              <FrameViewport value={renderer.viewport}>
                <StageInset value={stageInset}>
                  <StageCover value={stageCover}>
                    <StageMaxHeight value={stageMaxHeight}>
                      <PaintGate value={hold}>
                        <RendererBoundary resetKey={init} onError={onError}>
                          <LegendContext value={reportLegend}>
                            <KindNouns value={nouns}>
                              <DefinedKindNouns value={definedNouns}>
                                <DefinedFieldPhrases value={definedPhrases}>
                                  <TouchedRows value={touched}>
                                    <Renderer
                                      init={init}
                                      model={document!.model as ComparisonModel}
                                      comparing={comparing}
                                      diff={diff}
                                      comparisonMode={init.mode === 'comparison' ? init.comparisonMode : undefined}
                                      pane={pane}
                                      focusRequest={focus}
                                      scope={scope}
                                      filtered={filter !== undefined}
                                      presence={presence}
                                      progress={position.progress}
                                      highlighting={highlighting}
                                      emphasis={emphasis}
                                      sign={sign}
                                      direction={position.direction}
                                      schedule={schedule}
                                      rendererName={init.projection.renderer}
                                      selectedId={selected}
                                      selectionVersion={selectionVersion}
                                      hoveredId={renderer.hovered}
                                      onSelect={onSelect}
                                      onOpen={onOpen}
                                      reportSteps={reportSteps}
                                      controls={controls}
                                      kindIcons={kindIcons}
                                      declareControls={declareControls}
                                      setControl={setControl}
                                      onAction={onAction}
                                      reportLegend={reportLegend}
                                      declareNouns={declareNouns}
                                      options={renderer.options}
                                      viewport={renderer.viewport}
                                      reducedMotion={renderer.environment?.reducedMotion ?? init.reducedMotion}
                                      locale={renderer.environment?.locale ?? init.locale}
                                      colorMode={renderer.environment?.theme.colorMode ?? init.theme.colorMode}
                                      environment={environment!}
                                      requestDocument={requestDocument}
                                    />
                                  </TouchedRows>
                                </DefinedFieldPhrases>
                              </DefinedKindNouns>
                            </KindNouns>
                          </LegendContext>
                        </RendererBoundary>
                      </PaintGate>
                    </StageMaxHeight>
                  </StageCover>
                </StageInset>
              </FrameViewport>
            </FrameSizing>
          </FrameFill>
        </ContentWidth>
      </ContentAspect>
    )
  }
  return (
    <div
      ref={root}
      role="presentation"
      className="pk"
      data-renderer={options.name}
      data-fill={filling ? '' : undefined}
      data-mode={init?.mode}
      data-comparison-mode={diff ? 'diff' : undefined}
      data-pane={held}
      data-progress={init ? position.progress : undefined}
      data-highlighting={init ? position.highlighting : undefined}
      data-scope={scope ? 'changes' : undefined}
      data-reduced-motion={renderer.environment?.reducedMotion ? 'true' : undefined}
      data-selectable={selectable ? undefined : 'false'}
      {...(options.uncheckedSurfaces ? {[uncheckedSurfacesAttribute]: JSON.stringify(options.uncheckedSurfaces)} : {})}
      {...statusRoom(messages)}
      onKeyDown={onKeyDown}
    >
      <StageInsetTop value={stageInsetTop}>
        <StageInsetBottom value={stageInsetBottom}>
          <Selectable value={selectable}>
            <Medium value={environment?.medium ?? 'interactive'}>
              <Comparing value={comparing}>
                <HeldPane value={held}>
                  <DiffEmphasis value={diff || held ? highlighting : undefined}>
                    <DrawnContext value={reportDrawn}>
                      <ScopeKeptContext value={reportKept}>
                        <ScopeLandingContext value={reportLanding}>
                          <ScopeSwitchContext value={subscribeSwitch}>
                            <KitMessagesContext value={messages}>
                              <RendererMessagesContext value={rendererWords}>
                                <SentenceSplitterProvider splitter={options.sentenceSplitter}>{content()}</SentenceSplitterProvider>
                              </RendererMessagesContext>
                            </KitMessagesContext>
                          </ScopeSwitchContext>
                        </ScopeLandingContext>
                      </ScopeKeptContext>
                    </DrawnContext>
                  </DiffEmphasis>
                </HeldPane>
              </Comparing>
            </Medium>
          </Selectable>
        </StageInsetBottom>
      </StageInsetTop>
    </div>
  )
}

/** A state drawn in place of the renderer, filling the frame so it sits centred in a pane as tall as the other. */
function StatePane({children}: {children: ReactNode}) {
  useFrameFill(stateHeight)
  return children
}

/** An absent revision's state (`StatePane`). */
function AbsentPane(props: ComponentProps<typeof AbsentDomain>) {
  return (
    <StatePane>
      <AbsentDomain {...props} />
    </StatePane>
  )
}

function Failure({title, message}: {title: 'failure.not-connected' | 'failure.comparison'; message: string}) {
  const words = useKitMessage(title)
  return (
    <div role="alert" className="error-state">
      <h3>{words}</h3>
      <p>{message}</p>
    </div>
  )
}
