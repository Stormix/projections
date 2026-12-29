// The Changes scope's folds: a run of items a list doesn't show, drawn as one row that expands in place.
import {useCallback, useState, createElement, type ElementType} from 'react'
import {ChevronsDownUp, ChevronsUpDown} from 'lucide'
import {foldList, keptBeyondScope, type ChangesScope, type Folded} from '../scope.js'
import {useScopeKept} from './shell/scope.js'
import {surfaceMark} from '../surfaces.js'
import {listedMark} from '../counts.js'
import {formatKitMessage, kitMessageWord, type KitMessages} from '../messages.js'
import {useKitMessages} from './messages.js'
import {useDrawnItem} from './drawn-report.js'
import {Interactive, useMedium} from './shell/frame.js'
import {keyed, type MessageWord, type NounData} from '@githubnext/projections-renderer-sdk/presentation'
import type {SummaryNoun} from '@githubnext/projections-renderer-sdk/protocol'
import {entityAliasesAttribute} from '@githubnext/projections-renderer-sdk/interactions'

/** Which folds the person opened (`useFoldState`), until the scope's shown items change, and how to open or close one. */
export interface FoldState {
  folds: ReadonlySet<string>
  expand: (key: string) => void
  collapse: (key: string) => void
}

/** No fold opened: one set for every list, so a list that folds again draws the same entries from render to render. */
const noFolds: ReadonlySet<string> = new Set()

/**
 * Which of a list's folds the person opened, kept until the Changes scope's shown items change: for a list folded in
 * parts (`foldList` on each, as a table folds each group of its rows), whose folds share one state. `useFolds` folds a
 * whole list with it.
 */
export function useFoldState(scope: ChangesScope | undefined): FoldState {
  const shownKey = scope ? [...scope.shown].toSorted().join('\n') : ''
  const [expanded, setExpanded] = useState<{key: string; folds: ReadonlySet<string>}>({key: shownKey, folds: noFolds})
  // Once the scope's shown items change, none is open: the same set each render, so what depends on it holds still.
  const folds = expanded.key === shownKey ? expanded.folds : noFolds
  const toggle = useCallback(
    (fold: string, open: boolean) =>
      setExpanded(previous => {
        const next = new Set(previous.key === shownKey ? previous.folds : [])
        if (open) next.add(fold)
        else next.delete(fold)
        return {key: shownKey, folds: next}
      }),
    [shownKey],
  )
  const expand = useCallback((fold: string) => toggle(fold, true), [toggle])
  const collapse = useCallback((fold: string) => toggle(fold, false), [toggle])
  return {folds, expand, collapse}
}

/**
 * Folds a list for the Changes scope (`foldList`) and keeps which folds the person expanded, until the scope's shown
 * items change. Without a scope every item is listed. A renderer that folds with it declares `capabilities:
 * {changesScope: true}`, so the host opens comparisons on the Changes scope. It reports a lone item it keeps drawn between
 * shown ones (`useScopeKept`), which the host then doesn't count as hidden.
 */
export function useFolds<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  scope: ChangesScope | undefined,
): {entries: Folded<T>[]; expand: (key: string) => void; collapse: (key: string) => void} {
  const {folds, expand, collapse} = useFoldState(scope)
  const entries = foldList(items, idOf, scope?.shown, folds)
  // A lone item kept between two shown ones is drawn, so the host doesn't count it hidden.
  useScopeKept(scope, scope ? keptBeyondScope(entries, idOf, scope.shown) : [])
  return {entries, expand, collapse}
}

/**
 * A fold: "12 unchanged declarations", a button that opens the run in place; `open`, "Hide 12 unchanged declarations"
 * above the opened run, which folds it again. `as` sets its element (`div` by default, `tr` or `li` in tables and lists;
 * a `tr` puts the button in one cell spanning `columns`). Given an `id`, the fold is an item the host sees, and while
 * closed it presents the items it folds (`presents`, in `data-entity-aliases`), so the host's selection, hover and
 * filter of one find it. It is a kit band (`surfaceMark`), so the renderer checks see it as one of the kit's primitives,
 * however it spans its list or grid. In a still image (`useMedium`) it says what it folds, as text where the button
 * was, with no glyph and no "Hide": nothing can open it there.
 */
export function Fold({
  count,
  noun,
  singular,
  nounData,
  kind,
  open = false,
  onToggle,
  as: Element = 'div',
  columns,
  className,
  id,
  presents,
  label: said,
}: {
  count: number
  /** Whether the run is open, its items listed after the fold. */
  open?: boolean | undefined
  onToggle: () => void
  as?: ElementType
  columns?: number
  className?: string
  /** The fold's own `data-entity-id`, when it presents the items it folds to the host. */
  id?: string | undefined
  /** The IDs of the items it folds, presented while it is closed (with `id`). */
  presents?: readonly string[] | undefined
  /**
   * What the fold says in place of "12 unchanged declarations", for a run that isn't of unchanged items, such as one
   * revision's items past a list's limit ("95 more tools"). Open, the fold reads "Hide " before it.
   */
  label?: string | undefined
} & FoldWords) {
  // Closed, it is one thing drawn in the place of the run it folds; open, its items are, and it is their control.
  useDrawnItem(false, !open)
  const still = useMedium() === 'static'
  const hides = open && !still
  const action = still ? {} : {'data-projections-action': ''}
  const messages = useKitMessages()
  const label = said === undefined ? foldWords(count, hides, noun, kind, singular, messages, nounData) : saidWords(said, hides, messages)
  const button = (
    <Interactive
      still={
        <span className="pk-fold-button" data-still="">
          <span className="pk-fold-label">{label}</span>
        </span>
      }
    >
      <button
        type="button"
        className="pk-fold-button"
        onClick={onToggle}
        aria-expanded={open}
        title={open ? label : formatKitMessage('fold.show', {label: labelWord(label, said, noun, messages)}, messages)}
        data-projections-control=""
      >
        <FoldGlyph open={open} />
        <span className="pk-fold-label">{label}</span>
      </button>
    </Interactive>
  )
  return (
    <Element
      className={`pk-fold${className ? ` ${className}` : ''}`}
      data-fold={open ? 'open' : 'closed'}
      {...surfaceMark('band')}
      {...listedMark(open ? 0 : count)}
      {...(id === undefined ? {} : {'data-entity-id': id, ...action})}
      {...(id === undefined || open || presents === undefined || presents.length === 0
        ? {}
        : {[entityAliasesAttribute]: JSON.stringify(presents)})}
    >
      {Element === 'tr' ? <td colSpan={columns}>{button}</td> : button}
    </Element>
  )
}

/**
 * The fold's glyph: chevrons pointing apart (Lucide's `chevrons-up-down`), the run opens both ways; open, chevrons
 * pointing together (`chevrons-down-up`).
 */
export function FoldGlyph({open}: {open: boolean}) {
  return (
    <svg
      className="pk-fold-icon"
      viewBox="0 0 24 24"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {keyed(open ? ChevronsDownUp : ChevronsUpDown, ([tag, attributes]) => `${tag}${JSON.stringify(attributes)}`).map(
        ([key, [tag, attributes]]) => createElement(tag, {key, ...attributes}),
      )}
    </svg>
  )
}

const warned = new Set<string>()
/** Warns once per noun that already starts with "unchanged", since the fold adds it itself. */
/**
 * How a fold names what it folds: the bare plural noun for them (`noun`), for example `declarations`, with its declared
 * `singular` for a fold of one (never derived: without it, one is said in the plural), or, with none declared for them,
 * their `kind` exactly as written, which it counts as `declaration (12) unchanged` (`kindCountText`).
 * The fold adds "unchanged" itself: a `noun` of `unchanged declarations` would read "12 unchanged unchanged declarations".
 */
export type FoldWords =
  | {
      noun: string
      singular?: string | undefined
      /**
       * The noun whole, where it has more than `singular` and `plural`: the forms, grammar and locale a catalog of the
       * frame's language gave it (`localizedProjection`), which the fold says its form for the count from.
       */
      nounData?: NounData | undefined
      kind?: undefined
    }
  | {kind: string; noun?: undefined; singular?: undefined; nounData?: undefined}

/** How a band names cards of `kinds`: one kind's declared plural, else that kind as written; cards of several, `items`. */
export function bandWords(kinds: ReadonlySet<string>, noun: (kind: string) => SummaryNoun | undefined): FoldWords {
  const [kind, ...others] = kinds
  if (kind === undefined || others.length) return {noun: 'items'}
  const words = noun(kind)
  return words ? {noun: words.plural, singular: words.singular, nounData: words} : {kind}
}

/**
 * A closed fold's `label` as an argument of `fold.show`: a word of the locale its message was found in (`fold.unchanged`
 * or `fold.unchanged-kind`), or, for a label the renderer `said`, text of a language the kit doesn't know (a
 * translated `useMessage`), isolated as data.
 */
function labelWord(label: string, said: string | undefined, noun: string | undefined, messages: KitMessages): MessageWord | string {
  if (said !== undefined) return label
  else return kitMessageWord(label, messages, noun === undefined ? 'fold.unchanged-kind' : 'fold.unchanged')
}

/**
 * A fold's label in the kit's `messages`: `12 unchanged declarations` (`fold.unchanged`; `1 unchanged declaration` with
 * a declared `singular`, else one is said in the plural), else `declaration (12) unchanged` (`fold.unchanged-kind`);
 * open, `Hide 12 unchanged declarations` or `Hide unchanged declaration (12)`.
 */
function foldWords(
  count: number,
  open: boolean,
  noun: string | undefined,
  kind: string | undefined,
  singular: string | undefined,
  messages: KitMessages,
  nounData: NounData | undefined,
): string {
  if (noun === undefined) {
    return formatKitMessage(open ? 'fold.hide-unchanged-kind' : 'fold.unchanged-kind', {count, kind: kind ?? ''}, messages)
  }
  warnUnchangedNoun(noun)
  return formatKitMessage(
    open ? 'fold.hide-unchanged' : 'fold.unchanged',
    {count, noun: nounData ?? {singular: singular ?? noun, plural: noun}},
    messages,
  )
}

/**
 * What a fold says of a run in its own words (`label`): as given, and open, `Hide 95 more tools` (`fold.hide`), the
 * renderer's words isolated as data, whatever their language.
 */
function saidWords(said: string, open: boolean, messages: KitMessages): string {
  return open ? formatKitMessage('fold.hide', {label: said}, messages) : said
}

function warnUnchangedNoun(noun: string) {
  if (!/^unchanged\b/iu.test(noun.trim()) || warned.has(noun)) return
  warned.add(noun)
  // eslint-disable-next-line no-console -- a renderer author's mistake the page would otherwise only show as doubled words
  console.warn(`Fold: noun "${noun}" starts with "unchanged", which the fold adds itself; pass the bare noun.`)
}
