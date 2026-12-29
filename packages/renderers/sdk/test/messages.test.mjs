import {test} from 'node:test'
import assert from 'node:assert/strict'
import {formatMessage, formatMessageParts, messageArguments, messageWord} from '../dist/presentation.js'

const unchanged = `.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
{{{$count} unchanged {$things}}}`
const workflow = {singular: 'workflow', plural: 'workflows'}

test("`:kit:noun` picks a noun's form for a count by English's plural rules, and its form for one without a count", () => {
  assert.equal(formatMessage(unchanged, 'en', {count: 1, noun: workflow}), '1 unchanged workflow')
  assert.equal(formatMessage(unchanged, 'en', {count: 0, noun: workflow}), '0 unchanged workflows')
  assert.equal(formatMessage(unchanged, 'en', {count: 1234, noun: workflow}), '1,234 unchanged workflows')
  assert.equal(formatMessage('No {$noun :kit:noun} changes', 'en', {noun: workflow}), 'No workflow changes')
  // A kind as written is a noun of one form.
  assert.equal(formatMessage('{$kind :kit:noun} ({$count :integer})', 'en', {kind: 'service', count: 3}), 'service (3)')
})

test("an English noun keeps English's plurals in another language's message: Japanese selects `other` for 1", () => {
  assert.equal(formatMessage('{$count :integer} {$noun :kit:noun count=$count}', 'ja', {count: 1, noun: workflow}), '1 workflow')
})

test("`:kit:gender` and `:kit:trait` select on a noun's grammar, and a noun without it takes the catch-all", () => {
  const french = `.input {$count :integer}
.local $things = {$noun :kit:noun count=$count}
.local $gender = {$noun :kit:gender}
.match $count $gender
one feminine {{{$count} {$things} inchangée}}
one *        {{{$count} {$things} inchangé}}
*   feminine {{{$count} {$things} inchangées}}
*   *        {{{$count} {$things} inchangés}}`
  const task = {singular: 'tâche', plural: 'tâches', gender: 'feminine'}
  assert.equal(formatMessage(french, 'fr', {count: 1, noun: task}), '1 tâche inchangée')
  assert.equal(formatMessage(french, 'fr', {count: 3, noun: task}), '3 tâches inchangées')
  assert.equal(formatMessage(french, 'fr', {count: 3, noun: {singular: 'flux', plural: 'flux'}}), '3 flux inchangés')
  const animate = `.local $animacy = {$noun :kit:trait name=animacy}
.match $animacy
animate {{living}}
* {{thing}}`
  assert.equal(formatMessage(animate, 'en', {noun: {singular: 'client', plural: 'clients', traits: {animacy: 'animate'}}}), 'living')
  assert.equal(formatMessage(animate, 'en', {noun: workflow}), 'thing')
})

/** Words of `locale` (`messageWord`), which a list says as words rather than isolating them as data. */
const words = (locale, ...items) => items.map(item => messageWord(item, locale))

test('`:kit:list` joins as the locale does, and `serial=false` keeps English without the serial comma', () => {
  const joined = '{$parts :kit:list serial=false}'
  assert.equal(formatMessage(joined, 'en', {parts: words('en', 'a')}), 'a')
  assert.equal(formatMessage(joined, 'en', {parts: words('en', 'a', 'b')}), 'a and b')
  assert.equal(formatMessage(joined, 'en', {parts: words('en', 'a', 'b', 'c')}), 'a, b and c')
  assert.equal(formatMessage('{$parts :kit:list}', 'en', {parts: words('en', 'a', 'b', 'c')}), 'a, b, and c')
  assert.equal(formatMessage('{$parts :kit:list type=unit}', 'en', {parts: words('en', 'a', 'b', 'c')}), 'a, b, c')
  assert.equal(formatMessage('{$parts :kit:list type=disjunction}', 'en', {parts: words('en', 'a', 'b')}), 'a or b')
  assert.equal(formatMessage(joined, 'de', {parts: words('de', 'a', 'b', 'c')}), 'a, b und c')
  // The joining word may depend on the items: Spanish says `e` before an `i` sound.
  assert.equal(formatMessage(joined, 'es', {parts: words('es', 'Francia', 'España', 'Italia')}), 'Francia, España e Italia')
  assert.equal(formatMessage(joined, 'en', {parts: words('en', '', 'b', 'c')}), ', b and c')
})

test('`:kit:case` starts words lower or upper, and a sentence lower-cases only the words after its first, keeping acronyms', () => {
  const sentence = `.local $worded = {$parts :kit:case style=sentence}
{{{$worded :kit:list serial=false}}}`
  assert.equal(formatMessage(sentence, 'en', {parts: words('en', 'Moved', 'Replace', 'Import')}), 'Moved, replace and import')
  assert.equal(formatMessage(sentence, 'en', {parts: words('en', 'Added', 'MCP tool')}), 'Added and MCP tool')
  assert.equal(formatMessage('{$noun :kit:case style=upper} first', 'en', {noun: 'workflow'}), 'Workflow first')
  assert.equal(formatMessage('{$noun :kit:case style=lower}', 'tr', {noun: 'İstanbul'}), 'istanbul')
  // A language that keeps each word's case leaves it out.
  assert.equal(
    formatMessage('{$parts :kit:list serial=false}', 'de', {parts: words('de', 'Verschoben', 'Ersetzt')}),
    'Verschoben und Ersetzt',
  )
})

test('an argument that is data is isolated, and words of the message, numbers and nouns are not', () => {
  assert.equal(formatMessage('Show {$label}', 'en', {label: 'abc'}), 'Show \u2068abc\u2069')
  assert.equal(formatMessage('{$count :integer} {$noun :kit:noun count=$count}', 'en', {count: 2, noun: workflow}), '2 workflows')
  // Text in a known language takes that language's direction: isolated only where it differs.
  assert.equal(formatMessage('Show {$label}', 'en', {label: messageWord('3 things', 'en')}), 'Show 3 things')
  assert.equal(formatMessage('Show {$label}', 'en', {label: messageWord('شيء', 'ar')}), 'Show \u2067شيء\u2069')
  // In a right-to-left message even a number is isolated.
  assert.match(formatMessage('{$count :integer}', 'ar', {count: 2}), /[\u2066\u2067\u2068]/u)
})

test("a message's pieces keep its element arguments in their places, each isolated as any argument is", () => {
  const code = {element: 'code'}
  assert.deepEqual(formatMessageParts('{$names :kit:list serial=false} exist', 'en', {names: [code, code, messageWord('3 more', 'en')]}), [
    {type: 'text', value: '\u2068'},
    {type: 'value', value: code},
    {type: 'text', value: '\u2069, \u2068'},
    {type: 'value', value: code},
    {type: 'text', value: '\u2069 and 3 more exist'},
  ])
  assert.deepEqual(formatMessageParts('was {$before}, now {$after}', 'en', {before: code, after: code}), [
    {type: 'text', value: 'was \u2068'},
    {type: 'value', value: code},
    {type: 'text', value: '\u2069, now \u2068'},
    {type: 'value', value: code},
    {type: 'text', value: '\u2069'},
  ])
  // A word in a list is its text.
  assert.equal(
    formatMessage('{$names :kit:list}', 'en', {names: [messageWord('Alpha', 'en'), messageWord('Beta', 'en')]}),
    'Alpha and Beta',
  )
  // A word of the other direction is isolated in the list, in its text and its pieces.
  const arabic = messageWord('\u0623\u0644\u0641\u0627', 'ar')
  assert.equal(
    formatMessage('{$names :kit:list}', 'en', {names: [arabic, messageWord('Beta', 'en')]}),
    '\u2068\u0623\u0644\u0641\u0627\u2069 and Beta',
  )
  assert.deepEqual(formatMessageParts('{$names :kit:list}', 'en', {names: [arabic, messageWord('Beta', 'en')]}), [
    {type: 'text', value: '\u2068\u0623\u0644\u0641\u0627\u2069 and Beta'},
  ])
  // A boolean argument drops the serial comma as the literal does.
  assert.equal(formatMessage('{$names :kit:list serial=$serial}', 'en', {names: words('en', 'a', 'b', 'c'), serial: false}), 'a, b and c')
})

test("a message's pieces say what its text says: a cased word, and an argument it lacks as its placeholder", t => {
  t.mock.method(console, 'warn', () => undefined)
  assert.deepEqual(formatMessageParts('{$noun :kit:case style=upper} first', 'en', {noun: 'workflow'}), [
    {type: 'text', value: 'Workflow first'},
  ])
  assert.deepEqual(formatMessageParts('Hello {$name}', 'en', {}), [{type: 'text', value: 'Hello \u2068{$name}\u2069'}])
})

test("a message's arguments are what it takes, not what it declares, and a malformed one throws", () => {
  assert.deepEqual([...messageArguments(unchanged)].toSorted(), ['count', 'noun'])
  assert.deepEqual([...messageArguments('Removed')], [])
  assert.throws(() => messageArguments('{oops'), /Missing/u)
})

test("a list's element items take no isolates in words that are spoken", () => {
  const code = {element: 'code'}
  assert.deepEqual(formatMessageParts('{$items :kit:list}', 'en', {items: [code]}, {isolate: false}), [{type: 'value', value: code}])
})

test("a list isolates its data, says its words as words, and keeps another language's own last separator", () => {
  // A string is data: a right-to-left name can't reorder the list's punctuation.
  assert.equal(formatMessage('{$names :kit:list}', 'en', {names: ['\u05d0', 'b']}), '\u2068\u05d0\u2069 and \u2068b\u2069')
  // Data is isolated after the list chose its words from the data's own text.
  assert.equal(
    formatMessage('{$names :kit:list serial=false}', 'es', {names: ['Francia', 'España', 'Italia']}),
    '\u2068Francia\u2069, \u2068España\u2069 e \u2068Italia\u2069',
  )
  // Words keep their text through :kit:case into :kit:list.
  const parts = [messageWord('Moved', 'en'), messageWord('Replace', 'en'), messageWord('Import', 'en')]
  assert.equal(
    formatMessage('.local $w = {$parts :kit:case style=sentence}\n{{{$w :kit:list serial=false}}}', 'en', {parts}),
    'Moved, replace and import',
  )
  // serial=false drops only English's serial comma.
  const thai = new Intl.ListFormat('th').format(['a', 'b', 'c'])
  assert.equal(
    formatMessage('{$names :kit:list serial=false}', 'th', {
      names: [messageWord('a', 'th'), messageWord('b', 'th'), messageWord('c', 'th')],
    }),
    thai,
  )
})
