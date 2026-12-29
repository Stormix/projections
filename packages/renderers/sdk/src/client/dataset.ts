// Data attributes the SDK sets on elements: the environment's on the theme target, and the view's on the document root.
import type {HostMessage} from '../protocol.js'

/** Sets `data-<name>` to `value`, or removes it when `value` is undefined. */
export function setData(element: HTMLElement, name: string, value: string | undefined): void {
  if (value === undefined) element.removeAttribute(`data-${name}`)
  else element.setAttribute(`data-${name}`, value)
}

/**
 * Marks the document root `data-selectable="false"` while the host's view is read-only (`RendererEnvironment
 * .selectable`), from each `init` and `environment`, whether or not the renderer applies the host's theme: the ring
 * stylesheet, and renderers' own hover styles, draw no hover or selection affordance there.
 */
export function markSelectable(view: Window, message: HostMessage): void {
  // A window without a document (a test's) has nothing to mark.
  const root = (view.document as Document | undefined)?.documentElement
  if (!root || (message.type !== 'init' && message.type !== 'environment')) return
  setData(root, 'selectable', message.selectable === false ? 'false' : undefined)
}

/**
 * Marks the document root `data-medium="static"` while the frame is drawn as a static image or recording
 * (`RendererEnvironment.medium`), from each `init` and `environment`, so a renderer's stylesheet can drop what only
 * acts (`:root[data-medium='static'] .expander {display: none}`) without reading the environment in script.
 */
export function markMedium(view: Window, message: HostMessage): void {
  const root = (view.document as Document | undefined)?.documentElement
  if (!root || (message.type !== 'init' && message.type !== 'environment')) return
  setData(root, 'medium', message.medium === 'static' ? 'static' : undefined)
}

/**
 * Marks the document root `data-handled-color-mode` with the color mode of the last `init` or `environment` the
 * renderer's handlers have handled, once they have, whether or not the renderer applies the host's theme (and unlike
 * `data-color-mode`, which the bundle sets from its URL before any renderer code runs): a host that switches the theme in
 * place (`--png --color-mode light,dark`) waits for it before capturing the frame.
 */
export function markHandled(view: Window, message: HostMessage): void {
  const root = (view.document as Document | undefined)?.documentElement
  if (!root || (message.type !== 'init' && message.type !== 'environment')) return
  setData(root, 'handled-color-mode', message.theme.colorMode)
}
