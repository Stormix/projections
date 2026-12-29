// The host's fixed words, one catalog: each message has a stable ID and its English default, and is a whole message,
// never a fragment put together with others (decision 0095), as the kit's are (`kitMessages`). The host's components
// read them through `useHostMessage`. The IDs are the contract: renaming or removing one is a breaking change, and a
// new word the host shows gets one here. A message with arguments is MessageFormat 2, formatted by the renderer SDK
// (`formatHostMessage`).
import {formatMessage} from '@githubnext/projections-renderer-sdk/presentation'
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
  /** How many notices the control dismisses. */
  'notices.dismiss-title': {count: number}
}

/** The ID of one of the host's messages with arguments. */
export type HostMessageWithArguments = keyof HostMessageArguments

/** The ID of one of the host's messages without arguments: a word said as it is written (`useHostMessage`). */
export type HostWordId = Exclude<HostMessageId, HostMessageWithArguments>

/** One of the host's messages with arguments in `messages` (the English by default), formatted with `args`. */
export function formatHostMessage<Id extends HostMessageWithArguments>(
  id: Id,
  args: HostMessageArguments[Id],
  messages: HostMessages = hostMessages,
): string {
  return formatMessage(messages[id], hostMessagesLocale, args)
}
