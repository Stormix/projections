import assert from 'node:assert/strict'
import {test} from 'node:test'
import {codeIn, readsAsProse} from '../dist/src/measure/craft/code-text.js'

test('code in words is found by its shape', () => {
  const cases = [
    ['GET /api/embeds/{embed}/{options}', '/api/embeds/{embed}/{options}', 'path'],
    ['Reads ./src first', './src', 'path'],
    ['src/app/main.ts', 'src/app/main.ts', 'path'],
    ['packages/renderers/kit', 'packages/renderers/kit', 'path'],
    ['orders/{id}', 'orders/{id}', 'path'],
    ['Installs @scope/name.', '@scope/name', 'path'],
    ['Handled by EmbedController@getPayload', 'EmbedController@getPayload', 'handler'],
    ['Uses actions/checkout@v5', 'actions/checkout@v5', 'handler'],
    ['Pass --force to skip it', '--force', 'flag'],
    ['Column created_at', 'created_at', 'identifier'],
    ['MAX_RETRIES', 'MAX_RETRIES', 'identifier'],
    ['Reads user.currentLicenseId', 'user.currentLicenseId', 'identifier'],
    ['Calls getPayload()', 'getPayload()', 'identifier'],
    ['(see getPayload()).', 'getPayload()', 'identifier'],
    ['Foo::bar', 'Foo::bar', 'identifier'],
    ['App\\Http\\Kernel', 'App\\Http\\Kernel', 'identifier'],
    ['Order#total', 'Order#total', 'identifier'],
    ['Middleware throttle:60,1,embeds', 'throttle:60,1,embeds', 'expression'],
    ['Image node:22', 'node:22', 'expression'],
    ['1.2.3', '1.2.3', 'version'],
    ['Range ^18.2.0', '^18.2.0', 'version'],
    ['>=1.4.0-rc.1', '>=1.4.0-rc.1', 'version'],
    ['v4', 'v4', 'version'],
    ['v5.0', 'v5.0', 'version'],
    ['Adds user.id', 'user.id', 'identifier'],
    ['config.yaml', 'config.yaml', 'identifier'],
    ['process.env', 'process.env', 'identifier'],
    ['index.js', 'index.js', 'identifier'],
    ['parser.cc', 'parser.cc', 'identifier'],
    ['libssl.so', 'libssl.so', 'identifier'],
    ['self.display_attrs', 'self.display_attrs', 'identifier'],
    ['Reads ./src since v5.0', './src', 'path'],
    ['Set display_attrs since v5.0', 'display_attrs', 'identifier'],
  ]
  for (const [text, found, shape] of cases) assert.deepEqual(codeIn(text), {text: found, shape}, text)
})

test('words, counts and names that only look technical are not code', () => {
  for (const text of [
    'Runs on',
    'and 8 run steps',
    "each run's OS",
    'Read and/or write',
    'TCP/IP',
    '1/2 done',
    'fail-fast off',
    'Built with Node.js, e.g. for scripts.',
    'ASP.NET Core',
    'GitHub Actions',
    '40 min',
    '3.5 MB',
    'Note: it moved',
    'At 10:30',
    '+2 dependents',
    'TypeScript',
    'ubuntu-latest',
    // A name people say, even with a dot or a version in it: a product named for its domain, a version among words.
    'fonio.ai',
    'cal.com',
    'Built on docs.example.org',
    'Provides temporary backwards compatibility for projects unable to migrate to the Content Layer API introduced in v5.0.',
    'Version 1.2.3',
    'Pinned to v4',
  ]) {
    assert.equal(codeIn(text), undefined, text)
  }
})

test('prose is a sentence of plain words with a function word, or many plain words', () => {
  for (const text of [
    'Handles the payload for embeds',
    'Each run of the matrix',
    'customer for an order.',
    'retries failed jobs once a day later',
    // Commas between phrases are a sentence's, not a list's.
    'Reads the config, writes the lock file and exits.',
    'First, the extractor reads every file once',
  ]) {
    assert.equal(readsAsProse(text), true, text)
  }
  for (const text of [
    'bundle exec rails server',
    'timestamp with time zone',
    'name in (api, web)',
    'Sets the value = 3 here',
    'SELECT id FROM users WHERE',
    'npm run build --watch',
    'the payload',
    'getPayload for the embed',
    'Handles the payload for user.id',
    // A list of names (attribute names, parameters) or of names and their types is not a sentence.
    'region, group, status, tenant, facility, description',
    'Path, Query, Header, Cookie, Body, Form, File',
    'audience: String, email: String!, password: String!',
  ]) {
    assert.equal(readsAsProse(text), false, text)
  }
})
