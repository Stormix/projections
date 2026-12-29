// The frame a renderer runs in: protocol version and limits, envelope, environment, fragment and content security policy.
import type {KindColor} from '@githubnext/projections-schemas'
import type {FrameMessages} from './frame-messages.js'
export {rendererLimits} from '../constants.js'

/**
 * Renderer frame protocol, version 0.
 *
 * A renderer is a static web bundle that the host loads into
 * `<iframe sandbox="allow-scripts">` (an opaque origin) served with a content
 * security policy that includes `connect-src 'none'`. The host and the
 * renderer exchange `postMessage` envelopes that carry the protocol tag and a
 * per-frame channel nonce, which the host passes in the frame URL fragment.
 */
export const rendererProtocolVersion = 0 as const

/**
 * The fields every protocol message carries. A message whose version or channel doesn't match is not part of this
 * conversation, and both sides ignore it.
 */
export interface Envelope {
  /** The protocol version, `rendererProtocolVersion`. */
  projections: typeof rendererProtocolVersion
  /** The frame's channel nonce from the URL fragment: 16 to 128 letters, digits, `_` or `-`. */
  channel: string
}

/** Whether the host is in light or dark mode; renderers draw in the same mode. */
export type ColorMode = 'light' | 'dark'

/**
 * Host theme. Tokens are CSS values keyed by name without the leading
 * dashes, for example `{"color-fg": "#1f2328"}`; `applyEnvironment` exposes
 * them to renderer CSS as `--projections-<name>`.
 */
export interface RendererTheme {
  /** The host's color mode, which `applyEnvironment` sets as the document's `color-scheme`. */
  colorMode: ColorMode
  /**
   * Token values by name, at most `rendererLimits.themeTokens`, each at most `rendererLimits.tokenLength` characters;
   * `icon-*` tokens hold icon values (`isIconValue`). Read them through `resolveThemeTokens`, which fills in defaults.
   */
  tokens: Record<string, string>
  /** The token set the host follows (`themeTokenSetVersion`). Missing tokens fall back to that set's defaults. */
  version?: number
}

/** The projection a renderer presents, as `init` names it. */
export interface RendererProjection {
  /** The projection definition's ID, stable across documents of the same projection. */
  id: string
  /** The definition's title, for headings and accessible names. */
  title: string
  /**
   * The definition's renderer: its renderer name (for example
   * `graph-horizontal`), or the bundle path of a custom renderer. A bundle that
   * handles several names uses it to choose a variant.
   */
  renderer: string
  /**
   * How the definition presents extraction kinds (`presentation.kinds`), keyed by kind: a color for renderers that
   * color items by kind (a meaning or a categorical hue, painted with theme tokens), the summary bar's noun and how its
   * data fields read. Hosts
   * send it when the definition sets it; renderers ignore kinds they don't draw.
   */
  kinds?: Record<string, RendererKind>
  /**
   * What the projection tracks (`presentation.noun`), when the definition declares it: the words a comparison without
   * changes says (`noChangesWords`), "No workflow changes". Hosts send it when the definition sets it.
   */
  noun?: {singular: string; plural: string}
}

/** How the definition presents one extraction kind (see `RendererProjection.kinds`). */
export interface RendererKind {
  /** A bundled entry-point icon name. Unknown names use the kind's default. */
  icon?: string
  /** The kind's color: a meaning or a categorical hue, which renderers paint with theme tokens. */
  color?: KindColor
  /** The kind's noun for counts, for example `{singular: 'service', plural: 'services'}`. */
  noun?: {singular: string; plural: string}
  /**
   * How its items' data fields read, keyed by field name (`presentation.kinds.<kind>.fields`): a relationship field's
   * `phrase`, such as `{version: {phrase: 'requires'}}`, joins the card it comes from to the field's change on the card
   * it points to, exactly as declared: `@acme/web requires ^5.1.0 → ^5.2.0`.
   */
  fields?: Record<string, RendererField>
}

/** How the definition presents one data field of a kind's items (see `RendererKind.fields`). */
export interface RendererField {
  /** The words joining a relationship's source to this field's change, such as `requires`. */
  phrase?: string
}

/** The medium a frame is drawn for (`RendererEnvironment.medium`): a live view, or a static image or recording. */
export type RendererMedium = 'interactive' | 'static'

/**
 * The host's presentation context: theme, motion preference, locale and frame role. `init` carries it and
 * `environment` replaces it; `applyEnvironment` exposes it to CSS.
 */
export interface RendererEnvironment {
  /** The host's theme tokens and color mode. */
  theme: RendererTheme
  /**
   * Whether the person prefers reduced motion: skip the renderer's own animations (pulses, eased transitions) and draw
   * each `progress` as it arrives. `applyEnvironment` marks it as `data-reduced-motion`.
   */
  reducedMotion: boolean
  /** BCP 47 locale for formatting, for example `en-US`. */
  locale: string
  /**
   * Set while the frame is one held pane of a two-pane comparison mode (side by side or swipe): it shows only the
   * `before` (progress 0) or `after` (progress 1) revision, which the host labels. Narration of the transition, such
   * as step captions, doesn't apply there; omit it. Absent for a single frame (animated, diff or an extraction).
   */
  pane?: 'before' | 'after'
  /**
   * How the host sizes the frame. `content`: it gives the frame the height the renderer reports (`height`, within
   * `rendererLimits`), so content fitted to the frame need only fit its width, from the first paint on, rather than the
   * height the frame has before the host answers. `fill`: it sizes the frame itself, as a tab or pane does, and
   * content fits both dimensions. Absent from hosts that don't say: fit both dimensions.
   */
  sizing?: 'content' | 'fill'
  /**
   * `false` while nothing can be selected in the host's view, such as a read-only embed or a picture: the host sends
   * no `select` or `hover`, and the renderer neither selects nor reports hover, and keeps no room for what a selection
   * would show. The host sets it for the whole view, so every pane of a comparison receives the same value. Absent or
   * `true`: selectable. The SDK marks a read-only view's document root `data-selectable="false"`.
   */
  selectable?: boolean
  /**
   * The medium the frame is drawn for. `static` while it is drawn as a static image or recording rather than shown to a
   * person (the CLI's `--png`, `--apng` and `--frames`, and so a pull request's images): nothing can be clicked, zoomed
   * or scrolled. The signal changes nothing by itself; a renderer can use it to leave out controls that only act (a
   * "Show all", an expander), or to open at a readable size rather than fitted. Absent or `interactive`: a live view.
   * The SDK marks a static frame's document root `data-medium="static"`.
   */
  medium?: RendererMedium
  /**
   * Words from catalogs above the renderer's own, for the locales of the frame's chain (`localeChain(locale)`): the
   * definition's own text in the viewer's language, and the kit's and renderer's messages it rewords for its
   * projection. The kit resolves them with the renderer's catalogs; `localizedProjection` reads the definition's text.
   * Absent from hosts that send none: the projection's English (`RendererProjection`) and the renderer's own words.
   */
  messages?: FrameMessages
}

/**
 * The URL fragment the host appends to a renderer entry URL: the channel
 * nonce, the host origin and, optionally, the color mode, so the document can
 * match the host's colors before `init` arrives.
 */
export function rendererFragment(channel: string, hostOrigin: string, colorMode?: ColorMode): string {
  return `#${new URLSearchParams({channel, origin: hostOrigin, ...(colorMode ? {color: colorMode} : {})})}`
}

/** Reads the channel nonce, host origin and color mode from a renderer document's URL fragment. */
export function readRendererFragment(hash: string): {channel: string; hostOrigin: string; colorMode?: ColorMode} | undefined {
  const params = new URLSearchParams(hash.replace(/^#/u, ''))
  const channel = params.get('channel')
  const hostOrigin = params.get('origin')
  if (!channel || !/^[\w-]{16,128}$/u.test(channel) || !hostOrigin) return undefined
  const color = params.get('color')
  return {channel, hostOrigin, ...(color === 'light' || color === 'dark' ? {colorMode: color} : {})}
}

/**
 * Content security policy for renderer documents. Serving layers send it as
 * a response header with every renderer bundle's `index.html`. A bundle is a
 * single self-contained document: scripts and styles are inline and other
 * assets are data or blob URLs, so the policy grants no source at all, not
 * even `'self'`, and the document load is the only request a renderer causes.
 * The `sandbox` directive keeps the document in an opaque origin even if it
 * is opened outside the host frame.
 */
export const rendererContentSecurityPolicy = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'wasm-unsafe-eval'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  'media-src data: blob:',
  'worker-src blob:',
  "connect-src 'none'",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  'sandbox allow-scripts',
].join('; ')

/**
 * The same policy for a `<meta http-equiv>` element, which cannot carry the
 * `sandbox` directive. Built bundles include it so static hosting without
 * header control still forbids network access; hosts must not rely on it for
 * untrusted bundles.
 */
export const rendererMetaContentSecurityPolicy = rendererContentSecurityPolicy
  .split('; ')
  .filter(directive => !directive.startsWith('sandbox'))
  .join('; ')

/** The only sandbox tokens a host grants a renderer frame. Never add `allow-same-origin`. */
export const rendererSandbox = 'allow-scripts'
