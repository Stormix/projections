import assert from 'node:assert/strict'
import test from 'node:test'
import {check} from './check-built-ins.mjs'
import {pythonCode, pythonFunctions, pythonImports} from './check-built-ins/python.mjs'
import {stageFindings} from './check-built-ins/stages.mjs'

/** An in-memory repository of `files` (path to text). */
function repository(files) {
  return {
    read: path => files[path],
    list: directory => {
      const names = Object.keys(files)
        .filter(path => files[path] !== undefined && path.startsWith(`${directory}/`) && !path.slice(directory.length + 1).includes('/'))
        .map(path => path.slice(directory.length + 1))
      return names.length ? names : undefined
    },
    directories: directory => [
      ...new Set(
        Object.keys(files)
          .filter(path => files[path] !== undefined && path.startsWith(`${directory}/`) && path.slice(directory.length + 1).includes('/'))
          .map(path => path.slice(directory.length + 1).split('/')[0]),
      ),
    ],
  }
}

const extractors = 'packages/extractors/sdk-python'
const distribution = `${extractors}/shop`
const library = `${distribution}/projections_shop/schema`
const conformance = `${distribution}/tests/test_extend.py`

/** A Python built-in with public parts: a Rust runner, a package of a distribution, a one-line program and an extension test. */
const files = {
  [`${distribution}/pyproject.toml`]:
    '[project]\nname = "githubnext-projections-shop"\nreadme = "README.md"\n\n[tool.setuptools]\npackages = ["projections_shop", "projections_shop.schema"]\n',
  [`${distribution}/README.md`]: '# Shop\n',
  [`${distribution}/projections_shop/__init__.py`]: '"""The shop."""\n',
  [`${library}/__init__.py`]:
    '"""The shop\'s schema."""\n\nfrom .constants import STAGE_TABLES\nfrom .options import Options, options\nfrom .pipeline import defaults, main, tables_stage\n\n__all__ = ["STAGE_TABLES", "Options", "defaults", "main", "options", "tables_stage"]\n',
  [`${library}/constants.py`]: 'STAGE_TABLES = "shop/tables"\n',
  [`${library}/options.py`]: 'def options(definition):\n    return definition.get("inputs") or {}\n',
  [`${library}/pipeline.py`]:
    'from projections import Pipeline, Stage\n\nfrom .constants import STAGE_TABLES\n\n\ndef tables_stage() -> Stage:\n    """The tables."""\n    return Stage(STAGE_TABLES, print)\n\n\ndef defaults(options=None) -> Pipeline:\n    return Pipeline([tables_stage()])\n\n\ndef main(compose=defaults):\n    import projections\n\n    compose(projections.request.inputs)\n',
  [`${library}/helper/run.py`]: 'inputs = request["projection"]["definition"]["inputs"]\n',
  [`${extractors}/cmd/shop/main.py`]: '"""The shop built-in."""\n\nfrom projections_shop.schema import defaults, main\n\nmain(defaults)\n',
  [conformance]:
    'import unittest\n\nfrom projections import Stage\nfrom projections_shop.schema import STAGE_TABLES, defaults\n\n\ndef extended():\n    return defaults().after(STAGE_TABLES, Stage("mine", print))\n\n\nclass ExtendTest(unittest.TestCase):\n    def test_extends(self):\n        self.assertTrue(extended())\n',
  'packages/extractors/shop/Cargo.toml':
    '[package]\nname = "projections-extractor-shop"\n\n[dependencies]\nprojections-extractor-python-support = { path = "../python-support" }\nprojections-extractor-sdk = { path = "../sdk" }\n',
  'packages/extractors/shop/src/lib.rs': '//! Shop.\npub fn collect() {}\n',
  'packages/extractors/shop/README.md': '# Shop\n\n## Extending\n\nCompose defaults.\n',
}

const declaration = {
  library,
  entry: ['packages/extractors/shop/src/lib.rs', `${extractors}/cmd/shop/main.py`],
  runtime: 'packages/extractors/python-support',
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

test('a Python built-in with public parts passes every check', () => {
  assert.deepEqual(run({}), [])
})

test('a Python library is a documented, shipped, public package of a distribution in the Python extractors, exporting something', () => {
  const problems = run({
    [`${distribution}/pyproject.toml`]: '[project]\nname = "githubnext-projections-shop"\n',
    [`${distribution}/README.md`]: undefined,
    [`${library}/__init__.py`]: '# The schema.\nfrom .pipeline import _hidden\n',
  })
  for (const expected of ["doesn't ship projections_shop.schema", 'has no README.md', 'has no module docstring', 'exports nothing']) {
    assert.ok(
      problems.some(problem => problem.includes(expected)),
      expected,
    )
  }
  const hidden = `${distribution}/projections_shop/_schema`
  const privateProblems = run({[`${hidden}/__init__.py`]: '"""Hidden."""\n__all__ = ["x"]\n'}, {...declaration, library: hidden})
  assert.ok(privateProblems.some(problem => problem.includes('is the private module projections_shop._schema')))
  const outside = 'packages/extractors/shop-python/projections_shop'
  const outsideProblems = run({[`${outside}/__init__.py`]: '"""Shop."""\n__all__ = ["x"]\n'}, {...declaration, library: outside})
  assert.ok(outsideProblems.some(problem => problem.includes(`isn't in ${extractors}`)))
  assert.ok(outsideProblems.some(problem => problem.includes('is in no Python distribution')))
})

test('a Python entry imports only its library and the SDK, nothing relative or private, and has no code beside it', () => {
  const problems = run({
    [`${extractors}/cmd/shop/main.py`]:
      'import os\nfrom projections._report import fail\nfrom projections_shop._values import given\nfrom . import helpers\nfrom projections import _report\nfrom projections_shop.schema import _hidden, defaults, main\n\nmain(defaults)\n',
    [`${extractors}/cmd/shop/helpers.py`]: 'def helper():\n    pass\n',
  })
  for (const expected of [
    'imports os, which is neither its library nor public API',
    'imports fail from projections._report, which is neither',
    'imports given from projections_shop._values, which is neither',
    'imports . relatively',
    'cmd/shop/helpers.py is beside the entry',
    'imports _report from projections, which is neither',
    'imports _hidden from projections_shop.schema, which is neither',
  ]) {
    assert.ok(
      problems.some(problem => problem.includes(expected)),
      expected,
    )
  }
  // A comment or a string isn't an import.
  assert.deepEqual(
    run({
      [`${extractors}/cmd/shop/main.py`]:
        '"""import os"""\n# import sys\nfrom projections_shop import schema\nfrom projections_shop.schema import defaults, main\n\nmain(defaults)  # from . import x\n',
    }),
    [],
  )
})

test('the Python conformance test uses the composition in code a test case runs, through the library, as an extension', () => {
  const uses = 'has no test case that uses'
  const extend = body => ({[conformance]: `import unittest\n\nfrom projections_shop.schema import defaults\n\n\n${body}`})
  // In a comment, a string, a function no test case calls, or shadowed by a local of the test's: not used.
  for (const body of [
    'class T(unittest.TestCase):\n    def test_a(self):\n        pass  # defaults()\n',
    'class T(unittest.TestCase):\n    def test_a(self):\n        self.assertTrue("defaults()")\n',
    'def unused():\n    return defaults()\n\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        pass\n',
    'class T(unittest.TestCase):\n    def test_a(self):\n        defaults = list\n        defaults()\n',
    'def defaults():\n    return 1\n\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        defaults()\n',
    'class T(unittest.TestCase):\n    def test_a(self):\n        from another import defaults\n        defaults()\n',
    'class T(unittest.TestCase):\n    def test_a(self):\n        import defaults\n        defaults()\n',
  ]) {
    assert.ok(
      run(extend(body)).some(problem => problem.includes(uses)),
      body,
    )
  }
  // Only a TestCase's test methods run: a module-level function, a plain class's method or a nested function don't.
  for (const body of [
    'def test_a():\n    defaults()\n',
    'class T:\n    def test_a(self):\n        defaults()\n',
    'class T(unittest.TestCase):\n    def helper(self):\n        def test_a():\n            defaults()\n',
    'class T(unittest.TestCase):\n    pass\n\n\ndef helper():\n    def test_a():\n        defaults()\n',
  ]) {
    assert.ok(
      run(extend(body)).some(problem => problem.includes('is not a test')),
      body,
    )
  }
  assert.ok(
    run({[`${distribution}/tests/extend.py`]: files[conformance]}, {...declaration, conformance: `${distribution}/tests/extend.py`}).some(
      problem => problem.includes('is not a test'),
    ),
  )
  // Through the module, by an alias or by its name, imported in the test itself, or in a method it calls through self, it counts.
  for (const source of [
    'import unittest\n\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        from projections_shop.schema import defaults\n        defaults()\n',
    'import unittest\nfrom projections_shop.schema import defaults\n\n\nclass T(unittest.TestCase):\n    def composed(self):\n        return defaults()\n\n    def test_a(self):\n        self.composed()\n',
    'import unittest\nimport projections_shop.schema as shop\n\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        shop.defaults()\n',
    'import unittest\nimport projections_shop.schema\n\n\nclass T(unittest.TestCase):\n    def test_a(self):\n        projections_shop.schema.defaults()\n',
    'import unittest\nfrom projections_shop import schema\n\n\nclass Base(unittest.TestCase):\n    pass\n\n\nclass T(Base):\n    def test_a(self):\n        self.assertTrue(f"{schema.defaults()}")\n',
  ]) {
    assert.deepEqual(
      run({[conformance]: source}).filter(problem => problem.includes(uses)),
      [],
      source,
    )
  }
  // Inside the library's package, or importing it relatively, it isn't an extension.
  const inside = `${library}/test_extend.py`
  assert.ok(
    run({[inside]: files[conformance]}, {...declaration, conformance: inside}).some(problem =>
      problem.includes("doesn't use the built-in's library as an extension would"),
    ),
  )
})

test("a Python library's stages have factories, and only its options module and main read the inputs", () => {
  const repo = changed => repository({...files, ...changed})
  assert.deepEqual(stageFindings(repo({}), library), {factories: [], options: []})
  const findings = stageFindings(
    repo({
      [`${library}/constants.py`]: 'STAGE_TABLES = "shop/tables"\nSTAGE_KEYS = "shop/keys"\n',
      [`${library}/pipeline.py`]:
        'from projections import Stage\n\n\ndef _keys() -> Stage:\n    return Stage(STAGE_KEYS, print)\n\n\ndef tables_stage() -> Stage:\n    return Stage(STAGE_TABLES, print)\n\n\ndef tables(schema, request):\n    """Reads request.inputs, in words."""\n    return request.definition["inputs"]\n',
    }),
    library,
  )
  assert.deepEqual(findings.factories.length, 1)
  assert.ok(findings.factories[0].startsWith('STAGE_KEYS has no exported factory'))
  assert.equal(findings.options.length, 1)
  assert.ok(findings.options[0].startsWith(`${library}/pipeline.py:14 reads the definition's inputs (\`["inputs"]\`)`))
  // An f-string's replacement field is code that runs, and reads them as well.
  const formatted = stageFindings(
    repo({[`${library}/pipeline.py`]: 'def tables(schema, request):\n    return f"{request.definition[\'inputs\']}"\n'}),
    library,
  )
  assert.equal(formatted.options.length, 1)
})

test('Python source readers find code, not comments or strings', () => {
  const source = [
    'import os, sys as system  # import hidden',
    'from a.b import (c,',
    '    d as e)',
    'x = """',
    'import quoted',
    '"""',
    'y = rb\'import raw\' + f"{import_f}"',
    'def f(a, b=")"):',
    '    return a',
    '',
    'class T:',
    '    def g(self): return 1',
  ].join('\n')
  const code = pythonCode(source)
  assert.equal(code.split('\n').length, source.split('\n').length)
  assert.deepEqual(
    pythonImports(source).map(({module, names}) => [module, names.map(({as}) => as)]),
    [
      ['a.b', ['c', 'e']],
      ['os', ['os']],
      ['sys', ['system']],
    ],
  )
  assert.ok(code.includes(' import_f '), "an f-string's replacement fields are code")
  assert.ok(!pythonCode('f"{{import_f}}"').includes('import_f'), 'doubled braces are literal text')
  assert.deepEqual(
    pythonImports('from a import b; import c\nx = 1; from .d import e\nif True: from f import g\nelse: import h').map(({module, level}) => [
      module,
      level,
    ]),
    [
      ['a', 0],
      ['d', 1],
      ['f', 0],
      ['c', 0],
      ['h', 0],
    ],
  )
  assert.deepEqual(
    pythonFunctions(code).map(({name, body, indent}) => [name, body.trim(), indent]),
    [
      ['f', 'return a', 0],
      ['g', 'return 1', 4],
    ],
  )
})
