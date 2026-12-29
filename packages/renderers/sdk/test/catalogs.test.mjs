import {test} from 'node:test'
import assert from 'node:assert/strict'
import {formatMessage, isLocaleTag, localeChain, messageResolver} from '../dist/presentation.js'

test("a viewer's locale chain is the locale, each shorter tag, then English, each canonical and said once", () => {
  assert.deepEqual(localeChain('pt-BR'), ['pt-BR', 'pt', 'en'])
  assert.deepEqual(localeChain('zh-Hant-TW'), ['zh-Hant-TW', 'zh-Hant', 'zh', 'en'])
  assert.deepEqual(localeChain('EN-gb'), ['en-GB', 'en'])
  assert.deepEqual(localeChain('de-CH-u-co-phonebk'), ['de-CH', 'de', 'en'])
  assert.deepEqual(localeChain('en'), ['en'])
  assert.deepEqual(localeChain(undefined), ['en'])
  assert.deepEqual(localeChain('not a tag!'), ['en'])
  // A tag whose chain is only English is a tag all the same.
  assert.ok(isLocaleTag('en-u-nu-latn'))
  assert.ok(!isLocaleTag('not a tag!'))
})

test('a message comes from the first locale of the chain that has it, and within it from the most specific owner', () => {
  const kit = {en: {'status.added': 'Added', 'table.change-heading': 'Change'}, de: {'status.added': 'Hinzugefügt'}}
  const renderer = {en: {'table.change-heading': 'Difference'}}
  const repository = {en: {'table.change-heading': 'Delta'}}
  const resolve = messageResolver(localeChain('de-AT'), [repository, renderer, kit])
  // German has it: the kit's German, though the repository rewords its English.
  assert.deepEqual(resolve('status.added'), {source: 'Hinzugefügt', locale: 'de'})
  // German doesn't: English, and the repository's rewording of it before the renderer's and the kit's.
  assert.deepEqual(resolve('table.change-heading'), {source: 'Delta', locale: 'en'})
  assert.deepEqual(messageResolver(['en'], [renderer, kit])('table.change-heading'), {source: 'Difference', locale: 'en'})
  assert.equal(resolve('no.such-id'), undefined)
  // A catalog's locale is matched whatever its case.
  assert.deepEqual(messageResolver(localeChain('pt-BR'), [{'pt-br': {x: 'olá'}}])('x'), {source: 'olá', locale: 'pt-BR'})
})

test('an English message a Japanese viewer falls back to is formatted with English plurals, its noun with its own', () => {
  const resolve = messageResolver(localeChain('ja'), [
    {en: {'fold.unchanged': '{$count :integer} unchanged {$noun :kit:noun count=$count}'}},
  ])
  const found = resolve('fold.unchanged')
  assert.equal(found?.locale, 'en')
  const workflow = {singular: 'workflow', plural: 'workflows'}
  assert.equal(formatMessage(found.source, found.locale, {count: 1, noun: workflow}), '1 unchanged workflow')
  // A Japanese message with only an English noun still says the noun's English form for one.
  assert.equal(formatMessage('{$count :integer}件の{$noun :kit:noun count=$count}', 'ja', {count: 1, noun: workflow}), '1件のworkflow')
  // A noun in Polish says Polish's forms: its own plural rules, not the message's.
  const task = {singular: 'zadanie', plural: 'zadania', locale: 'pl'}
  assert.equal(formatMessage('{$noun :kit:noun count=$count}', 'en', {count: 1, noun: task}), 'zadanie')
})

test('a catalog keyed with extensions is found by its base locale and formats in its own, its numbering system included', () => {
  const resolve = messageResolver(localeChain('en'), [{'en-u-nu-arab': {count: '{$count :integer} items'}}])
  const found = resolve('count')
  assert.equal(found.locale, 'en-u-nu-arab')
  assert.equal(formatMessage(found.source, found.locale, {count: 1234}), '\u0661\u066c\u0662\u0663\u0664 items')
})

test("a noun says its form by its own locale's plural rules, not the message's", () => {
  // French says one for 0, English other.
  const noun = {singular: 'flux', plural: 'flux pluriel', locale: 'fr'}
  assert.equal(formatMessage('{$count :integer} {$noun :kit:noun count=$count}', 'en', {count: 0, noun}), '0 flux')
})
