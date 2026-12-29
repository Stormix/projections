// The driver the built-in checks present and measure a renderer through, and the options of a run.
import type {Comparison, Extraction} from '@githubnext/projections-schemas'
import type {ComparisonMode, FilterPayload, RendererFocus, RendererOptions} from '@githubnext/projections-renderer-sdk/protocol'
import type {CheckId, CheckResult, ProbeCall, StageHighlighting, StageSeek, StageState, StageSubject} from '../types.js'

/**
 * How `runChecks` presents and measures a renderer: the stage's operations, so the same checks run in the Inspector's
 * fixtures mode and in Playwright. `load` and `seek` resolve once the renderer has painted.
 */
export interface CheckDriver {
  /** Presents a subject with the scenario's renderer and resolves once it has painted `progress`. */
  /** Presents a subject; `comparisonMode: 'diff'` presents a comparison as one static diff, without progress. */
  load: (
    subject: StageSubject,
    options: {
      progress: number
      width?: number
      /** A fixed frame height, as a host that sizes its frames gives one; by default the frame follows the renderer. */
      height?: number
      highlighting?: StageHighlighting
      comparisonMode?: ComparisonMode
      /** The host's color mode; light unless a check asks for dark. */
      colorMode?: 'light' | 'dark'
      /** Present in the open frame when it can (see `StageLoad.reuse`). */
      reuse?: boolean
      /** One held pane of side by side or swipe, as a host presents each at progress 0 or 1 (see `StageLoad.pane`). */
      pane?: 'before' | 'after'
      /** `false` presents it in a view where nothing can be selected (see `StageLoad.selectable`). */
      selectable?: boolean
      /** `static` presents it as a still image, where nothing can be pressed (see `StageLoad.medium`). */
      medium?: 'interactive' | 'static'
      /** The host's scope, summary filter and find, sent with `init` (see `StageLoad.filter`): `changesOnly` for Changes. */
      filter?: FilterPayload
      /** Theme tokens the host adds, such as what it overlays at the frame's foot (see `StageLoad.tokens`). */
      tokens?: Record<string, string>
      /** The host's focus for the opening view, sent in `init` (see `StageLoad.focus`); none by default. */
      focus?: RendererFocus
    },
  ) => Promise<StageState>
  seek: (progress: number, options?: StageSeek) => Promise<StageState>
  select: (id: string | null) => void | Promise<void>
  hover: (id: string | null) => void | Promise<void>
  /**
   * Invokes one of the renderer's action controls, as a host's button does (such as the kit's `zoom-in`). A driver
   * without it leaves out the parts of checks that act through controls.
   */
  action?: (id: string) => void | Promise<void>
  /**
   * Sends the host's scope, summary filter and find to the open presentation, as a host does when the person switches
   * between Changes and All. A driver without it leaves out the checks that switch scope (`scope-switch`).
   */
  filter?: (payload: FilterPayload) => void | Promise<void>
  state: () => StageState | Promise<StageState>
  measure: <T = unknown>(call: ProbeCall, args?: unknown) => Promise<T>
  /** The default comparison with no options. */
  compare: (before: Extraction, after: Extraction) => Promise<Comparison>
  sleep: (ms: number) => Promise<void>
}

/** The options of `runChecks`: which checks to run, their limits, and a callback for each result as it arrives. */
export interface CheckOptions {
  /** Which checks to run; all by default. */
  checks?: readonly CheckId[]
  /** Most entities hovered and selected by the affordance check. */
  maxEntities?: number
  /** Width of the phone viewport, in CSS pixels. */
  phoneWidth?: number
  /** The wider frames `stage-overflow` measures, in CSS pixels (`stageOverflowWidths` by default). */
  stageWidths?: readonly number[]
  /**
   * The renderer options the driver presents the subject with (a definition's `presentation.rendererOptions`), for
   * checks that depend on what they ask the renderer to draw: a `relationships` option naming one relationship kind
   * (the built-in graph renderers' **Relationships**), or `showRelationships: false`, limits which relationships the
   * relationships check expects.
   */
  rendererOptions?: RendererOptions
  /**
   * The subject's renderer is a built-in one, not the definition's own: checks of the renderer's own craft
   * (`ownCraftChecks`) don't run unless `checks` names them, since only the built-in's maintainers can act on what
   * they find, and its harness holds it to them. `projections check` of a definition that names a built-in sets it.
   */
  builtInRenderer?: boolean
  /** Called as each check finishes. */
  onResult?: (result: CheckResult) => void
  /** Called as each check starts, so a caller can say which one is running. */
  onStart?: (id: CheckId) => void
  /**
   * Called once the subject's first load, which reads the renderer's comparison modes before any check, has finished,
   * with how long it took: one render on this machine, which a caller can size its time for the checks by.
   */
  onLoaded?: (durationMs: number) => void
}
