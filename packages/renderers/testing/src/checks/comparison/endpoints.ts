// The checks of a comparison's endpoints: neutral at progress 0 and 1, with no status text. Only an animated
// transition has endpoints: a side-by-side or swipe pane is a static comparison of its revision, which marks its side's
// changes (see `pane-marks`).
import type {EntitySample, StageSubject} from '../../types.js'
import {Passed, Skip, limit, samples, label, type Checks} from '../support.js'
import {acrossRevisions, difference, looks} from './support.js'
import {statusWords} from './status.js'
import {scaleFailures} from './scales.js'

const withoutAnimation =
  'The renderer has no animated mode, so no endpoints: its side-by-side and swipe panes are static comparisons, which mark their changes (pane-marks).'

export const endpointChecks: Pick<Checks, 'neutral-endpoints' | 'quiet-endpoints'> = {
  async 'neutral-endpoints'(driver, subject, {modes}) {
    if (subject.mode !== 'comparison') throw new Skip('Single extractions have no endpoints.')
    if (!modes.includes('animated')) throw new Skip(withoutAnimation)
    const failures: string[] = []
    const exempt = new Set<string>()
    let compared = 0
    // Categorical colours may be ranked over both revisions; what matters is that each keeps one colour.
    const palette = new Map<string, {color: string; at: string}>()
    for (const [progress, extraction] of [
      [0, subject.before],
      [1, subject.after],
    ] as const) {
      await driver.load(subject, {progress})
      const shown = await samples(driver)
      for (const sample of shown.values()) {
        for (const [category, color] of Object.entries(sample.categories)) {
          const seen = palette.get(category)
          if (!seen) palette.set(category, {color, at: label(progress)})
          else if (seen.color !== color) {
            failures.push(
              `Category "${category}" is painted ${seen.color} at ${seen.at} but ${color} at ${label(progress)}; a category keeps one colour for the whole transition.`,
            )
          }
        }
      }
      const unchanged = await driver.compare(extraction, extraction)
      await driver.load({mode: 'comparison', before: extraction, after: extraction, comparison: unchanged}, {progress})
      const neutral = await samples(driver)
      const scaled: Parameters<typeof scaleFailures>[0][number][] = []
      for (const [key, sample] of shown) {
        const reference = neutral.get(key)
        if (!reference) continue
        compared++
        if (sample.across || reference.across) {
          scaled.push({key, shown: sample.across?.scaled ?? [], reference: reference.across?.scaled ?? []})
        }
        // Read across revisions: a shared scale (checked below) and the union's order aren't emphasis.
        const [drawn, plain] = [acrossRevisions(sample), acrossRevisions(reference)]
        if (looks(drawn) !== looks(plain)) {
          const differs = difference(plain, {...drawn, box: reference.box, opacity: reference.opacity})
          // A unit the renderer draws in a form both revisions share says so, and why: listed, with how it differs.
          if (sample.unionForm) exempt.add(`Exempt (union form: ${sample.unionForm}) "${key}" at ${label(progress)}: ${differs}.`)
          else failures.push(`At ${label(progress)}, "${key}" is emphasized: compared with an unchanged comparison, ${differs}.`)
        }
      }
      failures.push(...scaleFailures(scaled, label(progress)))
    }
    if (!compared) throw new Skip('No entity is drawn in both the comparison and an unchanged comparison, so there is nothing to compare.')
    if (!failures.length && exempt.size) throw new Passed([...exempt].slice(0, limit))
    return [...failures, ...exempt]
  },

  async 'quiet-endpoints'(driver, subject, {modes}) {
    if (subject.mode !== 'comparison') throw new Skip('Single extractions have no endpoints.')
    if (!modes.includes('animated')) throw new Skip(withoutAnimation)
    const failures: string[] = []
    const named = ownText(subject)
    for (const progress of [0, 1]) {
      await driver.load(subject, {progress})
      for (const sample of (await samples(driver)).values()) {
        const word = shownStatus(sample, named)
        if (word) failures.push(`At ${label(progress)}, "${sample.key}" shows "${word}"; endpoints carry no status.`)
      }
    }
    return failures.slice(0, limit)
  },
}

/**
 * The status word an entity shows, if any: one in a part that states status (`EntitySample.status`), or else one in
 * its text that no name it draws holds, so a route `/Movies/Added`, a member `Removed` or a relationship drawn with its
 * target's name ("enqueues Send Recipient Removed Email") is a name. A name holds the word as a word or as a segment of
 * an identifier (`UseFileCreationTimeForDateAdded`, `AddedAt`), which a code cell breaks between its segments, so its
 * text reads "…ForDate Added". It draws its own name, its parts' and those of the items it relates (see `ownText`).
 */
function shownStatus(sample: EntitySample, named: (id: string) => readonly string[]): string | undefined {
  for (const text of sample.status ?? []) {
    const word = statusWords.exec(text)?.[0]
    if (word) return word
  }
  const drawn = [sample.id, ...sample.parts]
  for (const [word] of sample.text.matchAll(new RegExp(statusWords.source, 'gu'))) {
    // Capitalized, the word starts a word or an identifier's segment; a lowercase letter after it would continue it.
    const whole = new RegExp(`${word}(?![a-z])`, 'u')
    if (!drawn.some(id => named(id).some(text => whole.test(text)))) return word
  }
  return undefined
}

/**
 * Every string the items (entities and relationships) with an ID hold in either revision, with the ID itself, and those
 * of the items it relates: a relationship's ends, and an entity's relationships and the items at their other ends,
 * since a renderer draws a relationship with the name of what it links to. Items are indexed once, and each one's
 * strings collected the first time a status word asks for them.
 */
function ownText(subject: Extract<StageSubject, {mode: 'comparison'}>): (id: string) => readonly string[] {
  const items = new Map<string, unknown[]>()
  const related = new Map<string, Set<string>>()
  const relate = (a: string, b: string) => related.set(a, (related.get(a) ?? new Set()).add(b))
  for (const extraction of [subject.before, subject.after]) {
    for (const item of [...extraction.entities, ...extraction.relationships]) items.set(item.id, [...(items.get(item.id) ?? []), item])
    for (const {id, from, to} of extraction.relationships) {
      for (const end of [from, to]) {
        relate(id, end)
        relate(end, id)
      }
      relate(from, to)
      relate(to, from)
    }
  }
  const collected = new Map<string, string[]>()
  return id => {
    let texts = collected.get(id)
    if (texts) return texts
    texts = [id]
    // Data may nest JSON to any depth, so it is walked without recursion.
    const pending = [id, ...(related.get(id) ?? [])].flatMap(item => items.get(item) ?? [])
    while (pending.length) {
      const value = pending.pop()
      if (typeof value === 'string') texts.push(value)
      else if (typeof value === 'object' && value !== null) pending.push(...(Object.values(value) as unknown[]))
    }
    collected.set(id, texts)
    return texts
  }
}
