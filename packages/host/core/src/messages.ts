// The host's fixed words, one catalog: each message has a stable ID and its English default, and is a whole message,
// never a fragment put together with others (decision 0095), as the kit's are (`kitMessages`). The host's components
// read them through `useHostMessage`. The IDs are the contract: renaming or removing one is a breaking change, and a
// new word the host shows gets one here. A message with arguments is MessageFormat 2, formatted by the renderer SDK
// (`formatHostMessage`).
import {
  formatMessage,
  isLocaleTag,
  localeChain,
  messageArguments,
  messageResolver,
  formatMessageParts,
  messageWord,
  type MessageFormatting,
  type MessageNoun,
  type MessageWord,
} from '@githubnext/projections-renderer-sdk/presentation'
import {hostMessagesLocale} from './constants.js'

/** The host's fixed words by stable ID, in English. */
export const hostMessages = {
  /** The summary bar's accessible name. */
  'summary.label': 'Summary',
  /** The summary bar's figure for what the Changes scope hides: the control that shows every item. */
  'summary.show-all': 'Show all',
  /** The accessible name of the summary bar's control for the figures that don't fit. */
  'summary.more': 'More of the summary',
  /** What pressing a pressed filter toggle does, as its tooltip. */
  'filter.show-every-item': 'Show every item',
  /** What pressing the regenerated values' toggle does, as its tooltip. */
  'filter.regenerated-only': 'Show only the items whose generated values were regenerated from the same inputs',
  /** What pressing the volatile values' toggle does, as its tooltip. */
  'filter.varied-only': 'Show only the items that varied within tolerance',
  /** What pressing the structural rules' toggle does, as its tooltip. */
  'filter.rule-breaking-only': 'Show only the items that break a structural rule',
  /** The filter control's name. */
  'filter.label': 'Filter',
  /** The filter field's tooltip and placeholder. */
  'filter.rows': 'Filter rows',
  /** The control that closes the projections pane. */
  'pane.close': 'Close projections pane',
  /** The full screen control, while the view isn't full screen. */
  'fullscreen.enter': 'Enter full screen',
  /** The full screen control, while the view is full screen. */
  'fullscreen.exit': 'Exit full screen',
  /** What the view says while it compares two extractions in the browser. */
  'explorer.computing': 'Computing the comparison in this browser…',
  /** The title of what the view says when two extractions can't be compared. */
  'explorer.incomparable': "These extractions can't be compared.",
  /** What the view says when a projection has no extractions. */
  'explorer.no-extractions': 'No extractions are available for this projection.',
  /** The control that tries comparing again. */
  'explorer.try-again': 'Try again',
  /** The structural rules' panel and control. */
  'rules.label': 'Structural rules',
  /** The list of items that break a structural rule. */
  'rules.violations': 'Violations',
  /** The list of rule violations that span several items. */
  'rules.violations-across': 'Violations across several items',
  /** The heading of what an item breaks among the structural rules. */
  'rules.broken-by-item': 'Structural rules it breaks',
  /** The heading of the rules' exceptions. */
  'rules.exceptions': 'Exceptions',
  /** The heading of the rule violations that span several items. */
  'rules.across': 'Across several items',
  /** The heading of the rules not judged. */
  'rules.not-judged': 'Not judged',
  /** The toolbar's accessible name. */
  'toolbar.label': 'Projection toolbar',
  /** The toolbar's control for what doesn't fit in it. */
  'toolbar.more': 'More',
  /** A toolbar popover's mark while something in it needs attention. */
  'toolbar.needs-attention': 'Needs attention',
  /** The toolbar's More menu's section of playback controls. */
  'toolbar.playback': 'Playback',
  /** The toolbar's More menu's section of the variation filters. */
  'toolbar.variation': 'Variation',
  /** The toolbar's More menu's section of zoom controls. */
  'toolbar.zoom': 'Zoom',
  /** The toolbar's More menu's section of the filter. */
  'toolbar.filter': 'Filter',
  /** The settings menu's control. */
  'settings.label': 'Settings',
  /** The control that closes an item's details. */
  'details.close': 'Close details',
  /** The heading of what changed in an item's details. */
  'details.changed': 'Changed',
  /** The accessible name of an item's changed fields. */
  'details.changed-fields': 'Changed fields',
  /** What an item's details say when the comparison changed none of its fields. */
  'details.no-field-changed': 'No field changed.',
  /** What an item's details say when the comparison didn't change it. */
  'details.no-changes': 'No changes in this comparison.',
  /** The heading of an item's properties. */
  'details.properties': 'Properties',
  /** The heading of what changed in an item's detail card. */
  'details.what-changed': 'What changed',
  /** The accessible name of an item's fields. */
  'details.fields': 'Fields',
  /** What an item's detail card says of an unchanged item. */
  'details.unchanged': 'Unchanged.',
  /** The heading and name of an item's volatile values. */
  'details.volatile-values': 'Volatile values',
  /** The tooltip of a generated value's mark. */
  'details.generated': 'Generated by the extractor (for example by a language model), not extracted from the code',
  /** The accessible name of an item's generated values. */
  'details.generated-values': 'Generated values',
  /** A generated value's mark. */
  'details.generated-mark': 'Generated',
  /** The toggle that shows a changed generated value as a word diff. */
  'details.word-diff': 'Word diff',
  /** What an item's raw details say when it has no properties. */
  'details.no-properties': 'No properties.',
  /** The term for an item's identity in its raw details. */
  'details.identity': 'Identity',
  /** The term for an item's kind in its raw details. */
  'details.kind': 'Kind',
  /** The term for an item's change in its raw details. */
  'details.change': 'Change',
  /** What an item's raw details say when it has no source evidence. */
  'details.no-evidence': 'No source evidence.',
  /** The heading of where in the code an item is. */
  'details.where': 'Where in the code',
  /** The heading of an item's connections. */
  'details.connections': 'Connections',
  /** The mark of an item's connection from another. */
  'details.from': 'From',
  /** The mark of an item's connection to another. */
  'details.to': 'To',
  /** What assistive technology hears before the items an item connects to. */
  'details.outgoing': 'Outgoing to',
  /** What assistive technology hears before the items that connect to an item. */
  'details.incoming': 'Incoming from',
  /** The table view's column of changes. */
  'table.change': 'Change',
  /** The table view's column of entities. */
  'table.entity': 'Entity',
  /** The table view's column of relationships. */
  'table.relationship': 'Relationship',
  /** The table view's column of kinds. */
  'table.kind': 'Kind',
  /** The table view's column of a relationship's source. */
  'table.from': 'From',
  /** The table view's column of a relationship's target. */
  'table.to': 'To',
  /** The table view's column of an item's Before revision. */
  'table.before': 'Before',
  /** The table view's column of an item's After revision. */
  'table.after': 'After',
  /** The table view's column of an item's summary. */
  'table.summary': 'Summary',
  /** The table view's column of IDs. */
  'table.id': 'ID',
  /** The table view's column of steps. */
  'table.step': 'Step',
  /** What the view says while it updates. */
  'status.updating': 'Updating…',
  /** The scope switch's accessible name. */
  'scope.label': 'Scope',
  /** The scope switch's Changes scope. */
  'scope.changes': 'Changes',
  /** What the scope switch says beside the Changes scope when it hides nothing. */
  'scope.nothing-hidden': 'nothing hidden',
  /** The control that shows what the Changes scope hides. */
  'scope.show-all': 'Show all',
  /** The revisions picker's name. */
  'revisions.label': 'Revisions',
  /** The control that swaps the two revisions. */
  'revisions.swap': 'Swap',
  /** What the revisions picker says before the revision a comparison starts from. */
  'revisions.compare-from': 'Compare from',
  /** The accessible name of the playback's position. */
  'playback.position': 'Transition position',
  /** The playback controls' accessible name. */
  'playback.label': 'Comparison playback',
  /** The control for the playback controls that don't fit. */
  'playback.more': 'More playback controls',
  /** The tooltip of the playback controls' menu. */
  'playback.title': 'Playback',
  /** The control that goes to the previous step. */
  'playback.previous': 'Previous step',
  /** The control that goes to the next step. */
  'playback.next': 'Next step',
  /** The heading of the playback's transition settings. */
  'playback.transition': 'Transition',
  /** The accessible name of the notice that not only the code changed. */
  'notices.attribution': 'Not only the code changed',
  /** The control that dismisses the notice that not only the code changed. */
  'notices.dismiss-attribution': 'Dismiss the notice that not only the code changed',
  /** The control that dismisses the renderer's notice. */
  'notices.dismiss-renderer': 'Dismiss the renderer notice',
  /** The control that dismisses `count` notices. */
  'notices.dismiss': `.input {$count :integer}
.match $count
one {{Dismiss the notice}}
* {{Dismiss these {$count} notices}}`,
  /** The tooltip of the control that dismisses the notice that not only the code changed. */
  'notices.dismiss-attribution-title': 'Dismiss the notice that not only the code changed. It stays in About this projection.',
  /** The tooltip of the control that dismisses the renderer's notice. */
  'notices.dismiss-renderer-title': 'Dismiss the renderer notice. It stays in About this projection.',
  /** The tooltip of the control that dismisses `count` notices. */
  'notices.dismiss-title': `.input {$count :integer}
.match $count
one {{Dismiss the notice. It stays in About this projection.}}
* {{Dismiss these {$count} notices. They stay in About this projection.}}`,
  /** What the view says, for assistive technology, once `count` dismissed notices moved to About this projection. */
  'notices.moved': `.input {$count :integer}
.match $count
one {{The notice moved to About this projection.}}
* {{The {$count} notices moved to About this projection.}}`,
  /** The accessible name and heading of a list of notices. */
  'notices.label': 'Notices',
  /** The comparison mode control's name. */
  'mode.label': 'Comparison mode',
  /** The zoom controls' name. */
  'zoom.label': 'Zoom',
  /** The control that chooses how the view shows a projection. */
  'view.show-as': 'Show as',
  /** The accessible name of the views a projection can be shown as. */
  'view.presentation': 'Presentation',
  /** The accessible name of a renderer's controls. */
  'controls.renderer': 'Renderer controls',
  /** The control that tells about the projection shown. */
  'about.title': 'About this projection',
  /** What About this projection says before the renderer it shows. */
  'about.showing': 'Showing:',
  /** The heading of About this projection's diagnostics and limitations. */
  'about.diagnostics': 'Diagnostics and limitations',
  /** The accessible name of the stage's controls. */
  'stage.controls': 'Stage controls',
  /** The accessible name of the divider between the revisions. */
  'stage.divider': 'Comparison divider',
  /** The rules control's accessible name with the rules' standing (`status`), where it can't filter. */
  'rules.label-status': 'Structural rules: {$status}',
  /** The tooltip of the revision a comparison starts from, by its `label` (empty for none). */
  'revisions.compare-from-label': `.input {$label :string}
.match $label
|| {{Compare from: nothing}}
* {{Compare from: {$label}}}`,
  /** A revision picker with no revision chosen. */
  'revisions.none': 'None',
  /** The revisions picker's choice of no revision to compare from, in its list. */
  'revisions.none-option': 'Nothing (show one revision)',
  /** The name of the revision a comparison goes to. */
  'revisions.to': 'To',
  /** The name of the one revision a view shows. */
  'revisions.show': 'Show',
  /** The tooltip of the revision a comparison goes to, by its `label`. */
  'revisions.to-label': 'To: {$label}',
  /** The tooltip of the one revision a view shows, by its `label`. */
  'revisions.show-label': 'Show: {$label}',
  /** The merged revisions picker's name, by the revisions compared (`before`, `after`). */
  'revisions.pair': 'Revisions: {$before} → {$after}',
  /** The merged revisions picker's name, by the one revision shown (`label`). */
  'revisions.one': 'Revision: {$label}',
  /** What a pane says while the embedder extracts the pair. */
  'pane.extracting': 'Extracting…',
  /** What a pane says while the embedder compares the pair. */
  'pane.comparing': 'Comparing…',
  /** What a pane says while its `renderer` loads. */
  'pane.loading-renderer': 'Loading the {$renderer} renderer…',
  /** The accessible name of an item's properties, by its `id`. */
  'details.properties-of': 'Properties of {$id}',
  /** The comparison mode menu's name, with the `mode` it shows. */
  'mode.current': 'Comparison mode: {$mode}',
  /** What assistive technology hears before the view a chip says is shown (`view`). */
  'view.showing': 'Showing {$view}',
  /**
   * A chip's control that returns from the table or text `view` (`table`, `text`) to the `renderer` (empty when it has
   * no title).
   */
  'view.showing-return': `.input {$view :string}
.input {$renderer :string}
.match $view $renderer
table || {{Showing table; show the renderer}}
table * {{Showing table; show the {$renderer} renderer}}
text || {{Showing text; show the renderer}}
text * {{Showing text; show the {$renderer} renderer}}
* || {{Showing {$view}; show the renderer}}
* * {{Showing {$view}; show the {$renderer} renderer}}`,
  /** A figure's total in its noun, its form for the count: `1 table`, `12 tables`. */
  'summary.count': '{$count :integer} {$noun :kit:noun count=$count}',
  /** What pressing a figure's toggle does, by the noun's plural (`things`): `Show only the tables`. */
  'summary.show-only': 'Show only the {$things :kit:noun}',
  /** What pressing a figure's toggle does, for a `kind` nothing names (empty without one): `Show only service`. */
  'summary.show-only-kind': `.input {$kind :string}
.match $kind
|| {{Show only these items}}
* {{Show only {$kind}}}`,
  /** What pressing one of a figure's change counts (`delta`) does: `Show only the tables added`. */
  'summary.show-only-delta': `.input {$delta :string}
.match $delta
added {{Show only the {$things :kit:noun} added}}
removed {{Show only the {$things :kit:noun} removed}}
modified {{Show only the {$things :kit:noun} modified}}
* {{Show only the {$things :kit:noun} {$delta}}}`,
  /** `summary.show-only-delta` for a `kind` nothing names (empty without one): `Show only service added`. */
  'summary.show-only-kind-delta': `.input {$kind :string}
.input {$delta :string}
.match $kind $delta
|| added {{Show only these items added}}
|| removed {{Show only these items removed}}
|| modified {{Show only these items modified}}
|| * {{Show only these items {$delta}}}
* added {{Show only {$kind} added}}
* removed {{Show only {$kind} removed}}
* modified {{Show only {$kind} modified}}
* * {{Show only {$kind} {$delta}}}`,
} as const

/** A stable ID of one of the host's fixed words (`hostMessages`). */
export type HostMessageId = keyof typeof hostMessages

/** Every one of the host's fixed words, by ID. */
export type HostMessages = Readonly<Record<HostMessageId, string>>

/** The arguments each of the host's messages with arguments takes, by ID. */
export interface HostMessageArguments {
  /** How many notices the control dismisses. */
  'notices.dismiss': {count: number}
  /** How many notices moved. */
  'notices.moved': {count: number}
  /** The rules' standing. */
  'rules.label-status': {status: string}
  /** The revision's label, empty for none. */
  'revisions.compare-from-label': {label: string}
  /** The revision's label. */
  'revisions.to-label': {label: string}
  /** The revision's label. */
  'revisions.show-label': {label: string}
  /** The labels of the revisions compared. */
  'revisions.pair': {before: string; after: string}
  /** The revision's label. */
  'revisions.one': {label: string}
  /** The renderer's title. */
  'pane.loading-renderer': {renderer: string | MessageWord}
  /** The item's ID. */
  'details.properties-of': {id: string}
  /** The comparison mode's name. */
  'mode.current': {mode: string | MessageWord}
  /** The view's name, as drawn beside it. */
  'view.showing': {view: unknown}
  /** The view's kind, and the renderer's title (empty without one). */
  'view.showing-return': {view: string; renderer: string | MessageWord}
  /** The figure's total, and its noun, whose form for the count `:kit:noun` says. */
  'summary.count': {count: number; noun: MessageNoun}
  /** The noun's plural. */
  'summary.show-only': {things: string}
  /** The kind as written, empty without one. */
  'summary.show-only-kind': {kind: string}
  /** The noun's plural, and the change. */
  'summary.show-only-delta': {things: string; delta: string}
  /** The kind as written (empty without one), and the change. */
  'summary.show-only-kind-delta': {kind: string; delta: string}
  /** How many notices the control dismisses. */
  'notices.dismiss-title': {count: number}
}

/** The ID of one of the host's messages with arguments. */
export type HostMessageWithArguments = keyof HostMessageArguments

/** The host's words in one language: some or all of its messages by ID, each MessageFormat 2, typed by its English. */
export type HostCatalog = Partial<Record<HostMessageId, string>>

/** Each host message's locale where it isn't English, by the words it is in (`resolveHostMessages`). */
const messageLocales = new WeakMap<HostMessages, Readonly<Partial<Record<HostMessageId, string>>>>()

/** The IDs of the host's words, in the catalog's order. */
const hostMessageIds = Object.keys(hostMessages).filter((id): id is HostMessageId => Object.hasOwn(hostMessages, id))

/** Overrides and catalogs that already reported a problem, so each reports once. */
const reported = new Set<string>()

/** Whether `wording` may say `id`: MessageFormat 2 taking its English's arguments; else reported once. */
function wordsAs(id: HostMessageId, wording: unknown, where: string): wording is string {
  if (typeof wording !== 'string' || wording.trim() === '') return false
  let problem: string | undefined
  try {
    const english = messageArguments(hostMessages[id])
    const own = messageArguments(wording)
    problem = own.size === english.size && [...own].every(name => english.has(name)) ? undefined : 'takes other arguments than its English'
  } catch (error) {
    problem = `isn't MessageFormat 2: ${error instanceof Error ? error.message : 'it does not parse'}`
  }
  if (problem === undefined) return true
  if (!reported.has(`${where}\u0000${wording}`)) {
    reported.add(`${where}\u0000${wording}`)
    // eslint-disable-next-line no-console -- a host's mistake: the message says its English instead
    console.error(`${where}['${id}'] ${problem}; the English is used instead.`)
  }
  return false
}

/** The host's messages whose English takes arguments, formatted where they're said rather than when resolved. */
const withArguments: ReadonlySet<HostMessageId> = new Set(hostMessageIds.filter(id => messageArguments(hostMessages[id]).size > 0))

/**
 * One catalog in `locale` with only the entries that word the host's messages (`wordsAs`). A message without arguments
 * is formatted here, in `locale`, since the host says such a word as written (`useHostMessage`).
 */
function wellFormed(catalog: HostCatalog | undefined, where: string, locale: string): HostCatalog {
  return Object.fromEntries(
    hostMessageIds.flatMap(id => {
      const wording = catalog?.[id]
      if (!wordsAs(id, wording, where)) return []
      return [[id, withArguments.has(id) ? wording : formatMessage(wording, locale, {})]]
    }),
  )
}

/**
 * The host's words for a viewer of `locale`: each message's override (`overrides`) if it has one, else the first
 * locale of the chain (`pt-BR`, `pt`, then English) whose catalog (`catalogs`) has it, else its English. A message
 * keeps the locale it was found in, and `formatHostMessage` formats it there. Every wording is MessageFormat 2, and one
 * without arguments is formatted as it is resolved, so `useHostMessage` says it as written. A wording that isn't
 * MessageFormat 2, or takes other arguments than its English, is reported and left out.
 */
export function resolveHostMessages(
  overrides: HostCatalog | undefined,
  {locale, catalogs}: {locale?: string | undefined; catalogs?: Readonly<Record<string, HostCatalog>> | undefined} = {},
): HostMessages {
  if (!overrides && !catalogs) return hostMessages
  const replaced = wellFormed(overrides, 'overrides', hostMessagesLocale)
  const translated = Object.fromEntries(
    Object.entries(catalogs ?? {}).flatMap(([tag, catalog]) =>
      isLocaleTag(tag) ? [[tag, wellFormed(catalog, `catalogs.${tag}`, tag)]] : [],
    ),
  )
  // The catalogs alone: a message none of them words keeps the built-in English, which `formatHostMessageIn` tells apart.
  const resolve = messageResolver(localeChain(locale), [translated])
  const resolved: Record<HostMessageId, string> = {...hostMessages}
  const locales: Partial<Record<HostMessageId, string>> = {}
  for (const id of hostMessageIds) {
    const override = replaced[id]
    const found = override === undefined ? resolve(id) : {source: override, locale: hostMessagesLocale}
    if (found === undefined) continue
    resolved[id] = found.source
    // Every wording an override or a catalog gave, English included, so the built-in English is told from it.
    locales[id] = found.locale
  }
  messageLocales.set(resolved, locales)
  return resolved
}

/** The locale `messages` says `id` in: the one its words were found in (`resolveHostMessages`), else English. */
function localeOf(messages: HostMessages, id: HostMessageId): string {
  return messageLocales.get(messages)?.[id] ?? hostMessagesLocale
}
/**
 * The ID of one of the host's messages written around one value drawn on its own, whose words `spokenAround` gives:
 * `view.showing`.
 */
export type HostSpokenSlotId = 'view.showing'

/** The ID of one of the host's messages without arguments: a word said as it is written (`useHostMessage`). */
export type HostWordId = Exclude<HostMessageId, HostMessageWithArguments>

/** One of the host's messages with arguments in `messages` (the English by default), formatted with `args`. */
export function formatHostMessage<Id extends HostMessageWithArguments>(
  id: Id,
  args: HostMessageArguments[Id],
  messages: HostMessages = hostMessages,
  formatting: MessageFormatting = {},
): string {
  return formatMessage(messages[id], localeOf(messages, id), args, formatting)
}

/**
 * `formatHostMessage` in `locale` where the message is the host's own built-in English, so a caller that names a
 * locale gets its digits; wording from a catalog or an override, English included, is formatted in the locale it was
 * found in, so its plurals stay its own.
 */
export function formatHostMessageIn<Id extends HostMessageWithArguments>(
  locale: string | undefined,
  id: Id,
  args: HostMessageArguments[Id],
  messages: HostMessages = hostMessages,
): string {
  // The built-in English (no override or catalog gave it) is formatted in the caller's locale.
  const worded = hostMessageWordedIn(id, messages)
  const formattedIn = worded ?? locale ?? hostMessagesLocale
  return formatMessage(messages[id], formattedIn, args)
}

/**
 * The locale an override or a catalog worded `id` in (`resolveHostMessages`); undefined for the built-in English, whose
 * pattern says its arguments in the viewer's language.
 */
export function hostMessageWordedIn(id: HostMessageId, messages: HostMessages = hostMessages): string | undefined {
  const builtIn = messageLocales.get(messages)?.[id] === undefined && messages[id] === hostMessages[id]
  if (builtIn) return undefined
  else return localeOf(messages, id)
}

/**
 * The host's own English as an argument of one of its messages (a mode's name, a renderer's title, both English until
 * they have catalogs): words of a known language, not isolated as data is (`messageWord`).
 */
export function hostWord(text: string): MessageWord {
  return messageWord(text, hostMessagesLocale)
}

/** The words of `source` before and after its one `value`; undefined unless it says the value exactly once. */
function aroundOne(source: string, locale: string, value: string): [string, string] | undefined {
  const marker = {drawn: true}
  const gaps: string[] = []
  let gap = ''
  for (const piece of formatMessageParts(source, locale, {[value]: marker}, {isolate: false})) {
    if (piece.type === 'value') {
      gaps.push(gap)
      gap = ''
    } else gap += piece.value
  }
  const [before] = gaps
  return gaps.length === 1 && before !== undefined ? [before, gap] : undefined
}

/**
 * The text of one of the host's messages around one value drawn on its own: before it and after it, spoken, so a
 * component puts each in a visually hidden span beside the value. A wording that doesn't say the value exactly once
 * says the English instead.
 */
export function spokenAround<Id extends HostSpokenSlotId>(
  id: Id,
  value: keyof HostMessageArguments[Id] & string,
  messages: HostMessages = hostMessages,
): [string, string] {
  return aroundOne(messages[id], localeOf(messages, id), value) ?? aroundOne(hostMessages[id], hostMessagesLocale, value) ?? ['', '']
}
