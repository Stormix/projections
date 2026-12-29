// The host's words inside its UI: every component reads them here (`hostMessages`).
import {createContext, use} from 'react'
import {hostMessages, type HostMessages, type HostWordId} from '../messages.js'

/** The host's words for its components: the English, until a host gives others. */
export const HostMessagesContext = createContext<HostMessages>(hostMessages)

/** One of the host's fixed words without arguments (`hostMessages`); format one with arguments with `formatHostMessage`. */
export function useHostMessage(id: HostWordId): string {
  return use(HostMessagesContext)[id]
}

/** Every one of the host's words, for a component that says several, or formats one (`formatHostMessage`). */
export function useHostMessages(): HostMessages {
  return use(HostMessagesContext)
}
