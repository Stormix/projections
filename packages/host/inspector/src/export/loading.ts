// A pull request artifact's loading indicator (the CLI's `--pr-artifact`, `.projections-loading`): in the page's HTML
// from its first paint, before any script runs, and covering the whole view, toolbar included, until the renderer has
// drawn. This lets it go once (`loadingMachine`), so the view's own later loading states (another renderer, another
// mode) never bring it back, and puts the reason in it when the page couldn't start.
import {createActor} from '@githubnext/projections-machine'
import {loadingMachine} from './loading-lifecycle.js'

/** The stage's renderer has drawn, or won't: `data-renderer-status` other than `loading` (`RendererStatus`). */
const drawn = (status: string | null | undefined) => status !== null && status !== undefined && status !== 'loading'

/**
 * Whether the view in `document` has drawn, or says it can't: startup failed (`data-projections-stage="failed"`, see
 * `mount.tsx`), the comparison failed (`ComparisonFailure`, `.ph-error`) or was refused (`.pi-error`), without a stage.
 */
function viewSettled(document: Document): boolean {
  return (
    document.documentElement.dataset.projectionsStage === 'failed' ||
    drawn(document.querySelector('.ph')?.getAttribute('data-renderer-status')) ||
    document.querySelector('.ph-error, .pi-error') !== null
  )
}

/**
 * Lets the page's loading indicator go once the view has drawn, and returns what says the page couldn't start, with
 * why. Without an indicator (an `--html` page), returns nothing.
 */
export function watchLoading(document: Document): ((message: string) => void) | undefined {
  const indicator = document.querySelector<HTMLElement>('.projections-loading')
  if (!indicator) return undefined
  const actor = createActor(loadingMachine, {
    state: {kind: 'showing'},
    effects: {
      fade: () => {
        indicator.dataset.leaving = ''
      },
      remove: () => indicator.remove(),
      fail: ({message}) => {
        const reason = indicator.querySelector('.projections-loading-reason')
        if (reason) reason.textContent = message
        indicator.setAttribute('role', 'alert')
        indicator.dataset.failed = ''
      },
    },
    activities: {
      watch: (_activity, {send}) => {
        const check = () => {
          if (viewSettled(document)) send({type: 'drawn'})
        }
        const watch = new MutationObserver(check)
        watch.observe(document.documentElement, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['data-renderer-status', 'data-projections-stage'],
        })
        check()
        return () => watch.disconnect()
      },
    },
  })
  actor.start()
  return message => actor.send({type: 'failed', message})
}
