// The expansion budget's attempts: an unexported declaration's type is written out while it is short, and by its name
// once its expansion runs past the budget. A type an expansion names is often named again, from every declaration that
// uses it and from inside other expansions, and expanding it again each time grows exponentially with how deeply such
// types nest. So every attempt is remembered, its text or that it ran past the budget, and the next attempt in the
// same context reuses it without expanding again. What it met (an unresolved type, a file it names) is recorded for the
// whole extraction already, so nothing is lost by not expanding again.
//
// An attempt's context is everything its text depends on besides the type:
// - how deep it starts: the depth limit cuts a deeper one sooner, which can make it shorter or, by letting a type it
//   names fit, longer;
// - the declaration being rendered and the type-parameter scopes around it, which name type parameters (`T`, `T#1`);
// - which of the types it checks for around it, to write by name where they recur, are around it when it starts. So
//   each attempt notes every type it checks for, and which of those were around it; it's reused only where exactly
//   those are around, which makes every check answer the same, and so the whole expansion run the same.
// - nothing outside it otherwise: one whose unresolved types are judged by a declaration around it (see `reached`),
//   not one it renders, isn't remembered, since elsewhere it would record others.
// The text is then exactly what expanding it again would give.
import type ts from 'typescript'
import type {Trail} from './text.js'
import {EXPANSION_BUDGET} from '../constants.js'

/** A type or declared symbol an expansion checks for among those around it. */
type Item = ts.Type | ts.Symbol

interface Attempt {
  /** How many declarations were being rendered around it when it started. */
  readonly frames: number
  /** Every type and symbol it checked for among those around it, to write by name where it recurs. */
  readonly checked: Set<Item>
  /** Whether its text depends on nothing outside it but which of `checked` are around it. */
  local: boolean
}

/** An attempt remembered: what it checked for, which of those were around it, and what it gave. */
interface Remembered {
  readonly checked: ReadonlySet<Item>
  readonly around: ReadonlySet<Item>
  /** Its text, or nothing when it ran past the budget, so the type is written by name. */
  readonly text: string | undefined
}

/** Where an expansion was attempted: its declaration, type-parameter scopes and depth, as `Budgets.attempt` keys it. */
type Place = string

export class Budgets {
  /** Attempts remembered: by type, the name that spells it, and where. */
  readonly #memory = new Map<ts.Type, Map<ts.Symbol, Map<Place, Remembered[]>>>()
  /** Each declaration and type-parameter symbol named in a `Place`, numbered. */
  readonly #numbers = new Map<ts.Node | ts.Symbol | undefined, number>()
  /** The attempts in progress, outermost first. */
  readonly #attempts: Attempt[] = []

  /**
   * Whether `item` is among the types around (`trail`), so it is written by name where it recurs. Every attempt in
   * progress notes that its text depends on the answer.
   */
  has(trail: Trail, item: Item): boolean {
    for (const attempt of this.#attempts) attempt.checked.add(item)
    return trail.has(item)
  }

  /**
   * Note that rendering read the declaration at `index` among those being rendered (an unresolved type judged by what
   * it writes): an attempt that started inside it depends on what's around it.
   */
  reached(index: number): void {
    for (const attempt of this.#attempts) if (index < attempt.frames) attempt.local = false
  }

  /**
   * `value`, spelled by `named`, expanded by `expand` (with `seen` around it, inside the declarations `frames` and the
   * type-parameter scopes `parameters`) while the text fits the budget, else by `name`; as remembered, without
   * expanding, where an attempt in the same context is.
   */
  attempt(
    value: ts.Type,
    named: ts.Symbol,
    seen: Trail,
    frames: readonly ts.Node[],
    parameters: readonly (readonly ts.Symbol[])[],
    expand: () => string,
    name: () => string,
  ): string {
    const place = this.#place(frames[0], parameters, seen)
    const known = this.#memory
      .get(value)
      ?.get(named)
      ?.get(place)
      ?.find(item => sameAround(item, seen))
    if (known) {
      // What the remembered attempt checked, the attempts around this one depend on too.
      for (const attempt of this.#attempts) for (const item of known.checked) attempt.checked.add(item)
      return known.text ?? name()
    }
    const attempt: Attempt = {frames: frames.length, checked: new Set(), local: true}
    this.#attempts.push(attempt)
    let expanded: string
    try {
      expanded = expand()
    } finally {
      this.#attempts.pop()
    }
    const text = expanded.length <= EXPANSION_BUDGET ? expanded : undefined
    if (attempt.local) {
      const around = new Set([...attempt.checked].filter(item => seen.has(item)))
      this.#remember(value, named, place, {checked: attempt.checked, around, text})
    }
    return text ?? name()
  }

  /** A node's or symbol's number here. */
  #number(item: ts.Node | ts.Symbol | undefined): number {
    const known = this.#numbers.get(item)
    const number = known ?? this.#numbers.size
    if (known === undefined) this.#numbers.set(item, number)
    return number
  }

  /** Where an attempt is: the declaration rendered, the type-parameter scopes around it, and how deep it starts. */
  #place(scope: ts.Node | undefined, parameters: readonly (readonly ts.Symbol[])[], seen: Trail): Place {
    const scopes = parameters.map(symbols => symbols.map(symbol => this.#number(symbol)).join(',')).join('|')
    return `${this.#number(scope)}:${scopes}:${seen.size}`
  }

  /** Remember an attempt at `value`, spelled by `named`, at `place`. */
  #remember(value: ts.Type, named: ts.Symbol, place: Place, remembered: Remembered): void {
    const byName = this.#memory.get(value) ?? new Map<ts.Symbol, Map<Place, Remembered[]>>()
    const places = byName.get(named) ?? new Map<Place, Remembered[]>()
    places.set(place, [...(places.get(place) ?? []), remembered])
    byName.set(named, places)
    this.#memory.set(value, byName)
  }
}

/** Whether exactly the types a remembered attempt found around it among those it checked are around (`seen`). */
function sameAround(remembered: Remembered, seen: Trail): boolean {
  let found = 0
  for (const item of seen) {
    if (!remembered.checked.has(item)) continue
    if (!remembered.around.has(item)) return false
    found += 1
  }
  return found === remembered.around.size
}
