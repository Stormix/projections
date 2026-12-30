import {useMemo, useState} from 'react'
import {localizedProjection, type LocalizedProjection} from '@githubnext/projections-renderer-sdk/presentation'
import type {FrameMessages, RendererEnvironment, RendererProjection} from '@githubnext/projections-renderer-sdk/protocol'

/**
 * `messages`, kept as the object first seen while its content stays the same: an environment sent again for a theme
 * change carries a copy of the same catalogs, which would otherwise read as new words.
 */
function useSettledMessages(messages: FrameMessages | undefined): FrameMessages | undefined {
  const content = useMemo(() => JSON.stringify(messages ?? null), [messages])
  const [settled, setSettled] = useState({content, messages})
  if (settled.content === content) return settled.messages
  else {
    setSettled({content, messages})
    return messages
  }
}

/**
 * The definition's own text in the frame's language (`localizedProjection`), the same object while the projection,
 * the locale and the catalogs' words stay the same, so a theme-only environment keeps what depends on its kinds (the
 * expanded groups, the scope's anchor).
 */
export function useLocalizedProjection(
  projection: RendererProjection | undefined,
  environment: Pick<RendererEnvironment, 'locale' | 'messages'> | undefined,
): LocalizedProjection | undefined {
  const locale = environment?.locale
  const messages = useSettledMessages(environment?.messages)
  return useMemo(() => {
    if (!projection) return undefined
    else if (locale === undefined) return localizedProjection(projection, undefined)
    else return localizedProjection(projection, {locale, ...(messages ? {messages} : {})})
  }, [projection, locale, messages])
}
