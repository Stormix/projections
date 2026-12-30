import type {NounData} from '@githubnext/projections-renderer-sdk/presentation'
import type {NounForms, NounVariant} from '@githubnext/projections-renderer-sdk/protocol'

/** `words` with `more` before each of its forms (in every case and variant), its grammar and locale kept. */
export function moreNoun(words: NounData): NounData {
  const more = (form: string) => `more ${form}`
  const forms = words.forms && moreForms(words.forms, more)
  const cases = words.cases && moreCases(words.cases, more)
  const variants =
    words.variants &&
    Object.fromEntries(
      Object.entries(words.variants).map(([name, variant]): [string, NounVariant] => {
        const variantCases = variant.cases && moreCases(variant.cases, more)
        return [name, {forms: moreForms(variant.forms, more), ...(variantCases ? {cases: variantCases} : {})}]
      }),
    )
  return {
    ...words,
    singular: more(words.singular),
    plural: more(words.plural),
    ...(forms ? {forms} : {}),
    ...(cases ? {cases} : {}),
    ...(variants ? {variants} : {}),
  }
}

/** Each case's `forms` changed by `change`. */
function moreCases(cases: Readonly<Record<string, NounForms>>, change: (form: string) => string): Record<string, NounForms> {
  return Object.fromEntries(Object.entries(cases).map(([name, forms]) => [name, moreForms(forms, change)]))
}

/** `forms` with each form changed by `change`. */
function moreForms(forms: NounForms, change: (form: string) => string): NounForms {
  const categories: readonly Intl.LDMLPluralRule[] = ['zero', 'one', 'two', 'few', 'many']
  const changed: Partial<Record<Intl.LDMLPluralRule, string>> = {}
  for (const category of categories) {
    const form = forms[category]
    if (form !== undefined) changed[category] = change(form)
  }
  return {...changed, other: change(forms.other)}
}
