// The code breakdown renderer's fixed values: what a bar stacks, in which theme color, and how its numbers read.
import type {ThemeTokenName} from '@githubnext/projections-sdk/renderer'

/** A segment's width is its share of its bar: 0 to this. */
export const PERCENT = 100

/** A line count's segment of a bar: the entity data field it reads, its words and its theme color. */
export interface Segment {
  key: 'proved' | 'mutationChecked' | 'propertyTested' | 'unverified' | 'test' | 'other'
  label: string
  token: ThemeTokenName
  /** The share of `token` kept, in percent, the rest `INK` (`color-mix`); unset draws the token itself. */
  keep?: number
}

/**
 * The token a segment mixes toward for more ink: darker in light mode and brighter in dark, so a mix always moves away
 * from the card and gains contrast in both.
 */
export const INK: ThemeTokenName = 'color-fg'

/**
 * How much of the product hue each verification level keeps, the rest `INK`: each stronger level one step more ink, so
 * the levels read as an order (darker is more verified) in any color vision, where hues alone don't.
 */
export const LEVEL_KEEP = {propertyTested: 75, mutationChecked: 50, proved: 25} as const

/** How much of the olive `chart-4` tests keep, the rest `INK`: plain `chart-4` is under 3:1 against a light card. */
export const TEST_KEEP = 85

/**
 * The segments a bar stacks, left to right: product code by how far it is verified, strongest first, then tests, then
 * everything else. Product is one hue (`chart-8`), unverified as it is and each stronger level with more ink; tests are
 * olive (`chart-4`), across the blue–yellow axis that protanopia and deuteranopia keep, so product and test stay apart
 * there too; other is the neutral `color-border-emphasis` the palette reserves for "other". None is a change hue.
 */
export const SEGMENTS: readonly Segment[] = [
  {key: 'proved', label: 'Product, proved by Verus', token: 'chart-8', keep: LEVEL_KEEP.proved},
  {key: 'mutationChecked', label: 'Product, mutation-checked', token: 'chart-8', keep: LEVEL_KEEP.mutationChecked},
  {key: 'propertyTested', label: 'Product, property-tested', token: 'chart-8', keep: LEVEL_KEEP.propertyTested},
  {key: 'unverified', label: 'Product, unverified', token: 'chart-8'},
  {key: 'test', label: 'Test', token: 'chart-4', keep: TEST_KEEP},
  {key: 'other', label: 'Other: fixtures, docs, tooling… (counted, not in bars)', token: 'color-border-emphasis'},
]

/** Hexadecimal: the base of a `#rrggbb` theme color's channels. */
export const HEX_RADIX = 16

/** The view's sections in order; a section the extraction names that isn't here comes after them. */
export const GROUP_ORDER = ['Core', 'Comparators', 'Renderers', 'Extractors', 'Hosts and integrations', 'Tooling', 'Examples', 'Repository']

/** The words for an `other` line's kind, by the extraction's key. */
export const OTHER_KIND_WORDS: Readonly<Record<string, string>> = {
  fixtures: 'fixtures',
  generated: 'generated',
  vendored: 'vendored',
  docs: 'docs',
  config: 'config',
  tooling: 'tooling',
  examples: 'examples',
  stories: 'stories',
  benchmarks: 'benchmarks',
  assets: 'assets',
}

/** A ratio's denominator: test lines per this many product lines. */
export const PER_HUNDRED = 100

/** A percentage below this shows one decimal (`0.7%`); from it, a whole number (`42%`). */
export const DECIMAL_BELOW_PERCENT = 10

/** Where a step's mixed breakdown switches from Before's words (its languages) to After's. */
export const HALFWAY = 0.5

/** How many of its kinds an area's other lines name in their note. */
export const OTHER_NOTE_KINDS = 2
