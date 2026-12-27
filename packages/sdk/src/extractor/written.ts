// A declaration's written form (api/v0's `data.written`, docs/design/signature-pieces.md): its text as its language
// writes it, as ordered fragments that join to exactly `data.signature`.
import type {DataOf} from '@githubnext/projections-schemas'

/** One fragment of a declaration's written form: its text, the `contract` structure it belongs to, and what it is. */
export type WrittenFragment = NonNullable<DataOf<'api/v0', 'entities', 'function'>['written']>[number]

/** What a written fragment is, lexically. */
export type WrittenKind = NonNullable<WrittenFragment['kind']>

/**
 * A declaration's written form, built a fragment at a time, so `signature` and `fragments` (`data.written`) come from
 * the same calls and always agree.
 */
export class Written {
  readonly #fragments: WrittenFragment[] = []

  /**
   * Appends `text`, belonging to the `contract` structure `of` (a JSON Pointer) and of kind `kind`. Empty text appends
   * nothing.
   */
  push(text: string, {of, kind}: {of?: string; kind?: WrittenKind} = {}): this {
    if (!text) return this
    this.#fragments.push({text, ...(of === undefined ? {} : {of}), ...(kind === undefined ? {} : {kind})})
    return this
  }

  /** The declaration's text: the fragments' texts joined, `data.signature`. */
  get signature(): string {
    return writtenText(this.#fragments)
  }

  /** The fragments so far, in order: `data.written`. */
  get fragments(): WrittenFragment[] {
    return this.#fragments.map(fragment => ({...fragment}))
  }
}

/** Whether a fragment belonging to `of` belongs to the structure `structure`: its pointer, or one inside it. */
function belongsTo(of: string | undefined, structure: string): boolean {
  return of !== undefined && (of === structure || of.startsWith(`${structure}/`))
}

/**
 * A written form's text: every fragment's joined, or, given a structure's JSON Pointer `of`, only the fragments that
 * belong to it (whose `of` is that pointer or one inside it).
 */
export function writtenText(fragments: readonly WrittenFragment[], of?: string): string {
  const kept = of === undefined ? fragments : fragments.filter(fragment => belongsTo(fragment.of, of))
  return kept.map(fragment => fragment.text).join('')
}
