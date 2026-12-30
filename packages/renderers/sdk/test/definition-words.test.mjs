import {test} from 'node:test'
import assert from 'node:assert/strict'
import {definitionNoun, formatMessage, frameMessages, localizedProjection} from '../dist/presentation.js'
import {parseFrameMessages, parseHostMessage, parseRendererMessage} from '../dist/protocol.js'
import {dispatch, environmentOf} from '../dist/client/host-messages.js'

const channel = 'abcdefghijklmnop0123'
const envelope = message => ({projections: 0, channel, ...message})
const environment = {theme: {colorMode: 'dark', tokens: {'color-fg': '#fff'}}, reducedMotion: false, locale: 'pl'}
const extraction = {protocolVersion: 0, schema: 'graph/v0', entities: [], relationships: []}

const workflow = {
  forms: {one: 'przepływ', few: 'przepływy', many: 'przepływów', other: 'przepływu'},
  cases: {genitive: {one: 'przepływu', few: 'przepływów', many: 'przepływów', other: 'przepływu'}},
  variants: {short: {forms: {one: 'pp', other: 'pp.'}}},
  gender: 'masculine',
}

test("a noun's forms say each plural category of its language, and its cases and variants where it has them", () => {
  const noun = {singular: 'przepływ', plural: 'przepływy', ...workflow, locale: 'pl'}
  const say = (source, count) => formatMessage(source, 'pl', {count, noun})
  assert.equal(say('{$noun :kit:noun count=$count}', 1), 'przepływ')
  assert.equal(say('{$noun :kit:noun count=$count}', 2), 'przepływy')
  assert.equal(say('{$noun :kit:noun count=$count}', 5), 'przepływów')
  assert.equal(say('{$noun :kit:noun count=$count case=genitive}', 1), 'przepływu')
  // A case or variant the noun doesn't list says its own forms.
  assert.equal(say('{$noun :kit:noun count=$count case=dative}', 5), 'przepływów')
  assert.equal(say('{$noun :kit:noun count=$count variant=short}', 5), 'pp.')
  assert.equal(say('{$noun :kit:noun count=$count variant=long}', 2), 'przepływy')
  // A name an object inherits is no case or variant the noun lists.
  assert.equal(say('{$noun :kit:noun count=$count case=constructor}', 5), 'przepływów')
  assert.equal(say('{$noun :kit:noun count=$count variant=constructor}', 2), 'przepływy')
  // Without forms, a noun says its singular and plural, as before.
  const english = {singular: 'workflow', plural: 'workflows'}
  assert.equal(formatMessage('{$noun :kit:noun count=$count}', 'en', {count: 2, noun: english}), 'workflows')
})

test("a frame's words from catalogs keep their well-formed entries, and drop the rest without the environment", () => {
  const parsed = parseFrameMessages({
    definition: {
      pl: {'/title': 'Przepływy CI', '/presentation/noun': {...workflow, traits: {animacy: 'inanimate', '': 'x'}}, '/blank': ' '},
      'not a tag!': {'/title': 'x'},
      fr: {'/presentation/noun': {forms: {one: 'flux'}}},
    },
    repository: {pl: {'/title': 'x'}},
  })
  assert.deepEqual(parsed, {
    definition: {pl: {'/title': 'Przepływy CI', '/presentation/noun': {...workflow, traits: {animacy: 'inanimate'}}}},
  })
  assert.equal(parseFrameMessages({definition: {fr: {}}}), undefined)
  // A long tag's whole chain, English included, fits.
  const chain = ['de-Latn-DE-1996', 'de-Latn-DE', 'de-Latn', 'de', 'en']
  const long = parseFrameMessages({definition: Object.fromEntries(chain.map(tag => [tag, {'/title': tag}]))})
  assert.deepEqual(Object.keys(long.definition), chain)
  // A message ID's blank wording is its owner's to judge (a blank legend heading); a definition's text is never blank.
  assert.deepEqual(parseFrameMessages({definition: {fr: {'legend.entity-kinds': '', '/title': ''}}}), {
    definition: {fr: {'legend.entity-kinds': ''}},
  })
  const messages = {definition: {pl: {'/title': 'Przepływy CI'}}}
  const init = parseHostMessage(
    envelope({
      type: 'init',
      mode: 'extraction',
      extraction,
      projection: {id: 'p', title: 'P', renderer: 'graph'},
      ...environment,
      messages,
    }),
    channel,
  )
  assert.deepEqual(init.messages, messages)
  assert.deepEqual(parseHostMessage(envelope({type: 'environment', ...environment, messages}), channel).messages, messages)
  // A renderer's handlers receive them: an environment's, and the one an init starts the frame with.
  const received = []
  dispatch(
    {environment: given => received.push(given)},
    parseHostMessage(envelope({type: 'environment', ...environment, messages}), channel),
  )
  assert.deepEqual(received[0].messages, messages)
  assert.deepEqual(environmentOf(init).messages, messages)
  const malformed = parseHostMessage(envelope({type: 'environment', ...environment, messages: {definition: 'pl'}}), channel)
  assert.ok(malformed)
  assert.equal('messages' in malformed, false)
})

test("a projection's own text says the first locale of the frame's chain that words it, else its English", () => {
  const projection = {
    id: 'ci',
    title: 'CI workflows',
    renderer: 'graph',
    noun: {singular: 'workflow', plural: 'workflows'},
    kinds: {
      'a/b': {noun: {singular: 'job', plural: 'jobs'}, color: 'blue'},
      dependency: {fields: {version: {phrase: 'requires'}, range: {phrase: 'allows'}}},
    },
  }
  const definition = {
    pl: {'/presentation/noun': workflow, '/presentation/kinds/a~1b/noun': {forms: {one: 'zadanie', other: 'zadania'}}},
    'pl-PL': {'/title': 'Przepływy CI'},
    en: {'/presentation/kinds/dependency/fields/version/phrase': 'needs'},
  }
  const localized = localizedProjection(projection, {locale: 'pl-PL', messages: {definition}})
  assert.equal(localized.title, 'Przepływy CI')
  assert.equal(localized.noun.locale, 'pl')
  assert.equal(formatMessage('{$noun :kit:noun count=$count}', 'pl', {count: 5, noun: localized.noun}), 'przepływów')
  assert.equal(localized.kinds['a/b'].noun.singular, 'zadanie')
  assert.equal(localized.kinds['a/b'].color, 'blue')
  // English is the chain's last locale: a definition's `en` catalog rewords its English too.
  assert.deepEqual(localized.kinds.dependency.fields, {version: {phrase: 'needs'}, range: {phrase: 'allows'}})
  assert.equal(localizedProjection(projection, {locale: 'pl'}), projection)
  assert.equal(localizedProjection(projection, {locale: 'de', messages: {definition}}).title, 'CI workflows')
})

test("a count's noun may name the definition's noun it is, and an init says whether its host reads that", () => {
  const summary = noun => parseRendererMessage(envelope({type: 'summary', items: [{kind: 'table', count: 2, noun}]}), channel)
  const noun = {singular: 'table', plural: 'tables', definition: '/presentation/kinds/table/noun'}
  assert.deepEqual(summary(noun).items[0].noun, noun)
  assert.equal(summary({...noun, definition: 'table'}), undefined)
  assert.equal(summary({...noun, definition: '/presentation/kinds/a~2b/noun'}), undefined)
  assert.ok(summary({...noun, definition: '/presentation/kinds/a~1b/noun'}))
  assert.equal(summary({...noun, extra: true}), undefined)
  const init = extendedNouns =>
    parseHostMessage(
      envelope({
        type: 'init',
        mode: 'extraction',
        extraction,
        projection: {id: 'p', title: 'P', renderer: 'graph'},
        ...environment,
        extendedNouns,
      }),
      channel,
    )
  assert.equal(init(true).extendedNouns, true)
  assert.equal(init('yes'), undefined)
})

test("a frame is sent the definition's catalogs of its chain, and a noun is found in the first that words it", () => {
  const catalogs = {'pl-PL': {'/title': 'x'}, pl: {'/presentation/noun': workflow}, de: {'/title': 'y'}, 'not a tag!': {}}
  assert.deepEqual(frameMessages(catalogs, 'pl-PL'), {definition: {'pl-PL': {'/title': 'x'}, pl: {'/presentation/noun': workflow}}})
  assert.equal(frameMessages(catalogs, 'ja'), undefined)
  // A tag's extensions stay, so the frame formats in them.
  assert.deepEqual(frameMessages({'en-u-nu-arab': {'/title': 'e'}}, 'en'), {definition: {'en-u-nu-arab': {'/title': 'e'}}})
  // Catalogs with nothing usable don't take a locale's place.
  const empty = {'de-Latn-DE-1901': {}, 'de-Latn-DE': {}, 'de-Latn': {}, de: {}, en: {'/title': 'e'}}
  assert.deepEqual(frameMessages(empty, 'de-Latn-DE-1901'), {definition: {en: {'/title': 'e'}}})
  // Tags that name one locale are one catalog, and the chain's order is the frame's.
  assert.deepEqual(frameMessages({en: {'/title': 'e'}, 'PL-pl': {'/title': 'a'}, 'pl-PL': {'/x': 'b'}}, 'pl-PL'), {
    definition: {'pl-PL': {'/title': 'a', '/x': 'b'}, en: {'/title': 'e'}},
  })
  const noun = definitionNoun({locale: 'pl-PL', messages: {definition: catalogs}}, '/presentation/noun')
  assert.equal(noun.locale, 'pl')
  assert.equal(noun.plural, 'przepływu')
  assert.equal(definitionNoun({locale: 'ja', messages: {definition: catalogs}}, '/presentation/noun'), undefined)
})
