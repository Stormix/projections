import {CircleAlert, TriangleAlert} from 'lucide-react'
import {LoadingStatus} from '../../loading.js'
import type {PaneState} from '../../pane.js'
import {paneDiagnostics} from '../../drawn-contract.js'
import type {ViewKind} from '../blocks.js'
import {Alert, AlertDescription, AlertTitle} from '../components/alert.js'
import {Button} from '../components/button.js'
import {formatHostMessage, hostWord, type HostMessages} from '../../messages.js'
import {useHostMessages} from '../messages.js'

/**
 * A renderer pane's loading or failure state in the default view: loading (or the embedder's job it waits on), a stopped renderer (with the built-in views
 * that still present the subject, and a way to show one), or the problem a renderer reported.
 */
export function RendererPaneStatus({
  pane,
  rendererTitle,
  reducedMotion,
  views,
  comparing,
  running,
  onViewChange,
}: {
  pane: PaneState
  rendererTitle: string
  reducedMotion: boolean
  views: ViewKind[]
  comparing: boolean
  /** The embedder's job for the shown pair, which a loading pane names instead of the renderer. */
  running?: 'extracting' | 'comparing' | null | undefined
  onViewChange: (view: ViewKind) => void
}) {
  const words = useHostMessages()
  const recoverView = views.find(kind => kind !== 'renderer')
  if (pane.status === 'loading') return <LoadingStatus label={loadingLabel(running, rendererTitle, words)} reducedMotion={reducedMotion} />
  if (pane.status === 'failed') {
    return (
      <Alert variant="destructive" className="ph-error pj:border-divider pj:bg-surface-raised">
        <CircleAlert className="pj:h-4 pj:w-4" />
        <AlertTitle>The {rendererTitle} renderer stopped.</AlertTitle>
        <AlertDescription className="pj:flex pj:flex-col pj:items-start pj:gap-2">
          <p className="pj:break-words">{pane.message}</p>
          {recoverView && (
            <p className="pj:text-foreground/80">
              The {views.filter(kind => kind !== 'renderer').join(' and ')}{' '}
              {views.length > 2 ? 'views still present' : 'view still presents'} this {comparing ? 'comparison' : 'extraction'}.
            </p>
          )}
          {recoverView && (
            <Button type="button" variant="outline" size="sm" className="pj:text-foreground" onClick={() => onViewChange(recoverView)}>
              Show {recoverView}
            </Button>
          )}
        </AlertDescription>
      </Alert>
    )
  }
  if (pane.rendererErrors.length) {
    return (
      <Alert variant="destructive" className="ph-error pj:border-divider pj:bg-surface-raised">
        <TriangleAlert className="pj:h-4 pj:w-4" />
        <AlertDescription className="pj:break-words">
          The renderer reported a problem: {pane.rendererErrors.at(-1)} The table and text views remain available.
        </AlertDescription>
      </Alert>
    )
  }
  return <ContractStatus pane={pane} rendererTitle={rendererTitle} />
}

/** A renderer contract breach (`paneDiagnostics`), said beside the picture, which it doesn't stop; nothing without one. */
function ContractStatus({pane, rendererTitle}: {pane: PaneState; rendererTitle: string}) {
  const [diagnostic] = paneDiagnostics(pane)
  if (!diagnostic) return null
  return (
    <Alert role="note" className="ph-warning pj:border-divider pj:bg-surface-raised">
      <TriangleAlert className="pj:h-4 pj:w-4" />
      <AlertDescription className="pj:break-words">
        The {rendererTitle} renderer breaks the renderer contract: {diagnostic}
      </AlertDescription>
    </Alert>
  )
}

/** What a loading pane says: the embedder's job for the pair, extracting or comparing, else that the renderer loads. */
function loadingLabel(running: 'extracting' | 'comparing' | null | undefined, rendererTitle: string, words: HostMessages): string {
  if (running === 'extracting') return words['pane.extracting']
  else if (running === 'comparing') return words['pane.comparing']
  else return formatHostMessage('pane.loading-renderer', {renderer: hostWord(rendererTitle)}, words)
}
