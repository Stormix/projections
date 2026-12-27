// Which of a card's facts (its badges, header numbers and detail) show a presentation field (`presentationFields`), whose
// differences are never a change: each revision still shows its own value, but the diff marks none.
import {presentationFields, type Entity} from '@githubnext/projections-schemas'
import type {ComparisonModel} from '../model.js'

const none: ReadonlySet<string> = new Set()

/**
 * The presentation fields of a card's pair in `model`: those presentation for both revisions (`presentationFields`), by
 * their kind, so a card the canvas draws for several items (a group of identical changes) has its members'. None for a
 * card in one revision only, or outside a comparison of two extractions.
 */
export function cardPresentation(
  model: Partial<Pick<ComparisonModel, 'before' | 'after'>> | undefined,
  row: {before?: Entity | undefined; after?: Entity | undefined},
): ReadonlySet<string> {
  if (!model?.before || !model.after || !row.before || !row.after) return none
  return presentationFields({before: model.before, after: model.after}).of('entities', row.before, row.after)
}

/**
 * The top-level data field a `/data/<field>` pointer, or one into it (`/data/<field>/count`), lies in
 * (`CardMetric.path`): presentation covers a whole field. Undefined for any other pointer.
 */
export function pointedField(path: string | undefined): string | undefined {
  const token = path === undefined ? undefined : /^\/data\/([^/]+)(?:\/|$)/u.exec(path)?.[1]
  return token?.replaceAll('~1', '/').replaceAll('~0', '~')
}

/** Whether `field` is one of `presentation`'s fields. */
export function presented(field: string | undefined, presentation: ReadonlySet<string> | undefined): boolean {
  return field !== undefined && presentation?.has(field) === true
}
