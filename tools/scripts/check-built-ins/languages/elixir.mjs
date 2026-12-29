// The built-ins check's Elixir adapter: a library is a Mix project beside the Elixir SDK (`packages/extractors/sdk-elixir/
// <library>`, its `mix.exs` and `lib`), read from source without Elixir. An entry is a built-in's program
// (`sdk-elixir/cmd/<id>/main.exs`), composing its library, or its Rust crate. Interim, as the bridge that runs an Elixir
// built-in is (.decisions/0102-built-ins-bundled-until-their-package-publishes.md), but for where its libraries live.
import {escape, reachable} from '../bodies.mjs'
import {elixirAliases, elixirCode, elixirFunctions, elixirModules, elixirReferences, elixirResolve, elixirSources} from '../elixir-code.mjs'
import {elixirSdk} from '../names.mjs'
import {parent} from '../paths.mjs'
import {lineAt, optionsModule} from '../stages-text.mjs'

/** The first-party namespace every module of the SDK and its libraries is in. */
const firstParty = 'Projections'

/** The modules `directory`'s sources define, each `{name, public}`. */
const modulesIn = (repo, directory) => elixirSources(repo, directory).flatMap(file => elixirModules(repo.read(file) ?? ''))

/** The public modules of the SDK and of `libraries`: what code outside them may name. */
const publicModules = (repo, libraries) =>
  new Set(
    [`${elixirSdk}/lib`, ...libraries.map(library => `${library}/lib`)].flatMap(directory =>
      modulesIn(repo, directory)
        .filter(module => module.public)
        .map(module => module.name),
    ),
  )

/** Whether `name` is a first-party module, which code outside the SDK and its libraries may only name when public. */
const firstPartyName = name => name === firstParty || name.startsWith(`${firstParty}.`)

/** The module of `libraries` that defines `member` (`defaults`), and the member. */
function compositionModule(repo, libraries, composition) {
  const member = composition.replace(/\(\)$/u, '').split('.').at(-1)
  for (const library of libraries) {
    for (const file of elixirSources(repo, `${library}/lib`)) {
      const source = repo.read(file) ?? ''
      const code = elixirCode(source)
      for (const module of elixirModules(source)) {
        if (module.public && new RegExp(`^[ \\t]*def[ \\t]+${escape(member)}\\b`, 'mu').test(code)) return {module: module.name, member}
      }
    }
  }
  return undefined
}

/** Whether `body` (blanked) names `module.member`, called or captured, by its full name or a short name `aliases` give it. */
function namesMember(body, aliases, module, member) {
  const shorts = [module, ...aliases.filter(alias => alias.module === module).map(alias => alias.short)]
  return shorts.some(name => new RegExp(`(?<![\\w.])${escape(name)}\\.${escape(member)}(?![\\w?!])`, 'u').test(body))
}

/** Whether a function declares `name` itself: a parameter or a match of it, so a reference is to that, not another function. */
const shadows = (text, name) => new RegExp(`(?:\\(|,)\\s*${escape(name)}\\s*(?:,|\\))|^\\s*${escape(name)}\\s*=[^=]`, 'mu').test(text)

export const elixir = {
  kind: 'elixir',

  /** A Mix project with sources in `lib`. */
  libraryKind: (repo, library) => repo.read(`${library}/mix.exs`) !== undefined && elixirSources(repo, `${library}/lib`).length > 0,

  /** (a): a Mix project beside the Elixir SDK, documented, defining a public module. */
  libraryProblems(repo, library) {
    const problems = []
    if (parent(library) !== elixirSdk) {
      problems.push(`${library} isn't a Mix project in ${elixirSdk}, whose projects publish the Elixir built-ins' libraries`)
    }
    if (repo.read(`${library}/README.md`) === undefined) problems.push(`${library} has no README.md: a public library says what it offers`)
    const modules = modulesIn(repo, `${library}/lib`)
    if (!modules.some(module => module.public && firstPartyName(module.name))) {
      problems.push(`${library} exports nothing: it defines no public module (one whose @moduledoc isn't false) in ${firstParty}`)
    }
    return problems
  },

  ownsFile: file => file.endsWith('.ex') || file.endsWith('.exs'),

  /**
   * (b) for one Elixir entry file: it defines no module of its own, names only public modules of the SDK and its
   * libraries among first-party ones, and nothing else in its directory is code of its.
   */
  entryProblems(repo, file, source, declaration, context, libraries) {
    const code = elixirCode(source)
    const problems = []
    for (const match of code.matchAll(/^[ \t]*defmodule[ \t]+([A-Z][\w.]*)/gmu)) {
      problems.push(`${file} defines module ${match[1]}: the built-in's own code stays a composition of its library`)
    }
    const visible = publicModules(repo, libraries)
    const aliases = elixirAliases(code)
    for (const name of elixirReferences(code)) {
      const module = elixirResolve(name, aliases)
      if (firstPartyName(module) && !visible.has(module)) {
        problems.push(`${file} names ${module}, which is neither its library's public modules nor the SDK's`)
      }
    }
    const directory = parent(file)
    for (const name of repo.list(directory) ?? []) {
      const sibling = `${directory}/${name}`
      if ((name.endsWith('.ex') || name.endsWith('.exs')) && !declaration.entry.includes(sibling)) {
        problems.push(`${sibling} is beside the entry ${file} but isn't its entry: private code of the entry`)
      }
    }
    return problems
  },

  /** (c): an ExUnit test block, or a function of the file one calls, uses the composition through the library. */
  conformanceEvidence(repo, file, source, libraries, composition) {
    const code = elixirCode(source)
    const functions = elixirFunctions(code)
    const tests = /(?:^|\/)test\/.*_test\.exs$/u.test(file) ? functions.filter(({kind}) => kind === 'test') : []
    const found = compositionModule(repo, libraries, composition)
    if (!found) return {test: tests.length > 0, uses: false}
    const aliases = elixirAliases(code)
    const callable = functions.filter(({kind}) => kind !== 'test')
    const live = reachable([...callable, ...tests], tests, shadows)
    return {test: tests.length > 0, uses: live.some(({body}) => namesMember(body, aliases, found.module, found.member))}
  },

  /** A test outside the library's sources that names one of its public modules, as an extension does. */
  testsThroughLibrary(repo, file, source, library) {
    if (file.startsWith(`${library}/lib/`)) return false
    const code = elixirCode(source)
    const aliases = elixirAliases(code)
    const modules = modulesIn(repo, `${library}/lib`).filter(module => module.public)
    return elixirReferences(code).some(name => {
      const module = elixirResolve(name, aliases)
      return modules.some(({name: own}) => module === own)
    })
  },

  /**
   * (e) and (f): the library's stage names (its public functions `stage_<name>`), the factories that build them (public
   * functions whose spec returns a `Stage.t` and whose body names one, by its attribute or its function), and its reads
   * of the inputs (`Request.inputs`, `["inputs"]`) outside its options module and its `run`.
   */
  stages(repo, library) {
    const names = []
    const built = new Set()
    const reads = []
    for (const file of elixirSources(repo, `${library}/lib`)) {
      const source = repo.read(file) ?? ''
      const code = elixirCode(source)
      const functions = elixirFunctions(code)
      for (const {name, kind} of functions) if (kind === 'def' && name.startsWith('stage_')) names.push(name)
      for (const match of code.matchAll(/^[ \t]*@spec[ \t]+([a-z_]\w*)\([^\n]*::[ \t]*(?:[\w.]*\.)?Stage\.t\b/gmu)) {
        const factory = functions.find(({name, kind}) => name === match[1] && kind === 'def')
        if (!factory) continue
        for (const [, stage] of factory.body.matchAll(/(?:@|\b)(stage_\w+)/gu)) built.add(stage)
      }
      if (optionsModule(file.slice(library.length + '/lib/'.length), 'ex')) continue
      const entries = functions.filter(({name, kind}) => name === 'run' && kind === 'def')
      // Read in the source, a string key included, but only where the match ends in code (the `]`, the `=>`), not in a
      // comment or a string: a key's quotes are blanked in `code` either way.
      for (const read of source.matchAll(/\bRequest\.inputs\b|\[\s*"inputs"\s*\]|"inputs"\s*=>/gu)) {
        const inEntry = entries.some(({index, text}) => read.index >= index && read.index < index + text.length)
        const last = read.index + read[0].length - 1
        if (code[last] !== source[last] || inEntry) continue
        reads.push({file, line: lineAt(source, read.index), text: read[0].trim()})
      }
    }
    return {names, built, reads}
  },
}
