import assert from 'node:assert/strict'
import test from 'node:test'
import {check} from './check-built-ins.mjs'
import {elixirCode, elixirModules} from './check-built-ins/elixir-code.mjs'
import {stageFindings} from './check-built-ins/stages.mjs'

/** An in-memory repository of `files` (path to text). */
function repository(files) {
  const present = Object.keys(files).filter(path => files[path] !== undefined)
  return {
    read: path => files[path],
    list: directory => {
      const names = present
        .filter(path => path.startsWith(`${directory}/`) && !path.slice(directory.length + 1).includes('/'))
        .map(path => path.slice(directory.length + 1))
      return names.length ? names : undefined
    },
    directories: directory => [
      ...new Set(
        present
          .filter(path => path.startsWith(`${directory}/`) && path.slice(directory.length + 1).includes('/'))
          .map(path => path.slice(directory.length + 1).split('/')[0]),
      ),
    ],
  }
}

const sdk = 'packages/extractors/sdk-elixir'
const library = `${sdk}/shop`
const conformance = `${library}/test/extend_test.exs`
const program = `${sdk}/cmd/shop/main.exs`

/** An Elixir built-in with public parts: a Rust runner, a Mix project beside the SDK, a one-line program and an extension test. */
const files = {
  [`${sdk}/mix.exs`]: 'defmodule Projections.MixProject do\nend\n',
  [`${sdk}/lib/projections/pipeline.ex`]: 'defmodule Projections.Pipeline do\n  @moduledoc "Stages."\n  def new(stages), do: stages\nend\n',
  [`${sdk}/lib/projections/words.ex`]: 'defmodule Projections.Words do\n  @moduledoc false\n  def say(x), do: x\nend\n',
  [`${library}/mix.exs`]: 'defmodule Projections.Shop.MixProject do\n  @version "0.13.0"\nend\n',
  [`${library}/README.md`]: '# Shop\n',
  [`${library}/lib/projections/shop.ex`]: [
    'defmodule Projections.Shop do',
    '  @moduledoc "The shop."',
    '',
    '  @stage_tables "shop/tables"',
    '',
    '  def stage_tables, do: @stage_tables',
    '',
    '  @spec tables() :: Projections.Stage.t(map())',
    '  def tables, do: Projections.Stage.new(@stage_tables, & &1)',
    '',
    '  def defaults(_options), do: Projections.Pipeline.new([tables()])',
    '',
    '  def run(compose), do: Projections.Request.inputs(compose)',
    'end',
    '',
  ].join('\n'),
  [`${library}/lib/projections/shop/options.ex`]:
    'defmodule Projections.Shop.Options do\n  @moduledoc "Options."\n  def read(request), do: Projections.Request.inputs(request)\nend\n',
  [`${library}/lib/projections/shop/hidden.ex`]: 'defmodule Projections.Shop.Hidden do\n  @moduledoc false\n  def x, do: 1\nend\n',
  [program]: '# The shop built-in.\nProjections.Shop.run(&Projections.Shop.defaults/1)\n',
  [conformance]: [
    'defmodule Projections.Shop.ExtendTest do',
    '  use ExUnit.Case',
    '',
    '  alias Projections.Shop',
    '',
    '  defp compose(options), do: Shop.defaults(options)',
    '',
    '  test "extends" do',
    '    assert compose(%{})',
    '  end',
    'end',
    '',
  ].join('\n'),
  'packages/extractors/shop/Cargo.toml':
    '[package]\nname = "projections-extractor-shop"\n\n[dependencies]\nprojections-extractor-elixir-support = { path = "../elixir-support" }\nprojections-extractor-sdk = { path = "../sdk" }\n',
  'packages/extractors/shop/src/lib.rs': '//! Shop.\npub fn collect() {}\n',
  'packages/extractors/shop/README.md': '# Shop\n\n## Extending\n\nCompose defaults.\n',
}

const declaration = {
  library,
  entry: ['packages/extractors/shop/src/lib.rs', program],
  runtime: 'packages/extractors/elixir-support',
  composition: 'defaults',
  conformance,
}

const run = (changed, declared = declaration) =>
  check({
    builtIns: ['extractors/shop'],
    registry: {parts: {'extractors/shop': declared}, pending: []},
    repo: repository({...files, ...changed}),
    context: {sdkExports: {}},
  })

const includes = (problems, expected) =>
  assert.ok(
    problems.some(problem => problem.includes(expected)),
    `${expected} in ${JSON.stringify(problems)}`,
  )

test('an Elixir built-in with public parts passes every check', () => {
  assert.deepEqual(run({}), [])
})

test('an Elixir library is a documented Mix project beside the SDK, defining a public module', () => {
  const problems = run({
    [`${library}/README.md`]: undefined,
    [`${library}/lib/projections/shop.ex`]: 'defmodule Projections.Shop do\n  @moduledoc false\nend\n',
    [`${library}/lib/projections/shop/options.ex`]: undefined,
  })
  includes(problems, 'has no README.md')
  includes(problems, 'exports nothing')
  const outside = 'packages/extractors/shop-elixir'
  const moved = Object.fromEntries(Object.entries(files).map(([path, text]) => [path.replace(library, outside), text]))
  includes(run(moved, {...declaration, library: outside}), `isn't a Mix project in ${sdk}`)
})

test('an Elixir entry names only public modules of the SDK and its library, defines none, and has no code beside it', () => {
  const problems = run({
    [program]:
      'defmodule Helper do\nend\nalias Projections.Shop.Hidden\nHidden.x()\nProjections.Words.say(1)\nProjections.Shop.run(&Projections.Shop.defaults/1)\n',
    [`${sdk}/cmd/shop/helper.exs`]: 'IO.puts(1)\n',
  })
  includes(problems, 'defines module Helper')
  includes(problems, 'names Projections.Shop.Hidden, which is neither')
  includes(problems, 'names Projections.Words, which is neither')
  includes(problems, 'cmd/shop/helper.exs is beside the entry')
  // A grouped alias resolves each name in its braces, so a private module named by its short name is found.
  includes(
    run({[program]: 'alias Projections.Shop.{Hidden, Public}\nHidden.x()\nProjections.Shop.run(&Projections.Shop.defaults/1)\n'}),
    'names Projections.Shop.Hidden, which is neither',
  )
  // An interpolation's code runs, so a module it names is named, though a string holds it.
  includes(
    run({[program]: 'IO.puts("#{Projections.Shop.Hidden.x()}")\nProjections.Shop.run(&Projections.Shop.defaults/1)\n'}),
    'names Projections.Shop.Hidden, which is neither',
  )
  // A module named in a comment or a string isn't named, and the standard library's are the entry's to use.
  assert.deepEqual(
    run({[program]: '# Projections.Words\nIO.puts("Projections.Shop.Hidden")\nProjections.Shop.run(&Projections.Shop.defaults/1)\n'}),
    [],
  )
})

test('the Elixir conformance test uses the composition in code a test case runs, through the library', () => {
  const uses = 'has no test case that uses'
  const extend = body => `defmodule Projections.Shop.ExtendTest do\n  use ExUnit.Case\n\n  alias Projections.Shop\n\n${body}end\n`
  // In a comment, a string, or a function no test case calls: not used.
  for (const body of [
    '  test "a" do\n    # Shop.defaults(%{})\n    assert true\n  end\n',
    '  test "a" do\n    assert "Shop.defaults(%{})"\n  end\n',
    '  defp unused, do: Shop.defaults(%{})\n\n  test "a" do\n    assert true\n  end\n',
  ]) {
    includes(run({[conformance]: extend(body)}), uses)
  }
  // Called, captured or fully qualified, in a test or a function it calls: used.
  for (const body of [
    '  test "a" do\n    assert Shop.defaults(%{})\n  end\n',
    '  test "a" do\n    assert Enum.map([%{}], &Shop.defaults/1)\n  end\n',
    '  defp helper, do: Projections.Shop.defaults(%{})\n\n  test "a" do\n    assert helper()\n  end\n',
  ]) {
    assert.deepEqual(run({[conformance]: extend(body)}), [], body)
  }
  includes(
    run(
      {[`${library}/test/extend.exs`]: files[conformance], [conformance]: undefined},
      {...declaration, conformance: `${library}/test/extend.exs`},
    ),
    'is not a test',
  )
})

test("an Elixir library's stages each have a factory, and only its options module and run read the inputs", () => {
  const repo = repository(files)
  assert.deepEqual(stageFindings(repo, library), {factories: [], options: []})
  const unbuilt = repository({
    ...files,
    [`${library}/lib/projections/shop/more.ex`]:
      'defmodule Projections.Shop.More do\n  @moduledoc "More."\n  def stage_more, do: "shop/more"\n\n  def tables(request), do: request.json["projection"]["definition"]["inputs"]\nend\n',
  })
  const findings = stageFindings(unbuilt, library)
  assert.deepEqual(findings.factories.length, 1)
  assert.match(findings.factories[0], /stage_more has no exported factory/u)
  assert.deepEqual(findings.options.length, 1)
  assert.match(findings.options[0], /more\.ex:5 reads the definition's inputs/u)
  // A literal with a character outside the Basic Multilingual Plane keeps every later offset, so a read after it is found.
  const astral = repository({
    ...files,
    [`${library}/lib/projections/shop/more.ex`]:
      'defmodule Projections.Shop.More do\n  @moduledoc "More 🙂"\n\n  def tables(request), do: Projections.Request.inputs(request)\nend\n',
  })
  assert.match(stageFindings(astral, library).options[0] ?? '', /more\.ex:4 reads the definition's inputs/u)
  // A map pattern on the request's string keys reads them too; the same text in a string doesn't.
  const pattern = repository({
    ...files,
    [`${library}/lib/projections/shop/more.ex`]:
      'defmodule Projections.Shop.More do\n  @moduledoc "More."\n\n  def read(%{"inputs" => inputs}), do: inputs\n  def say, do: "\\"inputs\\" => x"\nend\n',
  })
  const found = stageFindings(pattern, library).options
  assert.deepEqual(found.length, 1, found.join('\n'))
  assert.match(found[0], /more\.ex:4 reads the definition's inputs/u)
})

test('Elixir code is read without its comments and literals, and a module is public unless its @moduledoc is false', () => {
  const code = elixirCode('x = "a # b" # c\ny = ~s(Projections.X) <> ?#\nz = """\nProjections.Y\n"""\n')
  assert.doesNotMatch(code, /Projections|# |"/u)
  assert.match(code, /\?#/u)
  assert.equal(code.split('\n').length, 6)
  assert.equal(elixirCode('x = "🙂"\ny').length, 'x = "🙂"\ny'.length)
  // An interpolation's code is kept, its literal text and delimiters blanked, every offset kept; a nested string's too.
  const interpolated = 'x = "a #{Projections.X.y("b #{Projections.Z}")} c" <> ~s(#{Projections.W}) <> ~S(#{Projections.V})'
  const kept = elixirCode(interpolated)
  assert.equal(kept.length, interpolated.length)
  assert.match(kept, /Projections\.X\.y\(/u)
  assert.match(kept, /Projections\.Z/u)
  assert.match(kept, /Projections\.W/u)
  assert.doesNotMatch(kept, /Projections\.V|"| a | c /u)
  assert.deepEqual(elixirModules('defmodule A do\n  @moduledoc false\n  defmodule B do\n    @moduledoc "B."\n  end\nend\n'), [
    {name: 'A', public: false},
    {name: 'A.B', public: true},
  ])
})
