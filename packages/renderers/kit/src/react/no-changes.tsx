// The state of a comparison's Changes scope when the comparison has no changes, in place of an empty picture.
import {messageWord, type NoChangesSubject} from '@githubnext/projections-renderer-sdk/presentation'
import {useDrawnPart} from './drawn-report.js'
import {nothingDrawn} from '../drawn.js'
import {useKitMessages} from './messages.js'
import {formatKitMessage, kitWord, type KitMessages} from '../messages.js'

/**
 * The heading in the kit's words: `no-changes.noun` with the definition's noun, else `no-changes.title`; in English,
 * what the SDK's `noChangesWords` says, as the host's summary and the CLI do.
 */
function heading(projection: NoChangesProjection, messages: KitMessages): string {
  if (projection.noun) return formatKitMessage('no-changes.noun', {noun: projection.noun}, messages)
  // A definition's title is a word of its language: its English, unless a catalog worded it (`localizedProjection`).
  else if (projection.titleLocale) {
    return formatKitMessage('no-changes.title', {title: messageWord(projection.title, projection.titleLocale)}, messages)
  } else return formatKitMessage('no-changes.title', {title: kitWord(projection.title)}, messages)
}

/** The projection `NoChanges` names: its title and noun, and the locale its title is in when a catalog worded it. */
interface NoChangesProjection extends NoChangesSubject {
  /** The BCP 47 locale of its title, when a catalog worded it (`LocalizedProjection.titleLocale`); English otherwise. */
  titleLocale?: string | undefined
}

/**
 * What a kit renderer draws in the Changes scope of a comparison without changes (`showsNoChanges`), in place of its
 * picture: in English what the SDK's `noChangesWords` says for `projection` (`init.projection`), which the host's summary and the
 * CLI say too. With the definition's noun (`presentation.noun`): "No workflow changes" (`no-changes.noun`); without
 * it, its title: "No changes tracked by “CI”" (`no-changes.title`). Below it, the kit's `no-changes.explanation`. It
 * is neutral, as nothing changed; the host's All scope still draws every item.
 */
export function NoChanges({projection}: {projection: NoChangesProjection}) {
  // It says so in place of a picture: it draws nothing.
  useDrawnPart(nothingDrawn)
  const messages = useKitMessages()
  return (
    <div className="empty-state" role="status" data-no-changes="">
      <h3>{heading(projection, messages)}</h3>
      <p>{messages['no-changes.explanation']}</p>
    </div>
  )
}
