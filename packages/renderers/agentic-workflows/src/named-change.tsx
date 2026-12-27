// A named value that changed in place: an "Also changed" path whose value changed, such as `lock.compiler`.
import {codeSpan} from '@githubnext/projections-schemas'
import {Prose, ValueChange} from '@githubnext/projections-renderer-kit/react'

/** A named value that changed in place (`Entry.named`): its name once, as code, then its value old → new. */
export const NamedChange = ({name, was, now}: {name: string; was: string; now: string}) => (
  <span className="aw-words">
    <Prose>{codeSpan(name)}</Prose> <ValueChange variant="text" layout="inline" font="code" before={was} after={now} />
  </span>
)
