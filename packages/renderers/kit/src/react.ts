// The renderer kit's React entry: the renderer shell (`mountRenderer`), the graph canvas, presentation and layout
// components, and the hooks. React and react-dom are peer dependencies. Everything framework-free is the kit's main
// entry (src/index.ts), which a React renderer imports beside this one.
export {
  type DetailsContext,
  type DetailsOf,
  type RendererExtraction,
  type RendererProps,
  type MountOptions,
  type StepSlotsOf,
  type ViewOptions,
} from './react/shell/props.js'
export {mountRenderer, useControlActions} from './react/shell/mount.js'
export {KitRenderer} from './react/shell/kit-renderer.js'
export {
  defineMessages,
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- The 0.13.0 export stays until it is removed.
  exportedUseKitMessage as useKitMessage,
  useKitMessages,
  type RendererCatalog,
  type RendererWords,
} from './react/messages.js'
export {
  useFrameFill,
  useFrameSizing,
  useFrameViewport,
  useStageInset,
  useStageInsetTop,
  useStageInsetBottom,
  useStageCover,
  useStageHeightCap,
  useContentAspect,
  useContentWidth,
  usePaintGate,
  usePaintHold,
  useSelectable,
  useMedium,
  Interactive,
  HeldPane,
  useHeldPane,
  Comparing,
  useComparing,
  statusRoomFor,
  useDiffEmphasis,
} from './react/shell/frame.js'
export * from './react/select-control.js'
export * from './react/components.js'
export * from './react/absent.js'
export * from './react/no-changes.js'
export * from './react/shared-scale.js'
export * from './react/categories.js'
export * from './react/chip.js'
export * from './react/chips.js'
export * from './react/http-route.js'
export * from './react/status-tab.js'
export * from './react/generated.js'
export * from './react/diff-components.js'
export {ChangeArrow, Replacement, wrappedReplacementAttribute, type ChangeArrowLayout} from './react/replacement.js'
export {ReplacedBy} from './react/replaced-by.js'
export {ListChangeMark} from './react/value-change-parts.js'
export * from './react/facts.js'
export {ProseDiff} from './react/prose-diff.js'
export {PassageDiff} from './react/passage-diff.js'
export {SentenceSplitterProvider, useSentenceSplitter} from './react/sentence-splitter.js'
export * from './react/fields.js'
export * from './react/matrix-grid.js'
export * from './react/icons.js'
export {ChangeSign, signIcons} from './react/change-sign.js'
export {CardIconGlyph} from './react/graph-canvas/card-icon.js'
export {SvgHttpMethod, SvgHttpMethodChange} from './react/graph-canvas/svg-http-method.js'
export {Fold, useFolds, type FoldWords} from './react/fold.js'
export {Control, type ControlProps} from './react/control.js'
export {useScopeKept} from './react/shell/scope.js'
export {useScopeLanding} from './react/shell/scope-glide.js'
export {captureGlide, playGlide, stopGlide, type GlideCapture} from './react/scope-glide.js'
export {useScopeMorph, useViewMorph, type ViewMorph, type ViewMorphing, type ViewMorphOptions} from './react/view-morph.js'
export {useLaidOutScope, type LaidOutScope} from './react/scope-layout.js'
export {keptViewStyle, useHeldScale, useKeptView, type CameraOffset, type KeptViewOptions} from './react/scope-camera.js'
export {scopeLayoutMachine, scopeLayoutStart, type ScopeLayout, type ScopeLayoutEvent} from './react/scope-layout-lifecycle.js'
export {useMassFolds, type MassFolding} from './react/mass-folds.js'
export {DefinedFieldPhrases, DefinedKindNouns, KindNouns, useKindLabel, useKindNoun} from './react/kind-nouns.js'
export {IdentifierText} from './react/identifiers.js'
export {LabelText} from './react/label-text.js'
export {HaloText, haloTextHalo, haloTextInk} from './react/halo-text.js'
export {BreakableText} from './react/breakable.js'
export * from './react/layout-components.js'
export type {GroupCount} from './react/group-count.js'
export * from './react/type.js'
export {SlantedHeading, useSlantedHeadings} from './react/slanted-headings.js'
export {DataTable, useTableProps} from './react/data-table.js'
export {LineLimitedText} from './react/line-limit.js'
export type {LineLimitedTextProps} from './react/line-limit.js'
export type {DataTableColumn, DataTableProps, TableAlign, TablePropsSource, TableStatusPlacement} from './react/data-table.js'
export {graphCanvasControls, graphCanvasPace, graphEntityLimit} from './react/graph-canvas/props.js'
export type {GraphAnchor, GraphCanvasProps} from './react/graph-canvas/props.js'
export {GraphCanvas} from './react/graph-canvas/canvas.js'
export {CompactCard, CompactCardFace, type CompactCardFaceProps, type CompactCardProps} from './react/graph-canvas/compact-card.js'
export {EdgeOrigins, edgeOriginRadius, type EdgeOrigin} from './react/graph-canvas/edge-origins.js'
export {CardChangeMarks, cardCornerRadius, plainBorderProps} from './react/graph-canvas/card-change.js'
export {useBorderWidths} from './react/border.js'
export {useDomainIndex} from './react/domain.js'
export {useFitScale} from './react/fit.js'
export {useCoveredPadding, useScrolledPadding} from './react/covered-padding.js'
export {useLegend} from './react/legend.js'
export {DrawnContext, useDrawnItem, useDrawnPart, useDrawnWithin} from './react/drawn-report.js'
export {useSummaryNouns} from './react/summary.js'
export {useOpeningFloor, useScrollAnchor, useStageZoom} from './react/zoom.js'
export {shownChange, shownTextChange, shownValue, type ValueNode} from './react/shown-value.js'
