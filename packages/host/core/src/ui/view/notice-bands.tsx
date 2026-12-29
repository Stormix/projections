import {useCallback, useId, useState, type ReactNode, type RefObject} from 'react'
import {Info, X} from 'lucide-react'
import type {ProjectionController} from '../../projection.js'
import {noticeKind, shelveNotices, useDismissedNotices, type NoticeBand, type NoticeMemory, type ViewNotice} from '../../notice-memory.js'
import {viewAttributionLead, viewNotices} from '../../view-model.js'
import {Alert, AlertAction, AlertDescription} from '../components/alert.js'
import {Button} from '../components/button.js'
import {cn} from '../lib/utils.js'
import {AttributionLead} from './attribution-lead.js'
import {Notices} from './notices.js'
import {formatHostMessage, type HostMessages} from '../../messages.js'
import {useHostMessages} from '../messages.js'

/** A notice under the toolbar: a band of the raised surface, edge to edge, ruled off below by a hairline. */
export const noticeBand = 'pj:shrink-0 pj:rounded-none pj:border-0 pj:border-b pj:border-divider pj:bg-surface-raised pj:py-2'
/** A band with a close button keeps its text clear of it: the 24px button between 8px either side. */
const closable = 'pj:has-data-[slot=alert-action]:pr-10'
/** The close button, centred on the band's first line (its 20px line under the band's 8px padding). */
const closePlace = 'pj:top-1.5 pj:right-2'

/** What each band's close button is called: which notice it dismisses. */
const closeLabels: Readonly<Record<NoticeBand, (count: number, words: HostMessages) => string>> = {
  attribution: (_count, words) => words['notices.dismiss-attribution'],
  renderer: (_count, words) => words['notices.dismiss-renderer'],
  notices: (count, words) => formatHostMessage('notices.dismiss', {count}, words),
}

/** Each band's close button's tooltip: which notice it dismisses, and that it stays in About this projection, whole. */
const closeTitles: Readonly<Record<NoticeBand, (count: number, words: HostMessages) => string>> = {
  attribution: (_count, words) => words['notices.dismiss-attribution-title'],
  renderer: (_count, words) => words['notices.dismiss-renderer-title'],
  notices: (count, words) => formatHostMessage('notices.dismiss-title', {count}, words),
}

/** What the view says, for assistive technology, once a band is dismissed: where its notices went. */
const movedSentence = (count: number, words: HostMessages) => formatHostMessage('notices.moved', {count}, words)

/**
 * The view's notices: the attribution lead, the renderer's notice and the informational notices, in that order. With
 * About this projection (`closable`), those a person dismissed (by kind, under `memory`) and those the surface keeps
 * there (`about`) show in it instead (`shelved`), the kept ones first; without it, every notice is a band.
 */
export function useViewNoticeBands({
  projection: p,
  rendererNotice,
  about = [],
  memory,
  closable: canClose,
}: {
  projection: ProjectionController
  rendererNotice: string | undefined
  about: readonly string[] | undefined
  memory: NoticeMemory | undefined
  closable: boolean
}) {
  const {dismissed, dismiss} = useDismissedNotices(memory ?? {key: p.projection.id, storage: 'page'})
  // What assistive technology is told once a band is dismissed, said from inside the workspace (`NoticesMoved`).
  const [moved, setMovedText] = useState('')
  // A live region speaks only when its text changes, so the same sentence again gains a no-break space (or loses it).
  const setMoved = useCallback((said: string) => setMovedText(previous => (previous === said ? `${said}\u00a0` : said)), [])
  const lead = viewAttributionLead(p)
  const informational = [...(canClose ? [] : about), ...viewNotices(p, Boolean(rendererNotice))]
  const all: ViewNotice[] = [
    ...(lead ? [{band: 'attribution' as const, text: lead}] : []),
    ...(rendererNotice ? [{band: 'renderer' as const, text: rendererNotice}] : []),
    ...informational.map(text => ({band: 'notices' as const, text})),
  ]
  if (!canClose) return {shown: all, shelved: [], dismiss, moved, setMoved}
  const {shown, dismissed: gone} = shelveNotices(all, dismissed)
  const shelved: ViewNotice[] = [...about.map(text => ({band: 'notices' as const, text})), ...gone]
  return {shown, shelved, dismiss, moved, setMoved}
}

/**
 * Where the view says a dismissed band's notices went, for assistive technology: inside the workspace rather than a
 * band of its own, since an empty band would take room above the stage.
 */
export function NoticesMoved({said}: {said: string}) {
  return (
    <p className="pj:sr-only" aria-live="polite">
      {said}
    </p>
  )
}

/**
 * The notice bands above the stage, each with a close button when `closable`: it moves the band's notices to About this
 * projection, remembered by kind (`dismiss`), gives the stage their height and moves focus to About this projection's
 * button (or to More, where it is), saying where they went.
 */
export function NoticeBands({
  shown,
  closable: canClose,
  dismiss,
  root,
  onMoved,
}: {
  shown: readonly ViewNotice[]
  closable: boolean
  dismiss: (kinds: readonly string[]) => void
  root: RefObject<HTMLElement | null>
  /** Says where the dismissed notices went (`NoticesMoved`). */
  onMoved: (said: string) => void
}) {
  const leadId = useId()
  const words = useHostMessages()
  const close = (band: NoticeBand, notices: readonly ViewNotice[]) => {
    // The toolbar's own button, not one in an open More menu's popover, which closes as the band's button is pressed.
    const toolbar = root.current?.querySelector('.ph-toolbar')
    const about = toolbar?.querySelector<HTMLElement>('button.ph-info') ?? toolbar?.querySelector<HTMLElement>('button.ph-more')
    about?.focus()
    dismiss(notices.map(notice => noticeKind(band, notice.text)))
    onMoved(movedSentence(notices.length, words))
  }
  const of = (band: NoticeBand) => shown.filter(notice => notice.band === band)
  const lead = of('attribution')[0]
  const renderer = of('renderer')[0]
  const informational = of('notices')
  return (
    <>
      {lead && (
        <AttributionLead
          lead={lead.text}
          className={cn(noticeBand, closable)}
          descriptionId={leadId}
          action={canClose && <CloseNotice band="attribution" notices={[lead]} describedBy={leadId} onClose={close} />}
        />
      )}
      {renderer && (
        <Band band="renderer" role="status" className="ph-notice" notices={[renderer]} closable={canClose} onClose={close}>
          {renderer.text}
        </Band>
      )}
      {informational.length > 0 && (
        <Band band="notices" className={undefined} notices={informational} closable={canClose} onClose={close}>
          <Notices notices={informational.map(notice => notice.text)} />
        </Band>
      )}
    </>
  )
}

/** A band of notices with an information sign, and its close button. */
function Band({
  band,
  role,
  className,
  notices,
  closable: canClose,
  onClose,
  children,
}: {
  band: NoticeBand
  role?: 'status'
  className: string | undefined
  notices: readonly ViewNotice[]
  closable: boolean
  onClose: (band: NoticeBand, notices: readonly ViewNotice[]) => void
  children: ReactNode
}) {
  const id = useId()
  return (
    <Alert role={role} data-band={band} className={cn(className, noticeBand, closable)}>
      <Info className="pj:h-4 pj:w-4" />
      <AlertDescription id={id}>{children}</AlertDescription>
      {canClose && <CloseNotice band={band} notices={notices} describedBy={id} onClose={onClose} />}
    </Alert>
  )
}

/** A band's close button: a 24px ghost icon button, named for what it dismisses, described by the notice's words. */
function CloseNotice({
  band,
  notices,
  describedBy,
  onClose,
}: {
  band: NoticeBand
  notices: readonly ViewNotice[]
  describedBy?: string
  onClose: (band: NoticeBand, notices: readonly ViewNotice[]) => void
}) {
  const words = useHostMessages()
  const label = closeLabels[band](notices.length, words)
  return (
    <AlertAction className={closePlace}>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="ph-notice-close pj:text-muted-foreground pj:hover:text-foreground"
        aria-label={label}
        title={closeTitles[band](notices.length, words)}
        {...(describedBy ? {'aria-describedby': describedBy} : {})}
        onClick={() => onClose(band, notices)}
      >
        <X />
      </Button>
    </AlertAction>
  )
}
