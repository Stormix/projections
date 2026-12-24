import assert from 'node:assert/strict'
import test from 'node:test'
import {check} from './check-built-ins.mjs'
import {javaCode, javaImports, javaMethods} from './check-built-ins/java-code.mjs'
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

const sdk = 'packages/extractors/sdk-java'
const library = `${sdk}/shop`
const sources = `${library}/src/main/java/com/githubnext/projections/extractors/shop`
const tests = `${library}/src/test/java/com/githubnext/projections/extractors/shop/tests`
const program = `${sdk}/cmd/shop/src/main/java/com/githubnext/projections/extractors/shop/cmd/Main.java`

/** A Java built-in with public parts: a Rust runner, a library project in the Java SDK, a one-line program and an extension test. */
const files = {
  [`${sources}/Shop.java`]:
    'package com.githubnext.projections.extractors.shop;\n\nimport com.githubnext.projections.extractor.Pipeline;\n\n/** The shop. */\npublic final class Shop {\n    public static final String STAGE_ITEMS = "shop/items";\n\n    public static Pipeline<Object> defaults() {\n        return new Pipeline<>(items());\n    }\n\n    public static com.githubnext.projections.extractor.Stage<Object> items() {\n        return new com.githubnext.projections.extractor.Stage<>(STAGE_ITEMS, context -> {});\n    }\n}\n',
  [`${library}/README.md`]: '# Shop\n',
  [program]:
    'package com.githubnext.projections.extractors.shop.cmd;\n\nimport com.githubnext.projections.extractor.Extractor;\nimport com.githubnext.projections.extractors.shop.Shop;\n\npublic final class Main {\n    public static void main(String[] args) {\n        Extractor.main(request -> Shop.extract(request, Shop.defaults()));\n    }\n}\n',
  [`${tests}/ExtendTest.java`]:
    'package com.githubnext.projections.extractors.shop.tests;\n\nimport com.githubnext.projections.extractors.shop.Shop;\nimport org.junit.jupiter.api.Test;\n\nfinal class ExtendTest {\n    @Test\n    void extends() {\n        compose();\n    }\n\n    private static Object compose() {\n        return Shop.defaults();\n    }\n}\n',
  'packages/extractors/shop/Cargo.toml':
    '[package]\nname = "projections-extractor-shop"\n\n[dependencies]\nprojections-extractor-sdk = { path = "../sdk" }\n',
  'packages/extractors/shop/src/lib.rs': '//! Shop.\npub fn collect() {}\n',
  'packages/extractors/shop/README.md': '# Shop\n\n## Extending\n\nCompose Shop.defaults().\n',
}

const declaration = {
  library,
  entry: ['packages/extractors/shop/src/lib.rs', program],
  composition: 'Shop.defaults()',
  conformance: `${tests}/ExtendTest.java`,
}

const run = (changed, declared = declaration) =>
  check({
    builtIns: ['extractors/shop'],
    registry: {parts: {'extractors/shop': declared}, pending: []},
    repo: repository({...files, ...changed}),
    context: {sdkExports: {}},
  })

test('a Java built-in with public parts passes every check', () => {
  assert.deepEqual(run({}), [])
})

test('a Java library is a documented project of the Java SDK with a public type, not a program', () => {
  const problems = run({
    [`${sources}/Shop.java`]:
      'package com.githubnext.projections.extractors.shop;\n\nfinal class Shop {\n    public static void main(String[] args) {}\n}\n',
    [`${library}/README.md`]: undefined,
  })
  for (const expected of ['has no README.md', 'exports nothing', 'declares main(String[])']) {
    assert.ok(
      problems.some(problem => problem.includes(expected)),
      expected,
    )
  }
  // A public type nested in a package-private one is out of another package's reach.
  const nested = run({
    [`${sources}/Shop.java`]:
      'package com.githubnext.projections.extractors.shop;\n\nfinal class Shop {\n    public static final class Api {}\n}\n',
  })
  assert.ok(nested.some(problem => problem.includes('exports nothing')))
  const outside = run(
    {'packages/extractors/shop-library/src/main/java/Shop.java': 'public final class Shop {}\n'},
    {...declaration, library: 'packages/extractors/shop-library'},
  )
  assert.ok(outside.some(problem => problem.includes("isn't in the Java SDK")))
})

test('a Java entry imports only public API, and its project compiles nothing but its entries', () => {
  const problems = run({
    [program]:
      'package com.githubnext.projections.extractors.shop.cmd;\n\nimport com.fasterxml.jackson.databind.ObjectMapper;\nimport java.util.List;\nimport static com.githubnext.projections.extractors.shop.Shop.defaults;\n\npublic final class Main {\n    public static void main(String[] args) {}\n}\n',
    [`${sdk}/cmd/shop/src/main/java/com/githubnext/projections/extractors/shop/cmd/Helpers.java`]: 'final class Helpers {}\n',
  })
  assert.ok(
    problems.some(problem =>
      problem.includes('imports com.fasterxml.jackson.databind.ObjectMapper, which is neither its library nor public API'),
    ),
  )
  assert.ok(!problems.some(problem => problem.includes('java.util.List')))
  assert.ok(!problems.some(problem => problem.includes('Shop.defaults')))
  assert.ok(problems.some(problem => problem.includes('cmd/Helpers.java is compiled into the entry')))
  const inside = run({
    [program]:
      'package com.githubnext.projections.extractors.shop;\n\npublic final class Main {\n    public static void main(String[] args) {\n        Shop.defaults();\n    }\n}\n',
  })
  assert.ok(inside.some(problem => problem.includes("is in its library's package com.githubnext.projections.extractors.shop")))
})

test('the Java conformance test uses the composition in code a test case runs, through the library, as an extension', () => {
  const uses = 'has no test case that uses'
  const extend = body => ({
    [`${tests}/ExtendTest.java`]: `package com.githubnext.projections.extractors.shop.tests;\n\nimport com.githubnext.projections.extractors.shop.Shop;\nimport org.junit.jupiter.api.Test;\n\n${body}`,
  })
  // In a comment, a string, a method no test case calls, or shadowed by a local: not used.
  for (const body of [
    'final class T {\n    @Test\n    void a() {} // Shop.defaults()\n}\n',
    'final class T {\n    @Test\n    void a() {\n        String s = "Shop.defaults()";\n    }\n}\n',
    'final class T {\n    @Test\n    void a() {}\n\n    static Object unused() {\n        return Shop.defaults();\n    }\n}\n',
    'final class T {\n    @Test\n    void a() {\n        Object Shop = null;\n        Shop.defaults();\n    }\n}\n',
    // A text block's escaped quote doesn't close it; a skipped test case runs nothing.
    'final class T {\n    @Test\n    void a() {\n        String s = """\n            \\""" Shop.defaults();\n            """;\n    }\n}\n',
    'final class T {\n    @Test\n    void a() {}\n\n    @Test\n    @Disabled("later")\n    void b() {\n        Shop.defaults();\n    }\n}\n',
    'final class T {\n    @Test\n    void a() {}\n\n    @Ignore\n    @Test\n    void b() {\n        Shop.defaults();\n    }\n}\n',
  ]) {
    assert.ok(
      run(extend(body)).some(problem => problem.includes(uses)),
      body,
    )
  }
  assert.ok(
    run(extend('final class T {\n    void a() {\n        Shop.defaults();\n    }\n}\n')).some(problem => problem.includes('is not a test')),
  )
  // Fully qualified, without an import, it counts; in the library's own package, it isn't an extension.
  assert.deepEqual(
    run({
      [`${tests}/ExtendTest.java`]:
        'package com.githubnext.projections.extractors.shop.tests;\n\nfinal class T {\n    @org.junit.jupiter.api.Test\n    void a() {\n        com.githubnext.projections.extractors.shop.Shop.defaults();\n    }\n}\n',
    }),
    [],
  )
  assert.ok(
    run({
      [`${tests}/ExtendTest.java`]:
        'package com.githubnext.projections.extractors.shop;\n\nfinal class T {\n    @Test\n    void a() {\n        Shop.defaults();\n    }\n}\n',
    }).length > 0,
  )
})

test('Java source readers find code, not comments, strings or text blocks', () => {
  const code = javaCode(
    'import a.B; // import c.D;\n/* import e.F; */\nclass T {\n    String s = """\n    import g.H;\n    """;\n    char c = \'"\';\n}\n',
  )
  assert.deepEqual(
    javaImports(code).map(imported => imported.name),
    ['a.B'],
  )
  assert.equal(code.split('\n').length, 9)
  assert.deepEqual(
    javaImports(javaCode('package p; import a.B; import static c.D.e;\n')).map(imported => imported.name),
    ['a.B', 'c.D.e'],
  )
  const methods = javaMethods(
    javaCode(
      'class T {\n    @Test\n    void a() throws Exception {\n        b();\n    }\n\n    private static int b() {\n        return 1;\n    }\n}\n',
    ),
  )
  assert.deepEqual(
    methods.map(method => [method.name, method.annotations]),
    [
      ['a', ['Test']],
      ['b', []],
    ],
  )
})

test('a Java library: stage constants, the factories that build them and its reads of the inputs', () => {
  const repo = repository({
    ...files,
    [`${sources}/Shop.java`]:
      'package com.githubnext.projections.extractors.shop;\n\npublic final class Shop {\n    public static final String STAGE_ITEMS = "shop/items";\n    public static final String STAGE_TOTALS = "shop/totals";\n\n    public static Stage<Model> items() {\n        return new Stage<>(STAGE_ITEMS, model -> model.request().inputs());\n    }\n\n    public static void main(Request request) {\n        request.inputs();\n    }\n}\n',
    [`${sources}/ShopOptions.java`]:
      'package com.githubnext.projections.extractors.shop;\n\nfinal class ShopOptions {\n    static Object read(Request request) {\n        return request.inputs();\n    }\n}\n',
  })
  const findings = stageFindings(repo, library)
  assert.deepEqual(findings.factories.length, 1)
  assert.ok(findings.factories[0].startsWith('STAGE_TOTALS has no exported factory'))
  assert.deepEqual(findings.options.length, 1)
  assert.ok(findings.options[0].includes('Shop.java:8 reads the definition'))
  // A public factory in a public type nested in a package-private one is out of an extension's reach.
  const hidden = stageFindings(
    repository({
      ...files,
      [`${sources}/Hidden.java`]:
        'package com.githubnext.projections.extractors.shop;\n\nfinal class Hidden {\n    public static final class Stages {\n        public static Stage<Model> items() {\n            return new Stage<>(Shop.STAGE_ITEMS, model -> {});\n        }\n    }\n}\n',
      [`${sources}/Shop.java`]:
        'package com.githubnext.projections.extractors.shop;\n\npublic final class Shop {\n    public static final String STAGE_ITEMS = "shop/items";\n}\n',
    }),
    library,
  )
  assert.deepEqual(
    hidden.factories.map(problem => problem.split(' ')[0]),
    ['STAGE_ITEMS'],
  )
})
