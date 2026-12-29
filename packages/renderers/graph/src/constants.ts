// Named sizes, thresholds, limits and timings of this package (docs/maintainers/linting.md#rules-of-our-own).

// architecture/limits.ts

/** Above this many components (cards that aren't boundaries), a comparison's unchanged boundaries collapse. */
export const collapseAbove = 40
/**
 * Above this many components, one revision's boundaries collapse too. Up to it every component is drawn, and the
 * canvas opens at the readable text floor on its top row: one revision has no changes for collapsed boundaries to set
 * apart, and a row of summary cards would need a click on each to read. Past it, routing every relationship takes too
 * long to open, and far too long for `projections check`, which lays a document out dozens of times (an architecture
 * of 70 components and 180 relationships takes 0.8 s a layout in Node, several times that on a CI runner's browser).
 */
export const oneRevisionCollapseAbove = 60
/**
 * In an architecture large enough to collapse, this many or more unchanged components of one kind outside every boundary
 * (a request flow's tools, its background loops, its feature flags) fold into one card that counts them. Fewer stay
 * drawn: a kind with a handful or a dozen components, such as the stores and services flows end at, is what the overview
 * is for, while a kind with scores of them is a list the overview can only crowd.
 */
export const kindFoldMinimum = 20

/**
 * A kind the architecture's reach view lists (the `boundary` entities `reaches` ends at) folds with this many or more
 * unchanged components, whatever `kindFoldMinimum` says: the overview draws how flows get there, and the reach view
 * what each entry point reaches, so its unchanged summary would only cross the overview with a link from every entry.
 */
export const listedKindFoldMinimum = 2

/**
 * One revision's reach view lists this many entry points of each kind, and folds the rest: a module's background loops
 * or tools run to the hundreds, and the first dozen of each kind show what the grid says while the others stay a click
 * away.
 */
export const reachRowLimit = 12

// architecture/dossier.ts

/** How many calls away a card's **Reaches** looks for the outside systems a component reaches, unless the definition says. */
export const defaultReachCalls = 5
/** How many calls up a card's **Flags** looks for the flags its callers check, unless the definition says. */
export const defaultFlagCalls = 3
/** The most calls either fact can be set to look: past ten, a large service's call graph joins nearly every path. */
export const factCallLimit = 10

// dependencies/view.tsx

/**
 * Lines a package name wraps onto, after its dots: NuGet's long dotted IDs (`Microsoft.Extensions.Logging.Abstractions`)
 * show whole on narrower cards instead of cut short on one line.
 */
export const packageLabelLines = 3

/**
 * The longest package name a summary card's note names before its count (`stringio: +15 dependents`), in characters:
 * about what the note's line holds beside its kind on the narrowest card. A longer name
 * (`@opentelemetry/instrumentation-http`) would run past the card's edge, where a diff card doesn't cut the note, so the
 * note says the count alone (`+15 dependents`); the fold's card names its packages when it opens.
 */
export const reachNoteNameLimit = 16

// dependencies/dependency-fields.ts

/** A dependency's kinds as cargo-dependencies records them (`[{kind: 'dev', target: null}]`), written in words. */
export const dependencyKindsKey = 'kinds'

// facts/fields.ts

/** Choice values longer than this aren't offered (the protocol's limit), so neither are fields with longer pointers. */
export const choiceLength = 64
/** Most fields offered per control, within the protocol's 50 choices beside `none` and `kind`. */
export const fieldLimit = 40
/** Hex digits of a Git commit a package card shows, as Git abbreviates one. */
export const shortCommitLength = 12
/**
 * Hex digits of a package's integrity fingerprint a card shows when its contents changed at the same version: enough to
 * tell the two apart at a glance, as a short commit is.
 */
export const shortFingerprintLength = 8

// facts/changes.ts

/** The least number a card's change reads compactly (`12K`): a thousand. */
export const compactFrom = 1000

// facts/icons.ts

/** The most unknown icon names a notice lists before counting the rest, and how much of each name it quotes. */
export const listedIconNames = 5
export const quotedNameLength = 40

// facts/numbers.ts

/** Fraction digits a compact number tries, least first, before it is written out in full. */
export const compactFractionDigits = [1, 2, 3] as const
/** The maximum number of fractional digits shown by the non-compact fallback. */
export const fullFractionDigits = 20

// facts/metrics.ts

/**
 * Why a card whose number is written more precisely than either revision alone writes it is drawn in a form both
 * revisions share (the kit's `unionFormMark`), as `neutral-endpoints` reports it.
 */
export const toldApartReason =
  'its number is written as precisely as it takes to tell its two values apart, at every frame, so the change never reads as none'
