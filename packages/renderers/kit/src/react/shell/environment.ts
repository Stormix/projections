// The environment a kit renderer presents in, as the host last sent it (in `init`, or an `environment` message since).
import type {RendererEnvironment} from '@githubnext/projections-renderer-sdk/protocol'

/**
 * The environment `source` carries, with only the fields that say something: its pane, sizing, a view where nothing can
 * be selected, a static medium and the words from catalogs (`messages`, which `localizedProjection` reads). Undefined
 * before the host sends one.
 */
export function presentedEnvironment(source: RendererEnvironment | undefined): RendererEnvironment | undefined {
  if (!source) return undefined
  const {theme, reducedMotion, locale, pane, sizing, selectable, medium, messages} = source
  return {
    theme,
    reducedMotion,
    locale,
    ...(pane ? {pane} : {}),
    ...(sizing ? {sizing} : {}),
    ...(selectable === false ? {selectable: false} : {}),
    ...(medium === 'static' ? {medium} : {}),
    ...(messages ? {messages} : {}),
  }
}
