// Generates what every extractor SDK shares from one source (docs/design/proposals/extractor-sdks.md): the SDK
// contract's constants and shared messages, and the token estimator's weight tables, as modules of the TypeScript, Go,
// Python, Rust, .NET, Java, Swift, Elixir, PHP and Ruby SDKs, and the concept table in the extractor contract. Offline and deterministic,
// with no toolchain: each emitter writes its language formatted. `--check` fails instead when a file differs.
import {mkdirSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readContract, readWeights} from './contract.mjs'
import {domainKinds} from './domains.mjs'
import {loadSchemas, Model} from './model.mjs'
import {
  domainSchemas,
  dotnetFactsId,
  factKinds,
  factsKindsOpaque,
  factsOpaque,
  factsTypes,
  opaqueTypes,
  protocolTypes,
} from './selection.mjs'
import {pythonTypes} from './emit/python-types.mjs'
import {rustTypes} from './emit/rust-types.mjs'
import {conceptsPath, withConceptTable} from './concepts.mjs'
import {csharp} from './emit/csharp.mjs'
import {csharpTypes} from './emit/csharp-types.mjs'
import {csharpFacts, kindClass} from './emit/csharp-facts.mjs'
import {helperFacts} from './emit/csharp-helper.mjs'
import {go} from './emit/go.mjs'
import {elixir} from './emit/elixir.mjs'
import {elixirTypes} from './emit/elixir-types.mjs'
import {java} from './emit/java.mjs'
import {javaTypes} from './emit/java-types.mjs'
import {swift} from './emit/swift.mjs'
import {swiftTypes} from './emit/swift-types.mjs'
import {php} from './emit/php.mjs'
import {phpTypes} from './emit/php-types.mjs'
import {ruby} from './emit/ruby.mjs'
import {rubyTypes} from './emit/ruby-types.mjs'
import {goTypes} from './emit/go-types.mjs'
import {python} from './emit/python.mjs'
import {rust} from './emit/rust.mjs'
import {typescript} from './emit/typescript.mjs'

const repository = join(dirname(fileURLToPath(import.meta.url)), '../..')
const contract = readContract(repository)
const weights = readWeights(repository)

checkTemplates(contract)
const schemas = loadSchemas(repository)
const protocol = new Model(schemas, {named: protocolTypes, opaque: opaqueTypes})
/** Each domain schema that refines kinds, with the model of its kinds' data. */
const domains = domainSchemas
  .map(document => ({document, ...domainKinds(schemas, document)}))
  .filter(({kinds}) => kinds.length)
  .map(domain => ({...domain, model: new Model(schemas, {named: domain.named})}))

/** The .NET extractors' facts envelope, whose facts stay JSON, and the model of every kind one reads. */
const facts = new Model(schemas, {named: factsTypes, opaque: factsOpaque})
const factModels = Object.fromEntries(
  Object.entries(factKinds).map(([library, kinds]) => [
    library,
    new Model(schemas, {named: kinds.map(kind => ({name: kindClass(kind), at: `${dotnetFactsId(kind)}#`})), opaque: factsKindsOpaque}),
  ]),
)
const kindSchema = kind => schemas.get(dotnetFactsId(kind))

/** Every file sdkgen writes, and its text. */
const outputs = Object.entries({
  ...typescript(contract, weights),
  ...python(contract, weights),
  ...go(contract, weights),
  ...goTypes(protocol),
  ...rust(contract),
  ...rustTypes(protocol, domains),
  ...pythonTypes(protocol, domains),
  ...csharp(contract, weights),
  ...csharpTypes(protocol, domains),
  ...csharpFacts(facts, factModels, factKinds, kindSchema, id => schemas.get(id)),
  ...helperFacts(factModels, factKinds),
  ...java(contract, weights),
  ...javaTypes(protocol, domains),
  ...swift(contract, weights),
  ...swiftTypes(protocol, domains),
  ...elixir(contract, weights),
  ...elixirTypes(protocol, domains),
  ...php(contract, weights),
  ...phpTypes(protocol, domains),
  ...ruby(contract, weights),
  ...rubyTypes(protocol, domains),
}).map(([path, lines]) => [path, lines.join('\n')])
outputs.push([conceptsPath, withConceptTable(readFileSync(join(repository, conceptsPath), 'utf8'), contract)])

const check = process.argv.includes('--check')
const stale = []
for (const [path, text] of outputs) {
  const target = join(repository, path)
  let current
  try {
    current = readFileSync(target, 'utf8')
  } catch {
    current = undefined
  }
  if (current === text) continue
  if (check) stale.push(path)
  else {
    mkdirSync(dirname(target), {recursive: true})
    writeFileSync(target, text)
  }
}
if (stale.length) {
  console.error(`Out of date: ${stale.join(', ')}. Run node tools/sdkgen/sdkgen.mjs`)
  process.exitCode = 1
}

/** Each message's `{placeholder}`s are exactly the ones it describes, so every SDK fills each one. */
function checkTemplates({messages}) {
  for (const {name, template, placeholders} of messages) {
    const used = new Set([...template.matchAll(/\{([a-zA-Z]+)\}/gu)].map(match => match[1]))
    const described = new Set(Object.keys(placeholders))
    const differ = [...used].filter(placeholder => !described.has(placeholder))
    const unused = [...described].filter(placeholder => !used.has(placeholder))
    if (differ.length || unused.length) {
      throw new Error(`The message ${name} uses {${differ.join('}, {')}} and describes {${unused.join('}, {')}}: they must be the same`)
    }
  }
}
