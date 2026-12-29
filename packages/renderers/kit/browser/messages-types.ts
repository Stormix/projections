// Type checks of a renderer's words (`defineMessages`) and its catalogs, checked by the kit's typecheck: an ID neither
// the kit nor the renderer has fails to type-check, as it fails to mount.
import {defineMessages, type ViewOptions} from '../src/react.js'

const {words, useMessage} = defineMessages({'tools.heading': 'Tools'})

export const sound: ViewOptions<typeof words> = {
  words,
  messages: {'tools.heading': 'Instruments'},
  catalogs: {fr: {'status.added': 'Ajouté', 'tools.heading': 'Outils'}},
}

// @ts-expect-error -- `status.adde` is no message of the kit's or the renderer's.
export const misspelled: ViewOptions<typeof words> = {words, catalogs: {fr: {'status.adde': 'Ajouté'}}}

/** A component's use of a renderer's words. */
export const heading = () => useMessage('tools.heading')

// @ts-expect-error -- `tools.headng` is no word of the renderer's.
export const missing = () => useMessage('tools.headng')
