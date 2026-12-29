// A noun's form for a plural category, a case and a variant (`:kit:noun`), from the forms its catalog gave it.
import type {NounForms, NounVariant} from '../../protocol/frame-messages.js'
import type {NounData} from './functions.js'

/** The forms `word` says in `kase` of `variant`: the variant's, else the noun's own; the case's, else the nominative. */
function formsOf(word: NounData, kase: string, variant: string): NounForms | undefined {
  const set: NounData | NounVariant = ownEntry(word.variants, variant) ?? word
  return ownEntry(set.cases, kase) ?? set.forms
}

/** `named`'s own entry under `name`, never one it inherits (`constructor`); undefined without a name or an entry. */
function ownEntry<T>(named: Readonly<Record<string, T>> | undefined, name: string): T | undefined {
  if (named && name && Object.hasOwn(named, name)) return named[name]
  else return undefined
}

/** `word`'s form for a plural `category`: by its forms where it has them, else `singular` for `one` and `plural` otherwise. */
export function formOf(word: NounData, category: Intl.LDMLPluralRule, kase: string, variant: string): string {
  const forms = formsOf(word, kase, variant)
  if (forms) return forms[category] ?? forms.other
  else if (category === 'one') return word.singular
  else return word.plural
}
