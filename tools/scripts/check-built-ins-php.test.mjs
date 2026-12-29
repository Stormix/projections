import assert from 'node:assert/strict'
import test from 'node:test'
import {check} from './check-built-ins.mjs'
import {phpCode, phpRequires, phpUses} from './check-built-ins/php-code.mjs'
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

const sdk = 'packages/extractors/sdk-php'
const shop = `${sdk}/shop`
const library = `${shop}/src`
const program = `${sdk}/cmd/shop/main.php`
const conformance = `${shop}/tests/ExtendTest.php`

/** A PHP built-in with public parts: a Rust runner, a Composer package beside the PHP SDK, a program and an extension test. */
const files = {
  [`${sdk}/composer.json`]:
    '{"name": "githubnext/projections-php", "autoload": {"psr-4": {"GitHubNext\\\\Projections\\\\Extractor\\\\": "src/"}}}',
  [`${shop}/composer.json`]: '{"name": "githubnext/projections-shop", "autoload": {"psr-4": {"Acme\\\\Shop\\\\": "src/"}}}',
  [`${shop}/README.md`]: '# Shop\n',
  [`${library}/Shop.php`]:
    "<?php\n\nnamespace Acme\\Shop;\n\nuse GitHubNext\\Projections\\Extractor\\Pipeline;\nuse GitHubNext\\Projections\\Extractor\\Stage;\n\n/** The shop. */\nfinal class Shop\n{\n    public const string STAGE_ITEMS = 'shop/items';\n\n    public static function defaults(): Pipeline\n    {\n        return new Pipeline(self::items());\n    }\n\n    public static function items(): Stage\n    {\n        return new Stage(self::STAGE_ITEMS, static fn ($context) => null);\n    }\n}\n",
  [program]:
    "<?php\n\nrequire __DIR__ . '/../../autoload.php';\nrequire __DIR__ . '/../../shop/autoload.php';\n\nuse GitHubNext\\Projections\\Extractor\\Extractor;\nuse Acme\\Shop\\Shop;\n\nExtractor::run(static fn ($request) => Shop::defaults());\n",
  [conformance]:
    '<?php\n\nnamespace Acme\\Shop\\Tests;\n\nuse Acme\\Shop\\Shop;\n\nfinal class ExtendTest\n{\n    public function testItExtends(): void\n    {\n        self::compose();\n    }\n\n    private static function compose(): object\n    {\n        return Shop::defaults();\n    }\n}\n',
  'packages/extractors/shop/Cargo.toml':
    '[package]\nname = "projections-extractor-shop"\n\n[dependencies]\nprojections-extractor-sdk = { path = "../sdk" }\n',
  'packages/extractors/shop/src/lib.rs': '//! Shop.\npub fn collect() {}\n',
  'packages/extractors/shop/README.md': '# Shop\n\n## Extending\n\nCompose Shop::defaults().\n',
}

const declaration = {
  library,
  entry: ['packages/extractors/shop/src/lib.rs', program],
  composition: 'Shop::defaults()',
  conformance,
}

const run = (changed, declared = declaration) =>
  check({
    builtIns: ['extractors/shop'],
    registry: {parts: {'extractors/shop': declared}, pending: []},
    repo: repository({...files, ...changed}),
    context: {sdkExports: {}},
  })

test('a PHP built-in with public parts passes every check', () => {
  assert.deepEqual(run({}), [])
})

test('a PHP library is a documented Composer package beside the SDK, declaring a class, not a program', () => {
  const problems = run({
    [`${library}/Shop.php`]: "<?php\n\nnamespace Acme\\Shop;\n\necho 'shop';\n",
    [`${shop}/README.md`]: undefined,
  })
  for (const expected of ['has no README.md', 'exports nothing', 'runs code when it is loaded']) {
    assert.ok(
      problems.some(problem => problem.includes(expected)),
      expected,
    )
  }
})

test('a PHP entry uses only the SDK and its library, loads only their autoloaders, and declares nothing of its own', () => {
  const problems = run({
    [program]:
      "<?php\n\nrequire __DIR__ . '/../../autoload.php';\nrequire __DIR__ . '/helpers.php';\n\nuse Acme\\Shop\\Shop;\nuse Vendor\\Thing;\n\nfunction helper() {}\n\nShop::defaults();\n",
  })
  assert.ok(problems.some(problem => problem.includes('imports Vendor\\Thing, which is neither its library nor public API')))
  assert.ok(problems.some(problem => problem.includes('requires /helpers.php')))
  assert.ok(problems.some(problem => problem.includes('declares function helper')))
  assert.ok(!problems.some(problem => problem.includes('Acme\\Shop\\Shop')))
  // An autoloader of its own is neither the SDK's nor its library's.
  const helper = run({
    [program]:
      "<?php\n\nrequire __DIR__ . '/../../autoload.php';\nrequire __DIR__ . '/helpers/autoload.php';\nrequire __DIR__ . '/../../shop/autoload.php';\n\nuse Acme\\Shop\\Shop;\n\nShop::defaults();\n",
  })
  const requires = helper.filter(problem => problem.includes(' requires '))
  assert.equal(requires.length, 1)
  assert.ok(requires[0].includes(`${program} requires /helpers/autoload.php`))
})

test('the PHP conformance test uses the composition in code a test case runs, through the library', () => {
  const unused = run({
    [conformance]:
      '<?php\n\nnamespace Acme\\Shop\\Tests;\n\nuse Acme\\Shop\\Shop;\n\nfinal class ExtendTest\n{\n    public function testItExtends(): void\n    {\n        // Shop::defaults();\n    }\n\n    private static function unused(): object\n    {\n        return Shop::defaults();\n    }\n}\n',
  })
  assert.ok(unused.some(problem => problem.includes('has no test case that uses')))
})

test('PHP source readers find code, not comments or strings', () => {
  const source =
    "<?php\nuse A\\B; // use C\\D;\n/* use E\\F; */\n$s = 'use G\\H;';\n$h = <<<EOT\nuse I\\J;\nEOT;\nuse K\\{L, M as N};\nuse O\\P, Q\\R as S;\nrequire (__DIR__ . '/x/autoload.php');\n$f = function () use ($s) {};\n"
  const code = phpCode(source)
  assert.equal(code.length, source.length)
  assert.deepEqual(
    phpUses(code).map(found => [found.name, found.local]),
    [
      ['A\\B', 'B'],
      ['K\\L', 'L'],
      ['K\\M', 'N'],
      ['O\\P', 'P'],
      ['Q\\R', 'S'],
    ],
  )
  assert.deepEqual(phpRequires(source, code), ['/x/autoload.php'])
  // A character past the Basic Multilingual Plane blanks to as many spaces as its UTF-16 units, keeping the offsets.
  const emoji = "<?php\n// 🛒 the shop\nrequire __DIR__ . '/../../autoload.php';\n"
  assert.equal(phpCode(emoji).length, emoji.length)
  assert.deepEqual(phpRequires(emoji, phpCode(emoji)), ['/../../autoload.php'])
})

test('a PHP library: stage constants, the factories that build them and its reads of the inputs', () => {
  const repo = repository({
    ...files,
    [`${library}/Shop.php`]:
      "<?php\n\nnamespace Acme\\Shop;\n\nfinal class Shop\n{\n    public const string STAGE_ITEMS = 'shop/items';\n    const STAGE_TOTALS = 'shop/totals';\n    private const STAGE_HIDDEN = 'shop/hidden';\n\n    public static function items(): Stage\n    {\n        return new Stage(self::STAGE_ITEMS, static fn ($api) => $api->request->inputs());\n    }\n\n    public static function run(callable $compose): never\n    {\n        $request->inputs();\n    }\n}\n",
    [`${library}/Basket.php`]:
      "<?php\n\nnamespace Acme\\Shop;\n\n// $definition['inputs'] in a comment reads nothing.\nfinal class Basket\n{\n    public static function size(array $definition): int\n    {\n        return count($definition['inputs']);\n    }\n}\n",
    [`${library}/ShopOptions.php`]:
      '<?php\n\nnamespace Acme\\Shop;\n\nfinal class ShopOptions\n{\n    public static function read(object $definition): self\n    {\n        return $definition->inputs;\n    }\n}\n',
  })
  const findings = stageFindings(repo, library)
  assert.deepEqual(
    findings.factories.map(problem => problem.split(' ')[0]),
    ['STAGE_TOTALS'],
  )
  assert.deepEqual(findings.options.length, 2)
  assert.ok(findings.options.some(problem => problem.includes('Basket.php:10 reads the definition')))
  assert.ok(findings.options.some(problem => problem.includes('Shop.php:13 reads the definition')))
})
