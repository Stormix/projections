import {Prose} from '../prose.js'
import {keyed} from '@githubnext/projections-renderer-sdk/presentation'
import {useHostMessages} from '../messages.js'

/** A view's notices beside their icon: none draws nothing, one is a sentence, and only several are a bulleted list. */
export function Notices({notices}: {notices: readonly string[]}) {
  const words = useHostMessages()
  if (notices.length === 0) return null
  if (notices.length === 1) {
    return (
      <p className="ph-notice ph-notices">
        <Prose>{notices[0]!}</Prose>
      </p>
    )
  }
  return (
    <ul className="ph-notice ph-notices pj:flex pj:list-disc pj:flex-col pj:gap-1 pj:pl-4" aria-label={words['notices.label']}>
      {keyed(notices, notice => notice).map(([key, notice]) => (
        <li key={key}>
          <Prose>{notice}</Prose>
        </li>
      ))}
    </ul>
  )
}
