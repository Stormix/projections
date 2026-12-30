import {diffEmphasis, frameMessages} from '@githubnext/projections-renderer-sdk/presentation'
import type {
  FrameMessages,
  InitPayload,
  ProgressPayload,
  RendererEnvironment,
  RendererFocus,
  RendererTheme,
} from '@githubnext/projections-renderer-sdk/protocol'
import type {ComparisonMode, Side} from '../modes.js'
import type {RendererEntry} from '../registry.js'
import {locale, viewSelectable} from './environment.js'
import {selector, type Selector} from './memo.js'
import type {Highlighting, ProjectionOptions} from './types.js'

type Kinds = NonNullable<ProjectionOptions['presentation']>['kinds']
type Noun = NonNullable<ProjectionOptions['presentation']>['noun']

export interface RendererPayloadsInput {
  options: ProjectionOptions
  renderer: RendererEntry | undefined
  mode: ComparisonMode
  progress: number
  direction: 1 | -1
  highlighting: Highlighting
  theme: RendererTheme
  reducedMotion: boolean
}

/** What the stage sends its renderers (see `createRendererPayloads`). */
export interface RendererPayloads {
  progressPayload: ProgressPayload
  diffProgress: ProgressPayload | undefined
  endpoints: Record<Side, ProgressPayload>
  environment: RendererEnvironment
  init: InitPayload
  /**
   * The init side by side and swipe send their panes: `init` itself in every mode but diff, where it is the one a kept
   * before pane holds while diff shows, so it is up to date, and needn't start over, when one of them shows again.
   */
  pairedInit: InitPayload
}

/**
 * What the stage sends its renderers: the init payload, the environment, the progress (with its change emphasis), the
 * endpoints side by side and swipe show, and a static diff's progress. A selector: each payload keeps its identity while
 * what it is made of does, so a frame is sent a message only when something in it changed.
 */
export function createRendererPayloads(): Selector<[RendererPayloadsInput], RendererPayloads> {
  return selector(({memo, byValue, cell}) => {
    // A focus is part of the document a renderer is sent, so a new one is a new init; compared by value, as kinds are.
    const focusOf = byValue<RendererFocus | undefined>()
    const kindsOf = byValue<Kinds>()
    const nounOf = byValue<Noun>()
    const progressOf = memo((progress: number, comparing: boolean, highlighting: Highlighting, direction: 1 | -1): ProgressPayload => ({
      progress,
      highlighting: emphasisOf(comparing, highlighting, progress),
      direction,
    }))
    const diffProgressOf = memo((touched: boolean, endpointHighlighting: number): ProgressPayload | undefined =>
      touched ? {progress: 1, highlighting: endpointHighlighting, direction: 1} : undefined,
    )
    const endpointsOf = memo((endpointHighlighting: number): Record<Side, ProgressPayload> => ({
      before: {progress: 0, highlighting: endpointHighlighting, direction: 1},
      after: {progress: 1, highlighting: endpointHighlighting, direction: 1},
    }))
    // Whether the view is selectable is the view's, not a pane's: every frame is sent the same environment.
    const environmentOf = memo(
      (
        theme: RendererTheme,
        reducedMotion: boolean,
        selectable: boolean,
        staticMedium: boolean,
        messages: FrameMessages | undefined,
        viewerLocale: string,
      ): RendererEnvironment => ({
        theme,
        reducedMotion,
        locale: viewerLocale,
        ...(selectable ? {} : {selectable: false}),
        ...(staticMedium ? {medium: 'static' as const} : {}),
        ...(messages ? {messages} : {}),
      }),
    )
    // The definition's catalogs of the viewer's chain, made again only when the catalogs or the locale change.
    const messagesOf = memo(frameMessages)
    // Theme and motion changes reach renderers as environment messages, not a new init: the init takes the environment
    // of the call that makes it, and isn't remade when only the environment changes. Its catalogs (`messages`) stay out
    // of it: a pane sent a kept init again (switching to diff and back) would otherwise bring back the catalogs of its
    // day over the environment's (`RendererFrame.setInit`), which always carries them.
    let environment: {theme: RendererTheme; reducedMotion: boolean; selectable?: false; medium?: 'static'}
    const initOf = (
      subject: ProjectionOptions['subject'],
      id: string,
      title: string,
      declared: string | undefined,
      name: string | undefined,
      kinds: Kinds,
      noun: Noun,
      focus: RendererFocus | undefined,
      diff: boolean,
    ): InitPayload => {
      const base = {
        projection: {id, title, renderer: declared ?? name ?? '', ...(kinds ? {kinds} : {}), ...(noun ? {noun} : {})},
        ...(focus ? {focus} : {}),
        ...environment,
        locale: locale(),
      }
      return subject.mode === 'extraction'
        ? {...base, mode: 'extraction', extraction: subject.extraction}
        : {
            ...base,
            mode: 'comparison',
            before: subject.before,
            after: subject.after,
            comparison: subject.comparison,
            ...(subject.review ? {review: subject.review} : {}),
            ...(diff ? {comparisonMode: 'diff' as const} : {}),
          }
    }
    // One memo for each, so switching between diff and another mode keeps both inits: a pane sent one of them again
    // isn't sent a new one.
    const pairedInitOf = memo(initOf)
    const diffInitOf = memo(initOf)
    const resultOf = memo(
      (
        progressPayload: ProgressPayload,
        diffProgress: ProgressPayload | undefined,
        endpoints: Record<Side, ProgressPayload>,
        rendererEnvironment: RendererEnvironment,
        init: InitPayload,
        pairedInit: InitPayload,
      ): RendererPayloads => ({progressPayload, diffProgress, endpoints, environment: rendererEnvironment, init, pairedInit}),
    )
    // A static diff gets no scrubbing progress. Turning highlighting off reaches it as one progress at 1 with no emphasis;
    // once that was sent, turning it back on sends full emphasis again.
    const diffHighlightingChanged = cell(false)
    return ({options, renderer, mode, progress, direction, highlighting, theme, reducedMotion}) => {
      const {subject, projection} = options
      const comparing = subject.mode === 'comparison'
      const endpointHighlighting = comparing && highlighting !== 'off' ? 1 : 0
      const touched = mode === 'diff' && (!endpointHighlighting || diffHighlightingChanged.read())
      diffHighlightingChanged.write(touched)
      // A picture is never selectable (`viewSelectable`).
      const selectable = viewSelectable(options)
      const staticMedium = options.medium === 'static'
      // The viewer's locale, read once, so the environment and its catalogs are made again when it changes.
      const viewerLocale = locale()
      const messages = messagesOf(options.definitionCatalogs, viewerLocale)
      environment = {
        theme,
        reducedMotion,
        ...(selectable ? {} : {selectable: false as const}),
        ...(staticMedium ? {medium: 'static' as const} : {}),
      }
      const document = [
        subject,
        projection.id,
        projection.title,
        projection.renderer,
        renderer?.name,
        kindsOf(options.presentation?.kinds),
        nounOf(options.presentation?.noun),
        focusOf(options.focus),
      ] as const
      const pairedInit = pairedInitOf(...document, false)
      return resultOf(
        progressOf(progress, comparing, highlighting, direction),
        diffProgressOf(touched, endpointHighlighting),
        endpointsOf(endpointHighlighting),
        environmentOf(theme, reducedMotion, selectable, staticMedium, messages, viewerLocale),
        mode === 'diff' ? diffInitOf(...document, true) : pairedInit,
        pairedInit,
      )
    }
  })
}

/** How strongly changes are emphasised: not at all off or without a comparison, fully on, else as the progress eases it. */
function emphasisOf(comparing: boolean, highlighting: Highlighting, progress: number): number {
  if (!comparing || highlighting === 'off') return 0
  return highlighting === 'on' ? 1 : diffEmphasis(progress)
}
