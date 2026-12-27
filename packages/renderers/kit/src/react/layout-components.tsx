/*
 * Layout components: the parts of a renderer that are styling, not the domain picture. Each carries every visual
 * decision (spacing, type, color, radius) from the theme, so a renderer composed from them meets the renderer checks
 * (`palette`, `type-scale`, `spacing`) without CSS of its own. Props take steps of the theme's scales, never lengths
 * or colors.
 */
import {useId, type CSSProperties, type ElementType, type ReactNode} from 'react'
import type {ChangeStatus as Status} from '@githubnext/projections-schemas'
import {declaredFont, identifier as identifierAttributes, type EntityChange} from '@githubnext/projections-renderer-sdk/presentation'
import {token, type IconName, type SpaceStep, type SubjectIconName} from '@githubnext/projections-renderer-sdk/protocol'
import {breakable, inFont} from './breakable.js'
import {KindLine} from './kind-line.js'
import {ChangeFooter, ChangeStatus, Identifier, NameLine} from './components.js'
import {changeMark} from '../diff/model.js'
import {surfaceMark} from '../surfaces.js'
import {listedMark} from '../counts.js'
import {GroupCountLabel, groupCountAttributes, type GroupCount} from './group-count.js'
import {GroupMeta, metaDescription} from './group-meta.js'
import {Icon} from './icons.js'
import {cardMemberMark} from './changed-value.js'
import {statusRoomFor, useComparing, useHeldPane, useSelectable} from './shell/frame.js'
import {useSelectControl} from './select-control.js'
import {mixedChange, type ChangeClassification, type StatusPart} from '../emphasis.js'
import {useKitMessage} from './messages.js'
import {cardMarks} from './card-marks.js'
import {GridBand, GridFoldCard, GridFoldsProvider, useGridFolds, useGridSlot} from './grid-folds.js'
import {DrawnContext, useDrawnCard, useDrawnGroup} from './drawn-report.js'
import {flushClass, GroupBody} from './group-body.js'
import type {TextFont} from './type.js'
import {fontOr} from './value-font.js'
import {titleClass} from './card-title.js'
import {foldedRowHeightEm} from '../constants/react.js'
import {aliasesMark} from './aliases-mark.js'

/** The status a member's region says: renamed where it was renamed, else its change's status. */
const statusOf = (change: {renamed?: boolean | undefined; status: Status}) => (change.renamed ? 'renamed' : change.status)

interface StatusChange {
  status: Status
  renamed?: boolean | undefined
}
const join = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')
const has = (value: ReactNode) => value !== undefined && value !== null && value !== false && value !== ''

/**
 * The renderer's content root: scrolls as the host's main view (`data-projections-scroll`) and starts at the top of
 * the frame (`data-projections-content`), on the stage that groups and cards stand on, set in from the frame's edges
 * by the same stage padding on all four sides: the host's `stage-inset`, else 12px. A renderer with a root of its own
 * gets the same by giving it the class `pk-stage`.
 */
export function ContentView({children, scroll = 'view'}: {children: ReactNode; scroll?: string}) {
  return (
    <div className="pk-content-view" data-projections-scroll={scroll} data-projections-content="">
      {children}
    </div>
  )
}

/** Props of `Group`: only `title` and `children` are required. */
export interface GroupProps {
  /** What the group holds, in a few words or as a code name. */
  title: ReactNode
  /**
   * The title's font: `code` for a title that is code (a command, a kind, a path or another identifier), drawn in the
   * monospace font and marked as an identifier; `text` (the default) for a title in human words, in the UI font.
   * Given, it is declared (`declaredFont`): the `code-font` check takes the title at its word.
   */
  titleFont?: TextFont
  /**
   * The subject the group holds, as an icon before its title (`file` for files, `table` for tables; the SDK's
   * `subjectIconNames`): muted and decorative, since the title names it, so the eye lands on what kind of thing the
   * group holds before reading. Give every group of a view one, or none.
   */
  icon?: IconName | undefined
  /**
   * Secondary text, muted: a qualifier such as a source, a kind or how a figure was worked out. It is a line of its own
   * under the title, from the start, in every group, and wraps between its words there (the wrap-before-truncating
   * rule), never cut short. The `count` stays beside the title, and any `actions` and the status at the end of the
   * title's line.
   */
  meta?: ReactNode
  /**
   * How many items the group lists, shown muted beside the title (`meta` takes the line under it), counted from the entries its rows
   * are drawn from (`listedCount`): each item once and each closed fold's items, so the count always matches the rows.
   * `noun` words it (`6 workflows`); without one, or when it gives nothing, the count stands alone. Mark each row drawn
   * from them `listedMark()` (the kit's `EntityCard` and `Fold` mark themselves): the `header-counts` check holds the
   * count to the rows it visibly lists. A list cut short by a limit passes the row IDs it is cut from (`source`), and
   * the header reads `500 of 600`.
   */
  count?: GroupCount | undefined
  /**
   * In a comparison, the change of the item the group presents: stated in words at the end of the title's line, in a
   * cell of `--pk-status-width` that every group reserves, so status fading in or out never moves the title.
   */
  change?: {status: Status; renamed?: boolean | undefined; varied?: EntityChange<unknown>['varied'] | undefined}
  /** The host's emphasis for `change` (`props.emphasis(row)`): 0 at both endpoints and before its step. */
  emphasis?: number
  /** In diff mode: the change the group marks (`changeMark`); a removed group's title is struck through and muted. */
  mark?: ChangeClassification | StatusChange
  /** Content buttons at the header's end, before the status: never settings, which the host draws. */
  actions?: ReactNode
  /** The selection ID of the item the group presents: the group becomes a ring unit and its title selects it. */
  id?: string
  /** Whether the item is the host's selection: its title is pressed. */
  selected?: boolean
  /** Selects the item (the renderer's `onSelect`), when its title is activated. */
  onSelect?: (id: string) => void
  /** The title's heading level; 2 by default. */
  level?: 2 | 3 | 4
  /** Changes are drawn inside it that no `data-change` marks (a nested renderer's frame): drawn neutral, as `EntityCard`'s. */
  holdsChanges?: boolean
  /** The renderer's own class, for styling its body. */
  className?: string
  /** Inline style, such as custom properties the body reads. */
  style?: CSSProperties
  /**
   * Inset the body as one block by the kit's standard inset, the header band's own, so prose, chips or a list line up
   * with the title.
   */
  padded?: boolean
  /**
   * The body is the renderer's own rows, which pad their cells and reach the group's sides under its header band, as a
   * kit table's do. By default only a kit table or fold runs edge to edge, and other content keeps the band's inset.
   */
  flush?: boolean
  /**
   * The body. A kit table (`DataTable`) or fold reaches the group's sides under its header band; cards and groups
   * straight in it or stacked keep the band's inset from its edge, and so does anything else (a card grid, a matrix,
   * prose), unless the group is `flush`.
   */
  children: ReactNode
}

/**
 * A titled panel: a raised, edged unit whose header band, inside its edge, names what it holds, then its body. The
 * band holds the subject's `icon`, if any, the title (`titleFont="code"` when the title is code), muted `meta` on a line
 * of its own under it, and at the end of the title's line any `actions` and, in a comparison, the item's `change` in words; a group marked removed in the diff strikes
 * its title through. With `id` the group presents a selectable item, ringed by the SDK over its own edge, and its title
 * is the button that selects it.
 * A table in the body is flush with the group's sides, so its rows run edge to edge, under the group's paint so its
 * ring stays whole over them; the group clips them to its corners. Folds run across it too. Everything else keeps the
 * header band's inset from the group's edge: cards and groups, straight in the body or stacked (`Stack`), so their edges
 * and rings never lie against the group's, and bare content (a matrix, a list, words), so it never touches it. A group
 * may hold groups (a chart's components, a service's methods), cards and content without CSS of its own. `padded`
 * insets the body as one block instead; `flush` runs a renderer's own rows, which pad their cells, edge to edge.
 */
export function Group({
  title,
  titleFont,
  icon,
  meta,
  count,
  change: given,
  emphasis = 0,
  mark,
  actions,
  id,
  selected = false,
  onSelect,
  level = 2,
  holdsChanges = false,
  className,
  style,
  padded = false,
  flush = false,
  children,
}: GroupProps) {
  const change = statusRoomFor(given, useComparing())
  const heading = useId()
  const described = useId()
  const Heading: ElementType = `h${level}`
  const shownTitleFont = fontOr(titleFont)
  // A font the renderer gave is declared (`declaredFont`), so the `code-font` check takes the title at its word.
  const titleMarks = {...(shownTitleFont === 'code' ? identifierAttributes : {}), ...declaredFont(titleFont)}
  const marks = mark !== undefined ? changeMark(mark) : {}
  useDrawnGroup({id, change, mark, holdsChanges})
  // The wrap-before-truncating rule: a text title wraps between its words (`BreakableText`), the band growing to hold
  // its lines, and only a word longer than the band is cut, whole in the title's tooltip. Text meta wraps so too.
  const text = typeof title === 'string' ? title : undefined
  const shown = breakable(title)
  const label = join('pk-group-label', 'pk-label', marks['data-change'] !== undefined && 'pk-diff-text')
  const selectable = useSelectable()
  return (
    <section
      className={join('pk-group', flushClass(flush), holdsChanges && 'pk-holds-changes', className)}
      aria-labelledby={heading}
      aria-describedby={metaDescription(meta, described)}
      data-entity-id={id}
      {...groupCountAttributes(count)}
      {...surfaceMark('group')}
      {...marks}
      style={style}
    >
      <header className="pk-group-header" {...surfaceMark('band')}>
        <Heading className="pk-group-title pk-type-heading" id={heading}>
          {/* The icon and the title stay on one line together, the title wrapping beside the icon (layout.css). */}
          <span className="pk-group-name">
            {/* The icon sits in a line of its own, so it shares the title's baseline in every engine. */}
            {icon !== undefined && (
              <span className="pk-group-icon">
                <Icon name={icon} />
              </span>
            )}
            {id !== undefined && onSelect && selectable ? (
              <button type="button" className={label} {...titleMarks} title={text} aria-pressed={selected} onClick={() => onSelect(id)}>
                {shown}
              </button>
            ) : (
              <span className={label} {...titleMarks} title={text}>
                {shown}
              </span>
            )}
          </span>
          <GroupCountLabel count={count} />
        </Heading>
        <GroupMeta meta={meta} id={described} />
        {actions !== undefined && <div className="pk-group-actions">{actions}</div>}
        {change && <ChangeStatus className="pk-group-status" change={change} emphasis={emphasis} />}
      </header>
      <GroupBody padded={padded} flush={flush}>
        {children}
      </GroupBody>
    </section>
  )
}

/**
 * Cards in a responsive grid: as many columns as fit, one on a phone. In a comparison, a dozen or more of its
 * `EntityCard`s removed (or added) together, of one kind, fold into one card that counts them and opens in place
 * (`GridFoldCard`), under the Changes scope too, as a graph canvas folds them. A run of a dozen or more unchanged ones
 * folds into a band across the grid (`GridBand`), but not under the Changes scope, which shows its unchanged cards as
 * context.
 */
export function CardGrid({children, label}: {children: ReactNode; label?: string}) {
  const {folds, attach} = useGridFolds()
  return (
    <GridFoldsProvider value={folds}>
      <ul ref={attach} className="pk-card-grid" aria-label={label}>
        {children}
      </ul>
    </GridFoldsProvider>
  )
}

/** Props of `EntityCard`: one entity's card, its selection and its change. */
export interface EntityCardProps {
  /** The selection ID: the card's `data-entity-id`. */
  id: string
  /**
   * The other selection IDs the card presents besides its own (its `data-entity-aliases`, the SDK's
   * `entityAliasesAttribute`), as a graph card's `aliases` does: a card that stands for more than one entity or
   * relationship. The host's hover, selection and filter of an alias find the card, and the renderer checks count the
   * aliases as drawn by it; what the card reports (a click) is still its own `id`.
   */
  aliases?: readonly string[] | undefined
  /**
   * The entity's name, as text or as a `ValueChange` in the diff: the card's `title`, which leads it. Text wraps only
   * between its words (`BreakableText`), a word too long for the card cut with an ellipsis.
   */
  label: ReactNode
  /**
   * The name's font: `code` for a name that is an identifier (a job, a function), in monospace; `text` by default.
   * Given, it is declared (`declaredFont`): the `code-font` check takes the name at its word.
   */
  titleFont?: TextFont
  /** What kind of thing it is, a muted word above the name ("Job", "Matrix job", "Service"): the `kind` role. */
  kind?: ReactNode
  /**
   * The subject icon for that kind (`job`, `package`, `route`), small and muted before the kind word, in its color, so
   * the eye lands on what kind of thing changed before reading. Decorative: drawn only beside a `kind`, never instead of
   * it, and hidden from assistive technology, which reads the word. A name outside `subjectIconNames` draws nothing.
   */
  icon?: SubjectIconName | undefined
  /** One muted line under the name (the `meta` role): its most telling secondary facts ("6 runs · fail-fast off"). */
  subtitle?: ReactNode
  /**
   * The subtitle's font: `code` for a subtitle that is code (a route such as `GET /orders/{id}`, a handler, a path), in
   * monospace, its text breaking only between its words (`inFont`); `text` (the default) for secondary facts in words.
   * Given, it is declared (`declaredFont`): the `code-font` check takes the subtitle at its word.
   */
  subtitleFont?: TextFont
  /** A muted fact at the end of the card's first line (the `meta` role), such as a timeout ("40 min"). */
  aside?: ReactNode
  /** A code name shown under the label in the monospace font, usually the entity's ID. */
  identifier?: string
  /** Whether the entity is the host's selection (`props.selectedId === id`): the card's button is pressed. */
  selected: boolean
  /** Selects the entity (the renderer's `onSelect`) with `id`, when the card's button is activated. */
  onSelect: (id: string) => void
  /**
   * The row, for its change status: stated in words in the footer, and its edge and fill in its hue, in proportion to
   * `emphasis` (in a held pane, only for a change on its side).
   */
  change?: StatusChange
  /**
   * Its change in its domain's own words, in the footer (see `StatusPart`), such as a decision record's `Superseded`:
   * one icon and one string, in the hue of the change it stands for. The generic words (`Modified`) otherwise.
   */
  status?: StatusPart | undefined
  /** The host's emphasis for this change (`props.emphasis(row)`): 0 at both endpoints and before its step. */
  emphasis?: number
  /** In diff mode: the change this card marks, filled and edged in its hue (`changeMark`). */
  mark?: ChangeClassification | StatusChange
  /** Presence 0..1 while an entity is added or removed by the playing step (`timeline.presence`); 1 by default. */
  presence?: number
  /**
   * Changes are drawn inside it that no `data-change` marks (a nested renderer's frame): the card is drawn neutral
   * (`pk-holds-changes`), so change colors never nest.
   */
  holdsChanges?: boolean
  /**
   * A changed relationship the picture draws starts or ends at it (the kit's `changedEnds`): the card is read with that
   * change, so it counts among what the picture draws as changes, though its own look doesn't change.
   */
  joinsChanges?: boolean | undefined
  /** Relationships and fields, below the name. */
  children?: ReactNode
}

/**
 * One entity as a card: a unit the host rings on hover, focus and selection, a button that selects it, its name and
 * identifier, and (given `change`, in a comparison) its change status in words, in a footer band across its bottom whose
 * space is always reserved there, as a graph card's is; a single extraction reserves none (`statusRoomFor`).
 * A changed card is a change region in every mode, as a graph card is: its edge, fill
 * and band in its change's hue. In diff mode (`mark`) at the host's highlighting; in a transition as its step
 * emphasizes it (`emphasis`, 0 at both endpoints); in a held pane at the host's highlighting, only for a change on its
 * side (`paneShows`: Before marks removals and changes, After additions and changes).
 */
export function EntityCard({
  id,
  aliases,
  label,
  titleFont,
  kind,
  icon,
  subtitle,
  subtitleFont,
  aside,
  identifier,
  selected,
  onSelect,
  change: given,
  status,
  emphasis = 0,
  mark,
  presence = 1,
  holdsChanges = false,
  joinsChanges,
  children,
}: EntityCardProps) {
  const change = statusRoomFor(given, useComparing())
  const selectControl = useSelectControl()
  const pane = useHeldPane()
  const shownTitleFont = fontOr(titleFont)
  const shownSubtitleFont = fontOr(subtitleFont)
  const {region, footerEmphasis} = cardMarks(change, mark, emphasis, pane)
  const place = useGridSlot(id, change ?? (typeof mark === 'object' ? mark : undefined), presence, emphasis)
  const style = {'--emphasis': emphasis, ...(presence < 1 ? {opacity: presence, visibility: presence > 0 ? 'visible' : 'hidden'} : {})}
  const name = (
    <NameLine>
      <span
        className={titleClass(shownTitleFont, mark !== undefined)}
        {...(shownTitleFont === 'code' ? identifierAttributes : {})}
        {...declaredFont(titleFont)}
      >
        {breakable(label)}
      </span>
    </NameLine>
  )
  const fold = place?.fold
  // A card a closed fold takes keeps its place, hidden, with its parts (the fold presents them); the fold is drawn in
  // the place of its first card.
  const folded = fold !== undefined && !fold.open
  const reportWithin = useDrawnCard({change, mark, holdsChanges, joinsChanges, folded, presence})
  const card = (
    <li
      className={join(
        'pk-entity-card',
        // A card that shows status is a frame, so its edge is drawn over the band's corners.
        change && 'pk-frame',
        // Renamed and changed: no one hue is right, so the card is neutral; its one status line takes its content's hue.
        change && mixedChange(change) && 'pk-mixed-change',
        region !== undefined && 'pk-region',
        selected && 'selected',
        holdsChanges && 'pk-holds-changes',
      )}
      data-entity-id={id}
      {...aliasesMark(aliases)}
      data-projections-unit=""
      {...surfaceMark('card')}
      {...listedMark()}
      {...place?.slot}
      hidden={folded}
      data-status={mark === undefined && change && region !== undefined ? statusOf(change) : undefined}
      {...(region !== undefined ? changeMark(region) : {})}
      {...cardMemberMark(mark, pane)}
      style={style as CSSProperties}
    >
      <button type="button" className="pk-entity-card-select" {...selectControl(selected)} onClick={() => onSelect(id)}>
        {/* The first line: the kind, or else the name, with the aside at its end. */}
        <span className="pk-entity-card-top">
          {has(kind) ? <KindLine kind={kind} icon={icon} /> : name}
          {has(aside) && <span className="pk-entity-card-aside pk-type-meta">{aside}</span>}
        </span>
        {has(kind) && name}
        {identifier !== undefined && <Identifier className="pk-entity-card-id">{identifier}</Identifier>}
        {has(subtitle) && (
          <span
            className="pk-entity-card-subtitle pk-type-meta"
            {...(shownSubtitleFont === 'code' ? identifierAttributes : {})}
            {...declaredFont(subtitleFont)}
          >
            {inFont(subtitle, shownSubtitleFont)}
          </span>
        )}
      </button>
      <DrawnContext value={reportWithin}>{children}</DrawnContext>
      {change && (
        <div className="pk-entity-card-foot">
          <ChangeFooter change={change} emphasis={footerEmphasis} status={status} />
        </div>
      )}
    </li>
  )
  if (!fold || !place.leads) return card
  // The fold keeps its place whether open or closed, so its button stays the same element.
  return (
    <>
      {fold.type === 'mass' ? (
        <GridFoldCard fold={fold} onToggle={place.toggle} mark={mark} />
      ) : (
        <GridBand fold={fold} onToggle={place.toggle} />
      )}
      {card}
    </>
  )
}

/** A card's relationships, one selectable row each (`RelationshipItem`). */
export function RelationshipList({children, label}: {children: ReactNode; label?: string}) {
  const unnamed = useKitMessage('relationships.list')
  return (
    <ul className="pk-relationship-list" aria-label={label ?? unnamed}>
      {children}
    </ul>
  )
}

/**
 * A relationship as a row: an item of its own, marked with its ID, selectable and focusable. In the progress modes it
 * grows in or shrinks out by `presence`; in diff mode `mark` fills it in its change's hue and `changeText` says the
 * change to assistive technology. `font="code"` sets its label as code (a route, a handler, a middleware expression),
 * its text breaking only between its words, as an `Identifier` does (`inFont`); for a label that mixes words
 * and code, leave it in the UI font and wrap the code in `Identifier` or `Code`.
 */
export function RelationshipItem({
  id,
  selected,
  onSelect,
  font,
  presence = 1,
  mark,
  emphasis = 0,
  changeText,
  children,
}: {
  id: string
  selected: boolean
  onSelect: (id: string) => void
  /**
   * `text` (the default) for a label in words; `code` for a label that is code, in monospace.
   * Given, it is declared (`declaredFont`): the `code-font` check takes the label at its word.
   */
  font?: TextFont
  presence?: number
  mark?: ChangeClassification | StatusChange
  emphasis?: number
  changeText?: string
  children: ReactNode
}) {
  const selectControl = useSelectControl()
  const shownFont = fontOr(font)
  const style = {
    ...(mark !== undefined ? {'--emphasis': emphasis} : {}),
    ...(presence < 1 ? {opacity: presence, maxHeight: `${foldedRowHeightEm * presence}em`} : {}),
  }
  return (
    <li
      className={join('pk-relationship', mark !== undefined && 'pk-region', selected && 'selected')}
      data-entity-id={id}
      data-projections-unit=""
      {...(mark !== undefined ? changeMark(mark) : {})}
      style={style}
    >
      <button type="button" {...selectControl(selected)} onClick={() => onSelect(id)}>
        <span
          className={mark !== undefined ? 'pk-label pk-diff-text' : 'pk-label'}
          {...(shownFont === 'code' ? identifierAttributes : {})}
          {...declaredFont(font)}
        >
          {inFont(children, shownFont)}
        </span>
        {changeText && <span className="sr-only">, {changeText}</span>}
      </button>
    </li>
  )
}

type Align = 'start' | 'center' | 'end' | 'baseline' | 'stretch'

/** Children in a column, `gap` steps of the space scale apart. */
export function Stack({children, gap = 2, align, as: As = 'div'}: {children: ReactNode; gap?: SpaceStep; align?: Align; as?: ElementType}) {
  return (
    <As className="pk-stack" style={{gap: token.space(gap), ...(align ? {alignItems: align} : {})}}>
      {children}
    </As>
  )
}

/** Children in a row that wraps, `gap` steps of the space scale apart. */
export function Inline({
  children,
  gap = 2,
  align = 'baseline',
  as: As = 'div',
}: {
  children: ReactNode
  gap?: SpaceStep
  align?: Align
  as?: ElementType
}) {
  return (
    <As className="pk-inline" style={{gap: token.space(gap), alignItems: align}}>
      {children}
    </As>
  )
}
