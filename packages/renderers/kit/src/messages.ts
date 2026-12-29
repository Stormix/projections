// The kit's fixed words, one catalog: each message has a stable ID and its English default, and is a whole message,
// never a fragment put together with others. A renderer replaces any of them through `MountOptions.messages`, and the
// kit's components read them through `useKitMessage`. The IDs are the contract: renaming or removing one is a breaking
// change, and a new word the kit shows gets one here.
//
// A message with arguments (a count, a noun, a name) is a Unicode MessageFormat 2 message (decision 0099), formatted
// by the renderer SDK (`formatMessage`) with the `kit` functions that word nouns (`:kit:noun`), lists
// (`:kit:list`) and case (`:kit:case`); `KitMessageArguments` says what each takes. The guide to the kit's words lists the few that still say
// their English (docs/guides/renderer-kit-words.md). Don't compose new sentences from fragments.
import {
  formatMessage,
  formatMessageParts,
  generatedLabel,
  generatedTitle,
  isLocaleTag,
  localeChain,
  messageArguments,
  messageResolver,
  messageWord,
  noChangesWords,
  variedBeyondLabel,
  type MessageFormatting,
  type MessageNoun,
  type MessageWord,
  type MessagePiece,
} from '@githubnext/projections-renderer-sdk/presentation'
import {kitMessagesLocale} from './constants/messages.js'

/** The kit's fixed words by stable ID, in English: what every renderer shows unless it replaces one (`MountOptions.messages`). */
export const kitMessages = {
  /** A change's status: an added item. */
  'status.added': 'Added',
  /** A change's status: a removed item. */
  'status.removed': 'Removed',
  /** A change's status: a modified item. */
  'status.modified': 'Modified',
  /** A change's status: a renamed item whose content is unchanged. */
  'status.renamed': 'Renamed',
  /** A change's status: an unchanged item. */
  'status.unchanged': 'Unchanged',
  /** A renamed and added item's change, in titles and accessible names (`describeChange`). */
  'status.renamed-and-added': 'Renamed and added',
  /** A renamed and removed item's change, in titles and accessible names (`describeChange`). */
  'status.renamed-and-removed': 'Renamed and removed',
  /** A renamed and modified item's change, in titles and accessible names (`describeChange`). */
  'status.renamed-and-modified': 'Renamed and modified',
  /** The volatile marker's accessible name and tooltip (`VariedMarker`). */
  'status.varied-beyond-tolerance': variedBeyondLabel,
  /** The heading of a table's column of changes (`DataTable`). */
  'table.change-heading': 'Change',
  /** An absent revision's title without a noun, where the comparison neither adds nor removes it (`AbsentDomain`). */
  'absent.not-in-revision': 'Not in this revision',
  /** An absent revision's title without a noun, before a change that adds it. */
  'absent.not-added-yet': 'Not added yet',
  /** An absent revision's title without a noun, after a change that removes it. */
  'absent.removed': 'Removed',
  /** What an absent revision says when it can't name its missing inputs. */
  'absent.explanation': "What this projection describes doesn't exist at this revision.",
  /** What an absent revision says when it can't name its missing inputs, before a change that adds them. */
  'absent.explanation-adds': "What this projection describes doesn't exist at this revision. This change adds it.",
  /** What an absent revision says when it can't name its missing inputs, after a change that removes them. */
  'absent.explanation-removes': "What this projection describes doesn't exist at this revision. This change removes it.",
  /** What a comparison without changes says below its heading (`NoChanges`), as the host and the CLI say it. */
  'no-changes.explanation': noChangesWords({title: ''}).detail,
  /** A renderer's empty state's default title (`EmptyDomain`). */
  'empty.no-visible-entities': 'No visible entities',
  /** The default title of a legend of entity kinds (`KindLegend`). */
  'legend.entity-kinds': 'Entity kinds',
  /** The default accessible name of a list of relationships (`RelationshipList`). */
  'relationships.list': 'Relationships',
  /** The title shown when the renderer couldn't connect to its host. */
  'failure.not-connected': 'Renderer not connected',
  /** The title shown when the host's document couldn't be read for presentation. */
  'failure.comparison': 'This comparison could not be presented',
  /** The title shown when the renderer failed while drawing (`RendererBoundary`). */
  'failure.presentation': 'This presentation could not be rendered',
  /** What follows a drawing failure's message. */
  'failure.presentation-fallback': "The host's table and text views remain available.",
  /** The graph canvas's scrolling region's accessible name. */
  'graph.scrollable': 'Scrollable graph',
  /** What the graph canvas says while it lays out. */
  'graph.laying-out': 'Laying out the graph…',
  /** The graph canvas's title when an extraction has no entities. */
  'graph.empty': 'No entities to show',
  /** What the graph canvas says below `graph.empty`. */
  'graph.empty-explanation': 'This extraction has no entities.',
  /** The graph canvas's title when a comparison has no entities at the current point. */
  'graph.empty-at-point': 'No entities at this point',
  /** What the graph canvas says below `graph.empty-at-point`. */
  'graph.empty-at-point-explanation': 'Move the timeline to see the other state.',
  /** The accessible name of the graph canvas's list of shared dependencies. */
  'graph.shared-dependencies': 'Shared dependencies',
  /** The accessible name of the list of relationships one arrow stands for. */
  'graph.one-arrow-relationships': 'Relationships drawn as one arrow',
  /** The mark beside a generated field's name (`GeneratedMark`). */
  'generated.label': generatedLabel,
  /** The generated mark's tooltip. */
  'generated.title': generatedTitle,
  /** The heading of a changed generated passage's Before side. */
  'generated.before': 'Before',
  /** The heading of a changed generated passage's After side. */
  'generated.after': 'After',
  /** What a generated passage's side says when that side has none. */
  'generated.none': 'None',
  /** The toggle that shows a regenerated passage's Before wording. */
  'generated.before-wording': "Before's wording",
  /** The toggle that shows a regenerated passage's After wording. */
  'generated.after-wording': "After's wording",
  /** The toggle that shows a changed generated passage as a word diff. */
  'generated.word-diff': 'Word diff',
  /**
   * The mark between removed text and the added text that replaces it in an inline diff, where the two would otherwise
   * touch and read as one (`ReplacedBy`): `20 → 25`, not `2025`. A sign drawn for sighted readers only.
   */
  'inline-diff.replaced-by': '→',
  /** What assistive technology hears for an empty cell of a matrix grid, by default (`MatrixGrid`). */
  'matrix.vacant': 'None',
  /** What assistive technology hears for a filled cell of a matrix grid without an item of its own, by default. */
  'matrix.present': 'Present',
  /** An absent revision's title with a noun (`label`, as it starts a title), before a change that adds it (`AbsentDomain`). */
  'absent.noun-not-added-yet': '{$label :kit:noun} not added yet',
  /** An absent revision's title with a noun (`label`, as it starts a title), after a change that removes it. */
  'absent.noun-removed': '{$label :kit:noun} removed',
  /** An absent revision's title with a noun, where the comparison neither adds nor removes it. */
  'absent.noun-not-in-revision': 'No {$noun :kit:noun} at this revision',
  /**
   * What an absent revision says of the missing inputs it names (`names`, with `absent.more` last when it names only
   * some), `count` of them in all, by what the comparison does to them (`change`: `adds`, `removes` or `none`).
   */
  'absent.missing': `.input {$count :integer}
.input {$change :string}
.local $listed = {$names :kit:list serial=false}
.match $count $change
one adds {{{$listed} doesn't exist at this revision. This change adds it.}}
one removes {{{$listed} doesn't exist at this revision. This change removes it.}}
one * {{{$listed} doesn't exist at this revision.}}
* adds {{{$listed} don't exist at this revision. This change adds them.}}
* removes {{{$listed} don't exist at this revision. This change removes them.}}
* * {{{$listed} don't exist at this revision.}}`,
  /** The last of the missing inputs `absent.missing` names, for the `count` it doesn't. */
  'absent.more': '{$count :integer useGrouping=never} more',
  /** A fold of `count` unchanged items its `noun` names (`Fold`, a graph's fold of parts): `12 unchanged declarations`. */
  'fold.unchanged': `.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
{{{$count} unchanged {$things}}}`,
  /** An opened `fold.unchanged`, as the way to fold its items again. */
  'fold.hide-unchanged': `.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
{{Hide {$count} unchanged {$things}}}`,
  /** A fold of `count` unchanged items of a `kind` without declared words, named as written: `service (3) unchanged`. */
  'fold.unchanged-kind': '{$kind :kit:noun} ({$count :integer}) unchanged',
  /** An opened `fold.unchanged-kind`. */
  'fold.hide-unchanged-kind': 'Hide unchanged {$kind :kit:noun} ({$count :integer})',
  /** A fold of unchanged items of several kinds, each counted (`counts`, `count.noun` or `count.kind`), most first. */
  'fold.unchanged-kinds': 'Unchanged: {$counts :kit:list serial=false}',
  /** An opened `fold.unchanged-kinds`. */
  'fold.hide-kinds': 'Hide {$counts :kit:list serial=false}',
  /**
   * A fold of `count` items its `noun` names that the comparison added, removed or modified alike (`status`), as a
   * graph folds them: `48 tables removed`.
   */
  'fold.changed': `.input {$count :integer}
.input {$status :string}
.local $things = {$noun :kit:noun count=$count}
.match $status
added {{{$count} {$things} added}}
removed {{{$count} {$things} removed}}
modified {{{$count} {$things} modified}}
* {{{$count} {$things} {$status}}}`,
  /** An opened `fold.changed`: `Hide 48 removed tables`. */
  'fold.hide-changed': `.input {$count :integer}
.input {$status :string}
.local $things = {$noun :kit:noun count=$count}
.match $status
added {{Hide {$count} added {$things}}}
removed {{Hide {$count} removed {$things}}}
modified {{Hide {$count} modified {$things}}}
* {{Hide {$count} {$status} {$things}}}`,
  /** `fold.changed` for a `kind` without declared words, named as written: `table (48) removed`. */
  'fold.changed-kind': `.input {$count :integer}
.input {$status :string}
.local $kindWord = {$kind :kit:noun}
.match $status
added {{{$kindWord} ({$count}) added}}
removed {{{$kindWord} ({$count}) removed}}
modified {{{$kindWord} ({$count}) modified}}
* {{{$kindWord} ({$count}) {$status}}}`,
  /** An opened `fold.changed-kind`: `Hide removed table (48)`. */
  'fold.hide-changed-kind': `.input {$count :integer}
.input {$status :string}
.local $kindWord = {$kind :kit:noun}
.match $status
added {{Hide added {$kindWord} ({$count})}}
removed {{Hide removed {$kindWord} ({$count})}}
modified {{Hide modified {$kindWord} ({$count})}}
* {{Hide {$status} {$kindWord} ({$count})}}`,
  /** What a fold's control does while it is closed, for its tooltip and accessible name: `Show 12 unchanged declarations`. */
  'fold.show': 'Show {$label}',
  /** What a fold says while it is open, of a run that isn't of unchanged items (`Fold`'s `label`): `Hide 95 more tools`. */
  'fold.hide': 'Hide {$label}',
  /** `count` items its `noun` names, as a fold counts each kind: `6 columns`. */
  'count.noun': `.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
{{{$count} {$things}}}`,
  /** `count` items of a `kind` without declared words, named as written: `index (2)`. */
  'count.kind': '{$kind :kit:noun} ({$count :integer})',
  /** A comparison without changes, scoped by what its projection tracks (`NoChanges`): `No workflow changes`. */
  'no-changes.noun': 'No {$noun :kit:noun} changes',
  /** A comparison without changes whose projection declares no noun, by its `title`: `No changes tracked by “CI”`. */
  'no-changes.title': 'No changes tracked by “{$title}”',
  /** The graph canvas's accessible name, with how many entities it draws. */
  'graph.label': 'Graph, {$count :integer useGrouping=never} entities',
  /** The graph canvas footer's control that lists its `count` shared dependencies. */
  'graph.inspect-shared': 'Inspect {$count :integer useGrouping=never} shared dependencies',
  /** What the graph canvas notes under a drawing where `count` relationships' labels had no room. */
  'graph.labels-without-room': `.input {$count :integer useGrouping=never}
.match $count
one {{{$count} edge label had no room: hover an edge for its kinds.}}
* {{{$count} edge labels had no room: hover an edge for its kinds.}}`,
  /** The status of a graph card standing for `count` relationships the comparison changed alike (`status`): `Added · 40`. */
  'graph.status-count': `.input {$count :integer}
.input {$status :string}
.match $status
added {{Added · {$count}}}
removed {{Removed · {$count}}}
modified {{Modified · {$count}}}
renamed {{Renamed · {$count}}}
* {{{$status} · {$count}}}`,
  /** What a changed generated passage says when only its reason (`why`) changed, not its wording (`GeneratedText`). */
  'generated.same-wording': '{$why}; the wording is the same',
  /**
   * A graph card's accessible name: `Inspect` when it is a control (`action`: `inspect`, else `none`), then its kind
   * line (`kind`, empty without one) and its `label`.
   */
  'graph.card': `.input {$action :string}
.input {$kind :string}
.match $action $kind
inspect || {{Inspect {$label}}}
inspect * {{Inspect {$kind} {$label}}}
* || {{{$label}}}
* * {{{$kind} {$label}}}`,
  /** A relationship's accessible name: `Inspect relationship` when it is a control (`action`: `inspect`), and its `name`. */
  'graph.relationship': `.input {$action :string}
.match $action
inspect {{Inspect relationship {$name}}}
* {{Relationship {$name}}}`,
  /** An accessible name's clauses (`clauses`: its name, then what it says of the item), joined: `Inspect job build, Added`. */
  'graph.clauses': '{$clauses :kit:list type=unit}',
  /** A renamed card's clause in its accessible name, with its `label` before. */
  'graph.was': 'was {$label}',
  /** The clause of a rewired relationship's accessible name for its old route. */
  'graph.old-endpoints': 'old endpoints',
  /** The clause of a rewired relationship's accessible name for its new route. */
  'graph.new-endpoints': 'new endpoints',
  /** How many of a tray's cards (`count`) show a `change`, in its accessible name: `3 added`. */
  'graph.tray-change': `.input {$count :integer}
.input {$change :string}
.match $change
added {{{$count} added}}
removed {{{$count} removed}}
modified {{{$count} modified}}
renamed {{{$count} renamed}}
* {{{$count} {$change}}}`,
  /** A changed field's line in an accessible name: its `field`, then its value `before` and `after`. */
  'field.modified': '{$field} {$before} to {$after}',
  /** An added field's line in an accessible name: its `field` and `value`. */
  'field.added': '{$field} {$value} added',
  /** A removed field's line in an accessible name: its `field` and `value`. */
  'field.removed': '{$field} {$value} removed',
  /**
   * A changed list field's line in an accessible name: its `field`, the members it lost (`removed`) and gained
   * (`added`), either of which may be empty.
   */
  'field.members': `.local $lost = {$removed :kit:list serial=false}
.local $gained = {$added :kit:list serial=false}
.input {$change :string}
.match $change
both {{{$field} {$lost} removed and {$gained} added}}
removed {{{$field} {$lost} removed}}
* {{{$field} {$gained} added}}`,
  /** A changed value for assistive technology, around its two values as drawn: `was 1.6, now 1.7`. */
  'value.was-now': 'was {$before}, now {$after}',
  /** A value the change removed, for assistive technology, before it as drawn. */
  'value.was': 'was {$before}',
  /** A value the change added, for assistive technology, before it as drawn. */
  'value.now': 'now {$after}',
  /** A member a list gained, for assistive technology, before it as drawn. */
  'value.added': 'added {$value}',
  /** A member a list lost, for assistive technology, before it as drawn. */
  'value.removed': 'removed {$value}',
  /** A route's changed request method, for assistive technology, before its pills as drawn (`HttpMethod`): `Modified: method GET to POST, `. */
  'route.method-changed': '{{Modified: method {$before} to {$after}, }}',
  /**
   * A status a domain words in several parts (`parts`), drawn as one string in sentence case (`statusLine`):
   * `Moved, replace and import`. The kit's own renamed and changed status is a whole message instead
   * (`status.renamed-and-modified`).
   */
  'status.joined': `.local $worded = {$parts :kit:case style=sentence}
{{{$worded :kit:list serial=false}}}`,
} as const

/** A stable ID of one of the kit's fixed words (`kitMessages`). */
export type KitMessageId = keyof typeof kitMessages

/**
 * The arguments each of the kit's messages with arguments takes, by ID: a count is a number, a noun the words that name
 * what is counted (`MessageNoun`: a declared `{singular, plural}`, or a kind as written), and anything else as it is
 * shown, never worded. Every other message takes none.
 */
export interface KitMessageArguments {
  /** The noun as it starts a title (`Workflow`). */
  'absent.noun-not-added-yet': {label: MessageNoun}
  /** The noun as it starts a title (`Workflow`). */
  'absent.noun-removed': {label: MessageNoun}
  /** The noun as written (`workflow`). */
  'absent.noun-not-in-revision': {noun: MessageNoun}
  /** How many inputs are missing, what the comparison does to them, and the names shown (each an element, then `absent.more`). */
  'absent.missing': {count: number; change: 'adds' | 'removes' | 'none'; names: readonly unknown[]}
  /** How many missing inputs `absent.missing` doesn't name. */
  'absent.more': {count: number}
  /** How many items the fold holds, and the noun that names them. */
  'fold.unchanged': {count: number; noun: MessageNoun}
  /** How many items the fold holds, and the noun that names them. */
  'fold.hide-unchanged': {count: number; noun: MessageNoun}
  /** How many items the fold holds, and their kind as written. */
  'fold.unchanged-kind': {count: number; kind: string}
  /** How many items the fold holds, and their kind as written. */
  'fold.hide-unchanged-kind': {count: number; kind: string}
  /** Each kind's count, worded (`count.noun`, `count.kind`), most first. */
  'fold.unchanged-kinds': {counts: readonly (string | MessageWord)[]}
  /** Each kind's count, worded (`count.noun`, `count.kind`), most first. */
  'fold.hide-kinds': {counts: readonly (string | MessageWord)[]}
  /** How many items the fold holds, the noun that names them, and their change (`added`, `removed`, `modified`). */
  'fold.changed': {count: number; noun: MessageNoun; status: string}
  /** How many items the fold holds, the noun that names them, and their change. */
  'fold.hide-changed': {count: number; noun: MessageNoun; status: string}
  /** How many items the fold holds, their kind as written, and their change. */
  'fold.changed-kind': {count: number; kind: string; status: string}
  /** How many items the fold holds, their kind as written, and their change. */
  'fold.hide-changed-kind': {count: number; kind: string; status: string}
  /** The fold's label. */
  'fold.show': {label: string | MessageWord}
  /** The fold's label, or a run's own words. */
  'fold.hide': {label: string | MessageWord}
  /** How many items, and the noun that names them. */
  'count.noun': {count: number; noun: MessageNoun}
  /** How many items, and their kind as written. */
  'count.kind': {count: number; kind: string}
  /** What the projection tracks (`presentation.noun`). */
  'no-changes.noun': {noun: MessageNoun}
  /** The projection's title. */
  'no-changes.title': {title: string | MessageWord}
  /** How many entities the graph draws. */
  'graph.label': {count: number}
  /** How many shared dependencies the list holds. */
  'graph.inspect-shared': {count: number}
  /** How many relationships' labels had no room. */
  'graph.labels-without-room': {count: number}
  /** How many relationships changed alike, and their change. */
  'graph.status-count': {count: number; status: string}
  /** The passage's reason, worded. */
  'generated.same-wording': {why: string}
  /** Whether the card is a control (`inspect`) or not (`none`), its kind line (empty without one) and its label. */
  'graph.card': {action: 'inspect' | 'none'; kind: string; label: string}
  /** Whether the relationship is a control (`inspect`) or not (`none`), and its name. */
  'graph.relationship': {action: 'inspect' | 'none'; name: string}
  /** The accessible name's clauses, in order. */
  'graph.clauses': {clauses: readonly string[]}
  /** The card's label before it was renamed. */
  'graph.was': {label: string}
  /** How many cards show the change, and the change. */
  'graph.tray-change': {count: number; change: string}
  /** The field's name (and phrase), and its values. */
  'field.modified': {field: string; before: string; after: string}
  /** The field's name (and phrase), and its value. */
  'field.added': {field: string; value: string}
  /** The field's name (and phrase), and its value. */
  'field.removed': {field: string; value: string}
  /** The field's name (and phrase), the members it lost and gained, and which it has (`both`, `removed`, `added`). */
  'field.members': {field: string; removed: readonly string[]; added: readonly string[]; change: 'both' | 'removed' | 'added'}
  /** The values as drawn, before and after. */
  'value.was-now': {before: unknown; after: unknown}
  /** The value as drawn. */
  'value.was': {before: unknown}
  /** The value as drawn. */
  'value.now': {after: unknown}
  /** The member as drawn. */
  'value.added': {value: unknown}
  /** The member as drawn. */
  'value.removed': {value: unknown}
  /** The methods before and after. */
  'route.method-changed': {before: string; after: string}
  /** The status's parts' words, each said once, in order. */
  'status.joined': {parts: readonly (string | MessageWord)[]}
}

/**
 * `text` as words of the kit's own language (English), such as one of its messages given to another (a fold's label in
 * `fold.show`): an argument that isn't isolated, as text of unknown direction is (`messageWord`).
 */
export function kitWord(text: string): MessageWord {
  return messageWord(text, kitMessagesLocale)
}

/**
 * `text`, formatted from the kit's message `id` in `messages`, as an argument of another of its messages (a fold's count
 * in `Hide {$label}`): a word of the locale that message was found in (`localeOf`), so a translated count inside an
 * English fallback is isolated as another language's words.
 */
export function kitMessageWord(text: string, messages: KitMessages, id: KitMessageId): MessageWord {
  return messageWord(text, localeOf(messages, id))
}

/**
 * The kit's words a label helper was given (`massFoldLabel`, `identicalGroupLabel`): its `messages`, or a BCP 47 locale
 * string from before the kit's words could be replaced, which says the kit's English (`kitMessages`).
 */
export function givenMessages(given: KitMessages | string): KitMessages {
  if (typeof given === 'string') return kitMessages
  else return given
}

/** The ID of one of the kit's messages with arguments (`KitMessageArguments`). */
export type KitMessageWithArguments = keyof KitMessageArguments

/** The ID of one of the kit's messages without arguments: a word said as it is written. */
export type KitWordId = Exclude<KitMessageId, KitMessageWithArguments>

/** Every one of the kit's fixed words, by ID: the English defaults with a renderer's replacements applied. */
export type KitMessages = Readonly<Record<KitMessageId, string>>

/** Whether `key` is the ID of one of the kit's fixed words. */
export function isKitMessageId(key: string): key is KitMessageId {
  return Object.hasOwn(kitMessages, key)
}

/** The ID of every one of the kit's fixed words, in the catalog's order. */
export const kitMessageIds: readonly KitMessageId[] = Object.keys(kitMessages).filter(isKitMessageId)

/** The arguments the English of each message with arguments takes, by ID; a message without any isn't here. */
const englishArguments: ReadonlyMap<KitMessageId, ReadonlySet<string>> = new Map(
  kitMessageIds.flatMap(id => {
    const names = messageArguments(kitMessages[id])
    return names.size ? [[id, names] as const] : []
  }),
)

/** Whether `id` is one of the kit's messages with arguments, formatted rather than said as written. */
export function takesArguments(id: KitMessageId): id is KitMessageWithArguments {
  return englishArguments.has(id)
}

/** The words a renderer may leave blank, because blank means something there: a legend without a title. */
const blankable: ReadonlySet<KitMessageId> = new Set(['legend.entity-kinds'])

/**
 * What is wrong with a replacement of a message with arguments, if anything: it isn't a MessageFormat 2 message, or
 * the arguments it takes aren't the English's.
 */
function argumentProblem(id: KitMessageId, override: string): string | undefined {
  const english = englishArguments.get(id)
  if (!english) return undefined
  return argumentsDiffer(english, override)
}

/** No arguments: what the English of a message without arguments takes, which its translation must take too. */
const noArguments: ReadonlySet<string> = new Set()

/**
 * What is wrong with a catalog's wording of a message, if anything: every wording in a catalog is MessageFormat 2, one
 * of a message without arguments included, so it must parse and take none.
 */
function translationProblem(id: KitMessageId, wording: string): string | undefined {
  return argumentsDiffer(englishArguments.get(id) ?? noArguments, wording)
}

/** What is wrong with `override` against the arguments its English takes (`english`), if anything. */
function argumentsDiffer(english: ReadonlySet<string>, override: string): string | undefined {
  let names: ReadonlySet<string>
  try {
    names = messageArguments(override)
  } catch (error) {
    return `isn't a MessageFormat 2 message: ${error instanceof Error ? error.message : 'it does not parse'}`
  }
  const same = names.size === english.size && [...names].every(name => english.has(name))
  if (same) return undefined
  const named = (set: ReadonlySet<string>) => [...set].map(name => `$${name}`).join(', ') || 'no arguments'
  return `takes ${named(names)}, not the English's ${named(english)}`
}

/**
 * What is wrong with `override` as a wording of `english`, if anything: it isn't MessageFormat 2, or takes other
 * arguments than the English.
 */
export function argumentsProblem(english: string, override: string): string | undefined {
  return argumentsDiffer(messageArguments(english), override)
}

/**
 * Each problem with a renderer's replacements of the kit's messages (`MountOptions.messages`), by ID: a replacement of
 * a message with arguments that isn't MessageFormat 2, or takes other arguments than its English. Each such message
 * says its English instead (`resolveKitMessages`).
 */
export function kitMessageProblems(overrides: Partial<Record<KitMessageId, string>> | undefined): {id: KitMessageId; problem: string}[] {
  if (!overrides) return []
  return kitMessageIds.flatMap(id => {
    const override = overrides[id]
    const problem = typeof override === 'string' ? argumentProblem(id, override) : undefined
    return problem === undefined ? [] : [{id, problem}]
  })
}

/** Replacements that already reported their problem, so each reports once. */
const reported = new Set<string>()

/**
 * Whether `override` replaces the English for `id`: a string, not blank unless blank means something there, and well
 * formed. `where` names the catalog it came from in what it reports.
 */
function replaces(id: KitMessageId, override: unknown, where: string, translated = false): override is string {
  if (typeof override !== 'string') return false
  if (override.trim() === '' && !blankable.has(id)) return false
  const problem = translated ? translationProblem(id, override) : argumentProblem(id, override)
  if (problem === undefined) return true
  if (!reported.has(`${where}\u0000${id}\u0000${override}`)) {
    reported.add(`${where}\u0000${id}\u0000${override}`)
    // eslint-disable-next-line no-console -- a renderer author's mistake: the message says its English instead
    console.error(`${where}['${id}'] ${problem}; the English is used instead.`)
  }
  return false
}

/** Each kit message's locale where it isn't English (the kit's catalog's language), by the words it is in. */
const messageLocales = new WeakMap<KitMessages, Readonly<Partial<Record<KitMessageId, string>>>>()

/** The locale `messages` says `id` in: the one its words were found in (`resolveKitMessages`), else English. */
export function localeOf(messages: KitMessages, id: KitMessageId): string {
  return messageLocales.get(messages)?.[id] ?? kitMessagesLocale
}

/**
 * The kit's words in one language: some or all of its messages by ID (`kitMessages`), each MessageFormat 2. Its type
 * comes from the English catalog, so an ID the kit doesn't have fails to type-check.
 */
export type KitCatalog = Partial<Record<KitMessageId, string>>

/** Catalogs of the kit's words by BCP 47 locale (`{fr: {'status.added': 'Ajouté'}}`): `MountOptions.catalogs`. */
export type KitCatalogs = Readonly<Record<string, KitCatalog>>

/** Where the kit's words come from besides its own English (`resolveKitMessages`). */
export interface KitMessageSources {
  /** The frame's BCP 47 locale (`init.locale`), whose chain (`localeChain`) the words are found in; English by default. */
  locale?: string | undefined
  /** Catalogs by locale (`MountOptions.catalogs`), each word found in the frame's chain before the kit's English. */
  catalogs?: Readonly<Record<string, Readonly<Record<string, string | undefined>>>> | undefined
  /**
   * The definition's catalogs by locale, as the host sends them (`RendererEnvironment.messages.definition`): its
   * rewording of the kit's words for its projection, found in each locale of the chain before the renderer's catalogs.
   */
  definition?: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined
}

/**
 * What a plain JavaScript caller's `catalogs` and `messages` would fail to type-check for: a locale that isn't a BCP 47
 * tag, and an ID neither the kit (`kitMessages`) nor the renderer's own `words` has, each said as where it is
 * (`catalogs['fr']['status.adde']`). Empty when they're sound.
 */
export function kitCatalogProblems(
  catalogs: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
  messages?: Readonly<Record<string, unknown>>,
  words?: Readonly<Record<string, unknown>>,
): string[] {
  const known = (id: string) => isKitMessageId(id) || (words !== undefined && Object.hasOwn(words, id))
  const unknown = (where: string, catalog: Readonly<Record<string, unknown>>) =>
    Object.keys(catalog).flatMap(id => (known(id) ? [] : [`${where}['${id}'] is neither the kit's message nor the renderer's (words)`]))
  return [
    ...unknown('messages', messages ?? {}),
    ...Object.entries(catalogs ?? {}).flatMap(([locale, catalog]) => [
      ...(isLocaleTag(locale) ? [] : [`catalogs['${locale}'] isn't a BCP 47 locale`]),
      ...unknown(`catalogs['${locale}']`, catalog),
    ]),
  ]
}

/** One locale's catalog with only the entries that replace the kit's words (`replaces`), each named by `where` in what it reports. */
function wellFormed(catalog: Readonly<Record<string, string | undefined>>, where: string): KitCatalog {
  return Object.fromEntries(kitMessageIds.flatMap(id => (replaces(id, catalog[id], where) ? [[id, catalog[id]]] : [])))
}

/**
 * The catalog of `locale` with only the entries that word the kit's messages, each MessageFormat 2 taking its English's
 * arguments: a message without arguments is formatted here, in `locale`, since the kit says it as written.
 */
function translation(catalog: Readonly<Record<string, unknown>>, locale: string, where: string): KitCatalog {
  return Object.fromEntries(
    kitMessageIds.flatMap(id => {
      const wording = catalog[id]
      if (!replaces(id, wording, where, true)) return []
      return [[id, takesArguments(id) ? wording : formatMessage(wording, locale, {})]]
    }),
  )
}

/** Each catalog of `catalogs` keyed by a BCP 47 locale, with only its entries that word the kit's messages (`translation`). */
function translations(
  catalogs: Readonly<Record<string, Readonly<Record<string, unknown>>>> | undefined,
  where: string,
): Record<string, KitCatalog> {
  return Object.fromEntries(
    Object.entries(catalogs ?? {}).flatMap(([locale, catalog]) =>
      isLocaleTag(locale) ? [[locale, translation(catalog, locale, `${where}.${locale}`)]] : [],
    ),
  )
}

/**
 * The kit's words with `overrides` replacing the English defaults: each ID takes the override it has, and every ID
 * without one keeps its English, as does one whose override isn't a string or is blank (but `legend.entity-kinds`,
 * which blank leaves out). A replacement of a message with arguments that isn't MessageFormat 2, or takes other
 * arguments than its English (`kitMessageProblems`), is reported as an error and keeps the English.
 *
 * With `sources`, a word without an override is found in the frame's locale chain (`pt-BR`, `pt`, then English) among
 * the definition's catalogs (`definition`), then the renderer's (`catalogs`), then in the kit's English: an override
 * (`MountOptions.messages`) beats a catalog, message by message.
 * A word found in another language than English keeps it, and `formatKitMessage` formats it there, its plurals and
 * numbers included. Every word in a catalog is MessageFormat 2, one without arguments included, which is formatted as
 * it is resolved; a catalog's word that doesn't parse, or takes other arguments than its English, keeps the English.
 */
export function resolveKitMessages(
  overrides: Readonly<Record<string, string | undefined>> | undefined,
  sources: KitMessageSources = {},
): KitMessages {
  if (!overrides && !sources.catalogs && !sources.definition) return kitMessages
  const replaced = wellFormed(overrides ?? {}, 'MountOptions.messages')
  const catalogs = translations(sources.catalogs, 'MountOptions.catalogs')
  const definition = translations(sources.definition, 'messages.definition')
  const resolve = messageResolver(localeChain(sources.locale), [definition, catalogs, {[kitMessagesLocale]: kitMessages}])
  const resolved: Record<KitMessageId, string> = {...kitMessages}
  const locales: Partial<Record<KitMessageId, string>> = {}
  for (const id of kitMessageIds) {
    const override = replaced[id]
    const found = override === undefined ? resolve(id) : {source: override, locale: kitMessagesLocale}
    if (found === undefined) continue
    resolved[id] = found.source
    if (found.locale !== kitMessagesLocale) locales[id] = found.locale
  }
  messageLocales.set(resolved, locales)
  return resolved
}

/**
 * One of the kit's messages with arguments in `messages` (the English by default), formatted with `args` in the locale
 * its words were found in (`resolveKitMessages`): English, the language of the kit's catalog and of a renderer's
 * replacements, unless a catalog of the frame's language had it, its plurals and numbers included. Each argument but a word (a noun, a list, a number) is wrapped in Unicode's first-strong isolates.
 */
export function formatKitMessage<Id extends KitMessageWithArguments>(
  id: Id,
  args: KitMessageArguments[Id],
  messages: KitMessages = kitMessages,
  formatting: MessageFormatting = {},
): string {
  return formatMessage(messages[id], localeOf(messages, id), args, formatting)
}

/**
 * `formatKitMessage`'s pieces: the message's text, and each argument given as anything but text (an element) as itself,
 * so a component can draw elements inside one of the kit's messages.
 */
export function formatKitMessageParts<Id extends KitMessageWithArguments>(
  id: Id,
  args: KitMessageArguments[Id],
  messages: KitMessages = kitMessages,
  formatting: MessageFormatting = {},
): MessagePiece[] {
  return formatMessageParts(messages[id], localeOf(messages, id), args, formatting)
}
