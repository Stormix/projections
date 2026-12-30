import {type CSSProperties, type ReactNode, type RefObject, useId, useRef} from 'react'
import {Activity, Ellipsis, Sparkle} from 'lucide-react'
import {presenceLabel, summaryDeltas, summaryDeltaWords, type SummaryDelta} from '@githubnext/projections-renderer-sdk/presentation'
import {iconMaskStyle, type IconVariant} from '@githubnext/projections-renderer-sdk/protocol'
import {ChangeMark, Interactive, Medium} from '@githubnext/projections-renderer-sdk/react'
import {summaryFactIconVariant} from '../constants.js'
import type {ProjectionController} from '../projection.js'
import {
  figureText,
  figuresSentence,
  summaryDeltaTitle,
  summaryFactTitle,
  summaryFilterable,
  summaryToggle,
  summaryToggleTitle,
  useSummaryFit,
  type SummaryFigure,
} from '../summary.js'
import {Popover, PopoverAnchor, PopoverContent, PopoverTrigger} from './components/popover.js'
import {scopeHiddenShort, scopeHiddenText} from '../scope.js'
import {cn} from './lib/utils.js'
import {figureButton, figureButtonBase, figureStill, figureStillLabel, fixedFigure} from './summary-button.js'
import {VerificationFigure, verificationFitKey} from './verification.js'
import {useHostMessages} from './messages.js'

const deltaTone: Record<SummaryDelta, string> = {
  added: 'pj:text-added',
  removed: 'pj:text-removed',
  modified: 'pj:text-modified',
}

/**
 * A change count as the bar draws it: its change's bare icon (`ChangeMark`, on whole pixels, never a text `+`, `−` or
 * `~`) and the number, in the count's text, so the number keeps the bar's baseline. `hidden` where the words
 * beside it say it to assistive technology.
 */
const DeltaCount = ({delta, count, hidden}: {delta: SummaryDelta; count: number; hidden?: boolean}) => (
  <span className="ph-cap" {...(hidden ? {'aria-hidden': true} : {})}>
    <ChangeMark change={delta} />
    {count.toLocaleString()}
  </span>
)

/** Between two figures: a small muted dot, drawn by components.css (`.ph-summary-separator`), not part of either. */
const Separator = () => <span aria-hidden="true" className="ph-summary-separator" />

/**
 * A figure's row in the "…" popover: a full-width row of its grid, highlighted as a whole on hover, its total in the
 * first column and its change counts in one column each, aligned down the rows.
 */
const menuRow =
  'ph-summary-figure ph-summary-row pj:col-span-full pj:grid pj:grid-cols-subgrid pj:items-center pj:rounded-sm pj:pr-1 pj:transition-colors pj:hover:bg-accent pj:hover:text-foreground'

/**
 * A figure's row inline in the bar: never narrower than its words, except in a static medium (`still`), where it may be
 * narrower than the bar, its words wrapping (`figureStill`) rather than running past the bar's edge, and its change
 * counts, each whole, taking lines of their own when even one beside its words leaves no room.
 */
const inlineRow = (still: boolean) => cn('ph-summary-figure pj:flex pj:items-center', still ? 'pj:min-w-0 pj:flex-wrap' : 'pj:shrink-0')

/** A figure's row: inline in the bar, or in the "…" popover (`menu`). */
const rowClass = (menu: boolean | undefined, still: boolean) => (menu ? menuRow : inlineRow(still))

/** Marks a static figure as one whose words may wrap, so `summaryBarLeast` measures its longest word (`data-summary-wraps`). */
const wraps = (still: boolean) => (still ? '' : undefined)

/** In the popover, its buttons leave the hover to their row. */
const buttonClass = (menu: boolean | undefined) => (menu ? `${figureButtonBase} pj:justify-self-start` : figureButton)

/**
 * Where the band's "…" popover opens: above its "…", and above the legend's band too when that sits right over the
 * summary bar, so the popover never covers the legend.
 */
function bandAnchor(bar: HTMLElement | null): DOMRect {
  const more = bar?.querySelector('.ph-summary-more')?.getBoundingClientRect()
  if (!bar || !more) return new DOMRect()
  const top = bar.getBoundingClientRect().top
  // The stage's root, or the scoped root of a host that composes the bar itself (a snapshot's page).
  const legend = (bar.closest('.ph') ?? bar.closest('.pj-root'))?.querySelector('.ph-legend')?.getBoundingClientRect()
  const over = legend && Math.abs(legend.bottom - top) < 2 ? legend.top : top
  return new DOMRect(more.left, over, more.width, more.bottom - over)
}

/**
 * A figure's change counts: those that happened, inline; in the popover (`menu`) one cell for each kind of change,
 * empty where none happened, so the counts line up in columns.
 */
function deltaCells(figure: SummaryFigure, menu: boolean | undefined, cell: (delta: SummaryDelta) => ReactNode): ReactNode {
  return summaryDeltas
    .filter(delta => menu === true || figure[delta] > 0)
    .map(delta => (figure[delta] > 0 ? cell(delta) : <span key={delta} aria-hidden="true" />))
}

/**
 * A fact's icon: its theme icon token drawn in the text color, a drawn icon (`variantIconNames`: a change kind, a
 * planned action, breaking or a mark) in `variant` (by default filled, its disc with the glyph cut out), as in the renderer;
 * nothing for a name the theme lacks.
 */
const factIcon = (icon: string, variant: IconVariant | undefined): CSSProperties => ({
  width: 12,
  height: 12,
  flex: 'none',
  backgroundColor: 'currentColor',
  ...iconMaskStyle(icon, variant),
})

/** A fact figure that doesn't filter, or any in a static medium: its icon, count and noun as text, in its tone. */
function FactText({
  figure,
  tone,
  content,
  still,
}: {
  figure: SummaryFigure
  tone: string | undefined
  content: ReactNode
  /** In a static medium, beside change counts it may wrap around (`figureStillLabel`). */
  still: boolean
}) {
  return (
    <span
      className={cn(figureStill, still && figureStillLabel, 'pj:gap-1', tone)}
      title={summaryFactTitle(figure)}
      data-summary-total={figure.count}
      data-tone={figure.tone}
    >
      {content}
      {figure.description && <span className="pj:sr-only">, {figure.description}</span>}
    </span>
  )
}

/**
 * A fact figure: its icon, count and noun, in its tone; a filter toggle when it names its items. In a comparison its
 * changes follow, in their change colors as a count's do, as words for assistive technology; they don't filter.
 */
function Fact({
  projection: p,
  figure,
  first,
  measure,
  menu,
  iconVariant,
}: {
  projection: ProjectionController
  figure: SummaryFigure
  first: boolean
  measure?: boolean
  menu?: boolean
  /** The variant of its icon (the SDK's `iconVariants`); by default the icon's own. */
  iconVariant?: IconVariant | undefined
}) {
  const words = useHostMessages()
  const {pressed, next} = summaryToggle(p.summaryFilter, figure)
  const descriptionId = useId()
  const tone = figure.tone && figure.tone !== 'neutral' ? deltaTone[figure.tone] : undefined
  const content = (
    <>
      {figure.icon && (
        <span aria-hidden="true" data-icon={figure.icon} data-icon-variant={iconVariant} style={factIcon(figure.icon, iconVariant)} />
      )}
      <span className="ph-cap">{figureText(figure, figure.count, undefined, words)}</span>
    </>
  )
  const filterable = summaryFilterable(figure)
  const still = p.medium === 'static'
  return (
    <li
      className={rowClass(menu, still)}
      data-summary-figure=""
      data-summary-wraps={wraps(still)}
      data-summary-key={figure.key}
      data-summary-fact=""
    >
      {!first && <Separator />}
      {filterable ? (
        <Interactive still={<FactText figure={figure} tone={tone} content={content} still />}>
          <button
            type="button"
            className={cn(buttonClass(menu), 'pj:gap-1', tone)}
            aria-pressed={pressed}
            aria-describedby={figure.description ? descriptionId : undefined}
            title={summaryFactTitle(figure, pressed, words)}
            data-summary-total={figure.count}
            data-tone={figure.tone}
            tabIndex={measure ? -1 : undefined}
            onClick={() => p.setSummaryFilter(next)}
          >
            {content}
            {figure.description && (
              <span id={descriptionId} hidden>
                {figure.description}
              </span>
            )}
          </button>
        </Interactive>
      ) : (
        <FactText figure={figure} tone={tone} content={content} still={still} />
      )}
      {p.comparing &&
        deltaCells(figure, menu, delta => (
          <span
            key={delta}
            className={cn('pj:inline-flex pj:h-5 pj:items-center pj:px-0.5 pj:whitespace-nowrap pj:tabular-nums', deltaTone[delta])}
            data-summary-delta={delta}
          >
            <DeltaCount delta={delta} count={figure[delta]} hidden />
            <span className="pj:sr-only">{summaryDeltaWords(delta, figure[delta])}</span>
          </span>
        ))}
    </li>
  )
}

/** One figure: its total, then in a comparison each change count that happened, each a filter toggle. */
function Figure({
  projection: p,
  figure,
  first,
  measure,
  menu,
}: {
  projection: ProjectionController
  figure: SummaryFigure
  first: boolean
  measure?: boolean
  /** In the "…" popover: a full-width row, its counts in columns (`rowClass`). */
  menu?: boolean
}) {
  const words = useHostMessages()
  if (figure.type === 'fact') {
    return (
      <Fact
        projection={p}
        figure={figure}
        first={first}
        iconVariant={summaryFactIconVariant}
        {...(measure ? {measure} : {})}
        {...(menu ? {menu} : {})}
      />
    )
  }
  const toggle = (status?: SummaryDelta) => p.setSummaryFilter(summaryToggle(p.summaryFilter, figure, status).next)
  const pressed = (status?: SummaryDelta) => summaryToggle(p.summaryFilter, figure, status).pressed
  const total = figureText(figure, figure.count, undefined, words)
  const tab = measure ? -1 : undefined
  const still = p.medium === 'static'
  return (
    <li
      className={rowClass(menu, still)}
      data-summary-figure=""
      data-summary-wraps={wraps(still)}
      data-summary-key={figure.key}
      data-kinds={figure.kinds.map(kind => kind.kind).join(' ')}
    >
      {!first && <Separator />}
      <Interactive
        still={
          <span className={cn(figureStill, figureStillLabel)} data-summary-total={figure.count}>
            <span className="ph-cap">{total}</span>
          </span>
        }
      >
        <button
          type="button"
          className={buttonClass(menu)}
          aria-pressed={pressed()}
          title={summaryToggleTitle(figure, pressed(), words)}
          data-summary-total={figure.count}
          tabIndex={tab}
          onClick={() => toggle()}
        >
          <span className="ph-cap">{total}</span>
        </button>
      </Interactive>
      {p.comparing &&
        deltaCells(figure, menu, delta => (
          <Interactive
            key={delta}
            still={
              <span className={cn(figureStill, 'pj:shrink-0 pj:px-0.5 pj:tabular-nums', deltaTone[delta])} data-summary-delta={delta}>
                <DeltaCount delta={delta} count={figure[delta]} hidden />
                <span className="pj:sr-only">{summaryDeltaWords(delta, figure[delta])}</span>
              </span>
            }
          >
            <button
              type="button"
              className={cn(buttonClass(menu), 'pj:px-0.5 pj:tabular-nums', deltaTone[delta])}
              aria-pressed={pressed(delta)}
              aria-label={`${figureText(figure, figure[delta], undefined, words)} ${delta}`}
              title={summaryDeltaTitle(figure, delta, pressed(delta), words)}
              data-summary-delta={delta}
              tabIndex={tab}
              onClick={() => toggle(delta)}
            >
              <DeltaCount delta={delta} count={figure[delta]} />
            </button>
          </Interactive>
        ))}
    </li>
  )
}

/**
 * What the Changes scope leaves out, at the bar's end: "57 unchanged tables hidden" (every kind in its tooltip) and Show
 * all, which shows every item. Nothing while another scope shows, or when Changes hides nothing. A static medium says it
 * among the figures instead (`ScopeHiddenSegment`).
 */
function ScopeHiddenFigure({projection: p}: {projection: ProjectionController}) {
  const words = useHostMessages()
  const short = p.comparing && p.scope === 'changes' ? scopeHiddenShort(p.scopeHidden) : undefined
  if (!short) return null
  return (
    // Narrower than its words, it cuts them with an ellipsis (the whole sentence is its tooltip), never the figures' "…".
    // It clips only across: `ph-cap` trims its box to the capitals and baseline, so hiding the overflow both ways (as
    // `truncate` does) would cut its descenders.
    <span data-summary-fixed="" data-scope-hidden="" className="pj:flex pj:min-w-0 pj:items-center pj:gap-1">
      <span className="ph-cap pj:min-w-0 pj:overflow-x-clip pj:text-ellipsis pj:whitespace-nowrap" title={scopeHiddenText(p.scopeHidden)}>
        {short}
      </span>
      <Interactive>
        <button type="button" className={cn(figureButton, 'ph-scope-show-all pj:text-foreground')} onClick={() => p.setScope('all')}>
          <span className="ph-cap">{words['summary.show-all']}</span>
        </button>
      </Interactive>
    </span>
  )
}

/**
 * What the Changes scope leaves out, in a static medium: one more of the summary's figures, after the others, in the
 * live bar's words (`scopeHiddenShort`), with nothing to press, measured with them (`summaryBarWidth`). Nothing while
 * another scope shows, or when Changes hides nothing.
 */
function ScopeHiddenSegment({projection: p, first}: {projection: ProjectionController; first: boolean}) {
  const words = p.comparing && p.scope === 'changes' ? scopeHiddenShort(p.scopeHidden) : undefined
  if (!words) return null
  return (
    // It may wrap its own words, when narrower than them, rather than be cut (`summaryBarLeast` reads it so).
    <li data-summary-figure="" data-summary-wraps="" data-scope-hidden="" className="ph-summary-figure pj:flex pj:min-w-0 pj:items-center">
      {!first && <Separator />}
      <span className="pj:inline-flex pj:min-h-5 pj:min-w-0 pj:items-center pj:px-1">
        <span className="ph-cap">{words}</span>
      </span>
    </li>
  )
}

/**
 * Where what the projection describes is, when it isn't present throughout (`presenceLabel`): `Added in this change`
 * in the added color, `Removed in this change` in the removed color, or `Not in this revision`. It leads the figures,
 * which then count the side that has it without changes, so a new workflow reads `Added in this change · 7 jobs`
 * rather than `7 jobs +7`. It always stays in the bar (`data-summary-fixed`), never in the "…" popover.
 */
function PresenceLead({change, text, separated}: {change: string; text: string; separated: boolean}) {
  const tone = change === 'added' || change === 'removed' ? deltaTone[change] : undefined
  return (
    // Narrower than its words, it cuts them with an ellipsis (its tooltip says them whole), so it never pushes the bar
    // wider than its room; it clips only across, as `ScopeHiddenFigure` does, keeping `ph-cap`'s descenders.
    <span data-summary-fixed="" data-summary-presence={change} className="pj:flex pj:min-w-0 pj:items-center">
      <span className={cn('ph-cap pj:min-w-0 pj:overflow-x-clip pj:px-1 pj:text-ellipsis pj:whitespace-nowrap', tone)} title={text}>
        {text}
      </span>
      {separated && <Separator />}
    </span>
  )
}

/**
 * The summary bar along the bottom of every projection view, like an editor's status bar: a band of the header's
 * surface, edge to edge, 28px under the hairline that rules it off above (so its 20px figures sit on whole pixels),
 * whose figures sit centred, at least as far from its edges as a capital E's cap height is from its top and bottom (its
 * padding is that space less the figure's own 4px and the E's left side bearing, about 0.1em). It shows a figure per kind in the renderer's words (`12 workspaces · 18
 * dependencies`), and in a comparison the changes of each in their change colors (`+1 −1`), led by whether the
 * comparison adds or removes what the projection describes, when it does (`PresenceLead`). Every figure emphasizes
 * its items within the scope, receding the rest and moving nothing; pressed again, every item returns. The count of items that varied within
 * tolerance sits at its end as the same kind of toggle, and so does the count of items whose generated values were
 * regenerated from the same inputs ("N regenerated"), after what the Changes scope hides ("57 unchanged tables hidden ·
 * Show all") and, with a verification, the structural rule violations (`VerificationFigure`). Figures that don't fit
 * move into a "…" popover, unless the bar wraps (`wrap`): then every figure shows, on as many lines as it takes. In a
 * static medium (`ProjectionOptions.medium`, an image) nothing can be pressed: the bar always wraps, its figures are text
 * rather than toggles, and what the Changes scope hides is one more figure, without Show all (`ScopeHiddenSegment`).
 * `summaryBarWidth` says how wide it is with every figure on one line.
 */
export function SummaryBar(props: SummaryBarProps) {
  return (
    <Medium value={props.projection.medium}>
      <SummaryBarContent {...props} />
    </Medium>
  )
}

/** The props of `SummaryBar`. */
type SummaryBarProps = Parameters<typeof SummaryBarContent>[0]

/** What `SummaryBar` draws, in its view's medium. */
function SummaryBarContent({
  projection: p,
  className,
  room,
  anchor,
  wrap = false,
}: {
  projection: ProjectionController
  className?: string
  /** Shows every figure, wrapping onto more lines rather than moving figures into the "…" popover. */
  wrap?: boolean
  /** The element whose width the bar may take, when the bar is as wide as its content (`StageFoot`). */
  room?: RefObject<HTMLElement | null>
  /** What the "…" popover opens against (`StageFoot`'s whole foot), instead of above the "…" and the legend's band. */
  anchor?: RefObject<HTMLElement | null>
}) {
  const words = useHostMessages()
  const bar = useRef<HTMLDivElement>(null)
  const figures = p.summary
  const within = p.comparing ? (p.variation?.within ?? 0) : 0
  const regenerated = p.comparing ? (p.variation?.regenerated ?? 0) : 0
  const sentence = figuresSentence(figures, p.comparing, undefined, p.presence, words)
  const lead = presenceLabel(p.presence)
  const rules = verificationFitKey(p)
  const fitted = useSummaryFit(
    bar,
    figures.length,
    `${sentence}|${within}|${regenerated}|${rules}|${p.comparing}|${p.scope === 'changes' ? (scopeHiddenShort(p.scopeHidden) ?? '') : ''}`,
    room,
  )
  // A static medium (an image) can't open the "…" popover: its bar wraps, showing every figure.
  const still = p.medium === 'static'
  const wrapping = wrap || still
  const shown = wrapping ? figures.length : fitted
  const hidden = figures.slice(shown)
  // Without a foot to open against, the popover opens above the "…" and the legend's band (`bandAnchor`), read when placed.
  const band = useRef({getBoundingClientRect: () => bandAnchor(bar.current)})
  return (
    <div
      ref={bar}
      role="group"
      aria-label={words['summary.label']}
      data-summary-bar=""
      data-sentence={sentence}
      className={cn(
        'ph-summary-bar pj:relative pj:flex pj:h-[calc(1.75rem_+_1px)] pj:min-w-0 pj:shrink-0 pj:items-center pj:gap-1 pj:overflow-hidden pj:border-t pj:border-divider pj:bg-surface-header pj:[--pj-summary-surface:var(--pj-surface-header)] pj:px-[calc((1.75rem_-_1cap)/2_-_0.25rem_-_0.1em)] pj:text-xs pj:text-muted-foreground',
        className,
        // Wrapping, the fixed content at the end takes a line of its own when the figures leave it no room, and the bar
        // grows to every line, even where its container sets the height of its first row (`StageFoot`'s `first:h-7`).
        wrapping && 'pj:h-auto pj:min-h-[calc(1.75rem_+_1px)] pj:flex-wrap pj:py-0.5 pj:first:h-auto',
      )}
      data-wrap={wrapping ? '' : undefined}
      data-medium={still ? 'static' : undefined}
    >
      {/* Every figure once more, unseen and clipped to the bar, for measuring what fits (useSummaryFit). */}
      <div
        aria-hidden="true"
        data-summary-measure=""
        className="pj:pointer-events-none pj:invisible pj:absolute pj:inset-0 pj:overflow-hidden"
      >
        <ul className="pj:flex pj:w-max pj:items-center">
          {figures.map((figure, index) => (
            <Figure key={figure.key} projection={p} figure={figure} first={index === 0} measure />
          ))}
          {still && <ScopeHiddenSegment projection={p} first={figures.length === 0} />}
          <li data-summary-more="" className="pj:inline-flex pj:size-5 pj:shrink-0" />
        </ul>
      </div>
      {/* With the trailing spacer, centres the figures and their "…" in the bar (the toggles stay at its end); it gives
        way first where the end needs more room. */}
      <span aria-hidden="true" className="ph-summary-lead pj:min-w-0 pj:flex-1" />
      {/* Tight, the figures' "…" keeps its room, unless the presence lead is here to give way instead. */}
      <span
        className={cn(
          'ph-summary-centre pj:flex pj:min-w-0 pj:items-center pj:gap-1',
          !lead && !wrapping && 'pj:in-data-tight:shrink-0',
          wrapping && 'pj:flex-wrap pj:justify-center',
        )}
      >
        {lead && <PresenceLead change={p.presence.change} text={lead} separated={figures.length > 0} />}
        <ul
          className={cn(
            'ph-summary-figures pj:flex pj:min-w-0 pj:items-center pj:overflow-x-clip',
            wrapping && 'pj:flex-wrap pj:justify-center pj:overflow-x-visible',
          )}
          aria-label={sentence}
        >
          {figures.slice(0, shown).map((figure, index) => (
            <Figure key={figure.key} projection={p} figure={figure} first={index === 0} />
          ))}
          {still && <ScopeHiddenSegment projection={p} first={figures.length === 0} />}
        </ul>
        {hidden.length > 0 && (
          <Popover>
            <PopoverAnchor virtualRef={anchor ?? band} />
            <PopoverTrigger asChild>
              <button
                type="button"
                className={cn(figureButton, 'ph-summary-more pj:size-5 pj:justify-center pj:px-0 pj:[&_svg]:size-3.5')}
                aria-label={`${hidden.length.toLocaleString()} more`}
                title={`${hidden.length.toLocaleString()} more`}
              >
                <Ellipsis aria-hidden="true" />
              </button>
            </PopoverTrigger>
            <PopoverContent
              align={anchor ? 'center' : 'start'}
              side="top"
              collisionPadding={8}
              aria-label={words['summary.more']}
              className="ph-summary-popover pj:[--pj-summary-surface:var(--pj-popover)] pj:w-auto pj:max-w-[calc(100vw-1rem)] pj:gap-1 pj:p-1 pj:text-xs pj:text-muted-foreground"
            >
              <ul className="pj:grid pj:grid-cols-[1fr_repeat(3,auto)] pj:gap-y-0.5">
                {hidden.map(figure => (
                  <Figure key={figure.key} projection={p} figure={figure} first menu />
                ))}
              </ul>
            </PopoverContent>
          </Popover>
        )}
      </span>
      {/* As wide as the lead spacer, so the figures stay centred; the fixed content sits at its end, on one line, never
        narrower than it. */}
      <span
        data-summary-trail=""
        className={cn(
          'ph-summary-trail pj:flex pj:flex-1 pj:items-center pj:justify-end pj:gap-1 pj:whitespace-nowrap pj:has-[*]:ps-2',
          // Tight, its words give way to the "…"; wrapping, there is none: it keeps them whole, wrapping its figures too.
          wrapping ? 'pj:flex-wrap' : 'pj:in-data-tight:min-w-0',
          // Static, it is never wider than the bar: a figure wider than that wraps its words instead (`fixedFigure`).
          still && 'pj:max-w-full',
          // As wide as its content (in the stage's foot), the bar keeps as much after its end as the lead's gap before
          // the figures, so it sits evenly around them.
          room && 'pj:has-[*]:pe-1',
        )}
      >
        {!still && <ScopeHiddenFigure projection={p} />}
        <VerificationFigure projection={p} />
        {regenerated > 0 && (
          <span data-summary-fixed="" data-summary-wraps={wraps(still)} className={fixedFigure(still)}>
            <Interactive
              still={
                <span className={cn(figureStill, 'pj:gap-1 pj:[&_svg]:size-3 pj:[&_svg]:shrink-0')} data-regenerated={regenerated}>
                  <Sparkle aria-hidden="true" />
                  <span className="ph-cap">{regenerated.toLocaleString()} regenerated</span>
                </span>
              }
            >
              <button
                type="button"
                className={cn(figureButton, 'ph-regenerated-toggle pj:gap-1 pj:[&_svg]:size-3 pj:[&_svg]:shrink-0')}
                aria-pressed={p.regeneratedOnly}
                title={p.regeneratedOnly ? words['filter.show-every-item'] : words['filter.regenerated-only']}
                data-regenerated={regenerated}
                onClick={() => p.setRegeneratedOnly(!p.regeneratedOnly)}
              >
                <Sparkle aria-hidden="true" />
                <span className="ph-cap">{regenerated.toLocaleString()} regenerated</span>
              </button>
            </Interactive>
          </span>
        )}
        {within > 0 && (
          <span data-summary-fixed="" data-summary-wraps={wraps(still)} className={fixedFigure(still)}>
            <Interactive
              still={
                <span className={cn(figureStill, 'pj:gap-1 pj:[&_svg]:size-3 pj:[&_svg]:shrink-0')} data-varied-within={within}>
                  <Activity aria-hidden="true" />
                  <span className="ph-cap">{within.toLocaleString()} varied within tolerance</span>
                </span>
              }
            >
              <button
                type="button"
                className={cn(figureButton, 'ph-varied-toggle pj:gap-1 pj:[&_svg]:size-3 pj:[&_svg]:shrink-0')}
                aria-pressed={p.variedOnly}
                title={p.variedOnly ? words['filter.show-every-item'] : words['filter.varied-only']}
                data-varied-within={within}
                onClick={() => p.setVariedOnly(!p.variedOnly)}
              >
                <Activity aria-hidden="true" />
                <span className="ph-cap">{within.toLocaleString()} varied within tolerance</span>
              </button>
            </Interactive>
          </span>
        )}
      </span>
    </div>
  )
}
