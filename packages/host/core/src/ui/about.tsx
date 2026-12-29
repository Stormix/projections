import {CloudDownload, GitCommitHorizontal, Info, ShieldCheck, TriangleAlert} from 'lucide-react'
import type {Diagnostic} from '@githubnext/projections-schemas'
import type {ProjectionController} from '../projection.js'
import {comparatorKind, type ComparisonMade} from '../compare.js'
import {Badge} from './components/badge.js'
import {cn} from './lib/utils.js'
import {rendererLabel} from '../view-model.js'
import {ToolbarPopover} from './toolbar-popover.js'
import {keyed, reviewSentence} from '@githubnext/projections-renderer-sdk/presentation'
import {shortDigestDigits} from '../constants.js'
import type {ViewNotice} from '../notice-memory.js'
import {Prose} from './prose.js'
import {useHostMessages} from './messages.js'

/** The default for an optional list prop: one array, so a default never changes between renders. */
const none: readonly never[] = []

/** Limitations the extractions declare in `metadata.limitations`. */
export function subjectLimitations(p: Pick<ProjectionController, 'subject'>): string[] {
  const {subject} = p
  return [
    ...new Set(
      (subject.mode === 'extraction' ? [subject.extraction] : [subject.before, subject.after]).flatMap(extraction =>
        Array.isArray(extraction.metadata?.limitations)
          ? extraction.metadata.limitations.filter((item): item is string => typeof item === 'string')
          : [],
      ),
    ),
  ]
}

/** The comparator's name in its sentence: the default one, a built-in one or a custom one (a comparator file's path). */
function ComparatorName({id}: {id: string}) {
  const kind = comparatorKind(id)
  if (kind === 'default') return 'the default comparator'
  return (
    <>
      the {kind} comparator <code className="pj:font-mono">{id}</code>
    </>
  )
}

/**
 * The sentence naming the comparator that produced a comparison, and where it was made (`made`, see `ComparisonMade`):
 * in this browser, or when the page was made, checked here against both extractions.
 */
export function ComparatorLine({
  comparator,
  made = 'here',
  className,
}: {
  comparator: {id: string; digest: string}
  made?: ComparisonMade | undefined
  className?: string
}) {
  const digest = <code className="pj:break-all pj:font-mono">{comparator.digest.slice(0, 'sha256:'.length + shortDigestDigits)}…</code>
  return (
    <p className={cn('pj:flex pj:min-w-0 pj:items-start pj:gap-1.5 pj:break-words pj:text-xs pj:text-muted-foreground', className)}>
      <ShieldCheck aria-hidden="true" className="pj:mt-px pj:size-3.5 pj:shrink-0" />
      {made === 'with-page' ? (
        <span>
          Compared when this page was made, with <ComparatorName id={comparator.id} /> ({digest}), and checked here against both
          extractions.
        </span>
      ) : (
        <span>
          Compared in this browser with <ComparatorName id={comparator.id} /> ({digest})
          {comparator.id === 'default' ? '' : ', validated against both extractions'}.
        </span>
      )}
    </p>
  )
}

/**
 * An About button ("About this projection") whose popover holds the title, schema and counts, the active renderer,
 * where each side that came from the network came from, the comparator, the diagnostics and limitations, and last the `notices` not shown above the stage: those a person
 * dismissed there, and those the surface keeps here. A dot marks error diagnostics.
 */
export function InfoButton({
  projection: p,
  comparator,
  comparisonMade,
  networkSources = none,
  diagnostics = none,
  notices = none,
}: {
  projection: ProjectionController
  comparator?: {id: string; digest: string} | undefined
  /** Where the comparison was made (`ComparisonMade`); `here` by default. */
  comparisonMade?: ComparisonMade | undefined
  /** Where each side that came from the network came from (`networkSources`), one line each. */
  networkSources?: readonly string[] | undefined
  diagnostics?: readonly Diagnostic[] | undefined
  notices?: readonly ViewNotice[] | undefined
}) {
  const words = useHostMessages()
  const {subject} = p
  const counts = subject.mode === 'extraction' ? subject.extraction : subject.after
  const limitations = subjectLimitations(p)
  return (
    <ToolbarPopover
      icon={<Info />}
      label={words['about.title']}
      title={words['about.title']}
      className="ph-info"
      contentClassName="pj:w-96"
      active={diagnostics.some(item => item.severity === 'error')}
    >
      <div className="pj:flex pj:min-w-0 pj:flex-col pj:gap-0.5">
        <h3 className="pj:break-words pj:font-semibold pj:leading-tight">{p.projection.title}</h3>
        <p className="pj:text-xs pj:text-muted-foreground">
          <code className="pj:font-mono">{counts.schema}</code> · {counts.entities.length.toLocaleString()} entities ·{' '}
          {counts.relationships.length.toLocaleString()} relationships
          {subject.mode === 'comparison' && subject.review ? ` · ${reviewSentence(subject.review)}` : ''}
        </p>
      </div>
      <p className="ph-info-active pj:text-xs">
        <span className="pj:text-muted-foreground">{words['about.showing']}</span>{' '}
        <strong className="pj:font-medium">{rendererLabel(p)}</strong>
      </p>
      {p.renderer?.origin && (
        <p className="ph-info-origin pj:flex pj:min-w-0 pj:items-start pj:gap-1.5 pj:break-words pj:text-xs pj:text-muted-foreground">
          <GitCommitHorizontal aria-hidden="true" className="pj:mt-px pj:size-3.5 pj:shrink-0" />
          <span className="pj:min-w-0">{p.renderer.origin}</span>
        </p>
      )}
      {networkSources.map(source => (
        <p
          key={source}
          className="ph-info-network pj:flex pj:min-w-0 pj:items-start pj:gap-1.5 pj:break-words pj:text-xs pj:text-muted-foreground"
        >
          <CloudDownload aria-hidden="true" className="pj:mt-px pj:size-3.5 pj:shrink-0" />
          <span className="pj:min-w-0">{source}</span>
        </p>
      ))}
      {comparator && <ComparatorLine comparator={comparator} made={comparisonMade} />}
      {(diagnostics.length > 0 || limitations.length > 0) && (
        <section
          className="ph-diagnostics pj:flex pj:min-w-0 pj:flex-col pj:gap-1.5 pj:border-t pj:pt-3"
          aria-label={words['about.diagnostics']}
        >
          <h4 className="pj:text-xs pj:font-medium">{words['about.diagnostics']}</h4>
          <ul className="pj:flex pj:max-h-64 pj:flex-col pj:gap-2 pj:overflow-auto pj:text-xs">
            {keyed(diagnostics, diagnostic => `${diagnostic.code}:${diagnostic.path}:${diagnostic.message}`).map(([key, diagnostic]) => (
              <li
                key={key}
                className={cn('pj:flex pj:min-w-0 pj:flex-col pj:gap-0.5', diagnostic.severity === 'error' ? 'ph-error' : 'ph-warning')}
              >
                <span className="pj:flex pj:items-center pj:gap-1.5">
                  <Badge
                    variant={diagnostic.severity === 'error' ? 'destructive' : 'secondary'}
                    className="pj:px-1.5 pj:py-0 pj:text-[11px] pj:font-medium"
                  >
                    {diagnostic.severity}
                  </Badge>
                  <strong className="pj:font-mono pj:font-medium">{diagnostic.code}</strong>
                </span>
                <span className="pj:break-words">{diagnostic.message}</span>
                <code className="pj:break-all pj:font-mono pj:text-muted-foreground">{diagnostic.path}</code>
              </li>
            ))}
            {keyed(limitations, limitation => limitation).map(([key, limitation]) => (
              <li key={`limitation-${key}`} className="ph-warning pj:flex pj:min-w-0 pj:items-baseline pj:gap-1.5">
                <Badge variant="secondary" className="pj:px-1.5 pj:py-0 pj:text-[11px] pj:font-medium">
                  limitation
                </Badge>
                <span className="pj:min-w-0 pj:break-words">{limitation}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <AboutNotices notices={notices} />
    </ToolbarPopover>
  )
}

/**
 * The notices About this projection ends with, in the order the bands above the stage had them, each with its band's
 * icon and text colour: the attribution lead's caution sign in the text colour, an information sign in muted text.
 */
function AboutNotices({notices}: {notices: readonly ViewNotice[]}) {
  const words = useHostMessages()
  if (notices.length === 0) return null
  return (
    <section className="ph-info-notices pj:flex pj:min-w-0 pj:flex-col pj:gap-1.5 pj:border-t pj:pt-3" aria-label={words['notices.label']}>
      <h4 className="pj:text-xs pj:font-medium">{words['notices.label']}</h4>
      <ul className="pj:flex pj:flex-col pj:gap-2 pj:text-xs">
        {keyed(notices, notice => `${notice.band}:${notice.text}`).map(([key, notice]) => {
          const caution = notice.band === 'attribution'
          const Icon = caution ? TriangleAlert : Info
          return (
            <li
              key={key}
              data-band={notice.band}
              className={cn('pj:flex pj:min-w-0 pj:items-start pj:gap-1.5', caution ? 'pj:text-foreground' : 'pj:text-muted-foreground')}
            >
              <Icon aria-hidden="true" className="pj:mt-px pj:size-3.5 pj:shrink-0" />
              <span className="pj:min-w-0 pj:break-words">
                <Prose>{notice.text}</Prose>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
