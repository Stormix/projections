import assert from 'node:assert/strict'
import test from 'node:test'
import {check} from './check-built-ins.mjs'
import {csharpCode, csharpMethods, csharpUsings} from './check-built-ins/csharp.mjs'
import {referenceProblems} from './check-built-ins/dotnet-references.mjs'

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

const sdk = 'packages/extractors/sdk-dotnet'
const library = `${sdk}/GitHubNext.Projections.Extractors.Shop`
const tests = `${sdk}/test/GitHubNext.Projections.Extractors.Shop.Tests`

/** A C# built-in with public parts: a Rust runner, a library project in the .NET SDK, a one-line program and an extension test. */
const files = {
  [`${sdk}/GitHubNext.Projections.Extractor/GitHubNext.Projections.Extractor.csproj`]: '<Project Sdk="Microsoft.NET.Sdk" />\n',
  [`${library}/GitHubNext.Projections.Extractors.Shop.csproj`]:
    '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <ProjectReference Include="../GitHubNext.Projections.Extractor/GitHubNext.Projections.Extractor.csproj" />\n  </ItemGroup>\n</Project>\n',
  [`${library}/Shop.cs`]:
    'namespace GitHubNext.Projections.Extractors.Shop;\n\n/// <summary>The shop.</summary>\npublic static class Shop\n{\n    public static int Defaults { get; } = 0;\n}\n',
  [`${library}/README.md`]: '# Shop\n',
  [`${sdk}/cmd/shop/Shop.Program.csproj`]:
    '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n  </PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include="../../GitHubNext.Projections.Extractors.Shop/GitHubNext.Projections.Extractors.Shop.csproj" />\n  </ItemGroup>\n</Project>\n',
  [`${sdk}/cmd/shop/Program.cs`]: 'using GitHubNext.Projections.Extractors.Shop;\n\nreturn Shop.Run();\n',
  [`${tests}/GitHubNext.Projections.Extractors.Shop.Tests.csproj`]:
    '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <ProjectReference Include="../../GitHubNext.Projections.Extractors.Shop/GitHubNext.Projections.Extractors.Shop.csproj" />\n  </ItemGroup>\n</Project>\n',
  [`${tests}/ExtendTests.cs`]:
    'using GitHubNext.Projections.Extractors.Shop;\n\nnamespace Shop.Tests;\n\npublic class ExtendTests\n{\n    [Fact]\n    public void Extends() => Assert.Equal(0, Compose());\n\n    private static int Compose() => Shop.Defaults;\n}\n',
  'packages/extractors/shop/Cargo.toml':
    '[package]\nname = "projections-extractor-shop"\n\n[dependencies]\nprojections-extractor-dotnet-support = { path = "../dotnet-support" }\nprojections-extractor-sdk = { path = "../sdk" }\n',
  'packages/extractors/shop/src/lib.rs': '//! Shop.\npub fn collect() {}\n',
  'packages/extractors/shop/README.md': '# Shop\n\n## Extending\n\nCompose Shop.Defaults.\n',
  'tools/cli/src/lib/dotnet.ts': "const references = ['node', 'tools/scripts/check-built-ins/dotnet-references.mjs']\n",
}

const declaration = {
  library,
  entry: ['packages/extractors/shop/src/lib.rs', `${sdk}/cmd/shop/Program.cs`],
  runtime: 'packages/extractors/dotnet-support',
  composition: 'Shop.Defaults',
  conformance: `${tests}/ExtendTests.cs`,
}

const run = (changed, declared = declaration) =>
  check({
    builtIns: ['extractors/shop'],
    registry: {parts: {'extractors/shop': declared}, pending: []},
    repo: repository({...files, ...changed}),
    context: {sdkExports: {}},
  })

test('a C# built-in with public parts passes every check', () => {
  assert.deepEqual(run({}), [])
})

test('a C# library is a packable, documented project of the .NET SDK with a public type and no friends', () => {
  const problems = run({
    [`${library}/GitHubNext.Projections.Extractors.Shop.csproj`]:
      '<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <IsPackable>false</IsPackable>\n  </PropertyGroup>\n</Project>\n',
    [`${library}/Shop.cs`]:
      '[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("Shop.Tests")]\ninternal static class Shop { }\n',
    [`${library}/README.md`]: undefined,
  })
  for (const expected of ["isn't packable", 'has no README.md', 'exports nothing', 'gives another assembly its internals']) {
    assert.ok(
      problems.some(problem => problem.includes(expected)),
      expected,
    )
  }
  const outside = run(
    {'packages/extractors/shop-library/Shop.csproj': '<Project />\n'},
    {...declaration, library: 'packages/extractors/shop-library'},
  )
  assert.ok(outside.some(problem => problem.includes("isn't in the .NET SDK")))
})

test('a C# entry uses only public namespaces, references only its library and the SDK, and has no code beside it', () => {
  const problems = run({
    [`${sdk}/cmd/shop/Program.cs`]: 'using GitHubNext.Projections.Extractors.Dotnet;\nusing System.Text.Json;\n\nreturn Helpers.Run();\n',
    [`${sdk}/cmd/shop/Helpers.cs`]: 'internal static class Helpers { }\n',
    [`${sdk}/cmd/shop/Shop.Program.csproj`]:
      '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <ProjectReference Include="../../GitHubNext.Projections.Extractors.Dotnet/Orchestration.csproj" />\n    <PackageReference Include="Newtonsoft.Json" />\n  </ItemGroup>\n</Project>\n',
  })
  assert.ok(
    problems.some(problem =>
      problem.includes('uses GitHubNext.Projections.Extractors.Dotnet, which is neither its library nor public API'),
    ),
  )
  assert.ok(!problems.some(problem => problem.includes('System.Text.Json')))
  assert.ok(
    problems.some(problem => problem.includes('references packages/extractors/sdk-dotnet/GitHubNext.Projections.Extractors.Dotnet')),
  )
  assert.ok(problems.some(problem => problem.includes('references the package Newtonsoft.Json')))
  assert.ok(problems.some(problem => problem.includes('cmd/shop/Helpers.cs is compiled into the entry')))
})

test('the C# conformance test uses the composition in code a test case runs, through the library, as an extension', () => {
  const uses = 'has no test case that uses'
  const extend = body => ({
    [`${tests}/ExtendTests.cs`]: `using GitHubNext.Projections.Extractors.Shop;\n\nnamespace Shop.Tests;\n\n${body}`,
  })
  // In a comment, a string, a method no test case calls or a skipped test: not used.
  for (const body of [
    'public class T\n{\n    [Fact]\n    public void A() { } // Shop.Defaults\n}\n',
    'public class T\n{\n    [Fact]\n    public void A() => Assert.Equal("Shop.Defaults", $"{1}");\n}\n',
    'public class T\n{\n    [Fact]\n    public void A() { }\n\n    private static int Unused() => Shop.Defaults;\n}\n',
    'public class T\n{\n    [Fact(Skip = "later")]\n    public void A() => Assert.Equal(0, Shop.Defaults);\n\n    [Fact]\n    public void B() { }\n}\n',
  ]) {
    assert.ok(
      run(extend(body)).some(problem => problem.includes(uses)),
      body,
    )
  }
  assert.ok(
    run(extend('public class T\n{\n    public void A() => Assert.Equal(0, Shop.Defaults);\n}\n')).some(problem =>
      problem.includes('is not a test'),
    ),
  )
  // Fully qualified, without a using, it counts; inside the library's namespace or without a reference, it isn't an extension.
  assert.deepEqual(
    run({
      [`${tests}/ExtendTests.cs`]:
        'namespace Shop.Tests;\n\npublic class T\n{\n    [Theory]\n    [InlineData(0)]\n    public void A(int x) => Assert.Equal(x, GitHubNext.Projections.Extractors.Shop.Shop.Defaults);\n}\n',
    }).filter(problem => problem.includes(uses)),
    [],
  )
  const inside = run({
    [`${tests}/ExtendTests.cs`]:
      'using GitHubNext.Projections.Extractors.Shop;\n\nnamespace GitHubNext.Projections.Extractors.Shop.Tests;\n\npublic class T\n{\n    [Fact]\n    public void A() => Assert.Equal(0, Shop.Defaults);\n}\n',
  })
  assert.ok(inside.some(problem => problem.includes("doesn't use the built-in's library as an extension would")))
})

test('C# source readers find code, not comments, strings or characters', () => {
  const source = [
    'using System; // using Hidden;',
    '/* using Block; */',
    'var a = "using Quoted;"; var b = @"say ""using Verbatim;""";',
    'var c = $"{x} using Interpolated;"; var d = \'"\';',
    'var e = """',
    '  using Raw;',
    '  """;',
    'using static GitHubNext.Projections.Extractors.Shop.Shop;',
    'using Alias = Some.Namespace;',
  ].join('\n')
  const code = csharpCode(source)
  assert.deepEqual(csharpUsings(code), ['System', 'GitHubNext.Projections.Extractors.Shop.Shop', 'Some.Namespace'])
  assert.equal(code.split('\n').length, source.split('\n').length)
  const methods = csharpMethods(csharpCode('class T\n{\n    [Fact]\n    public async Task A() { if (x) { B(); } }\n    int B() => 1;\n}\n'))
  assert.deepEqual(
    methods.map(method => [method.name, method.body.trim()]),
    [
      ['A', '{ if (x) { B(); } }'],
      ['B', '=> 1;'],
    ],
  )
})

test("a C# project's whole compiled source set is read: subdirectories, Compile includes and friends in AssemblyInfo", () => {
  const entry = run({
    [`${sdk}/cmd/shop/Private/Helpers.cs`]: 'internal static class Helpers { }\n',
    [`${sdk}/cmd/shop/obj/Generated.cs`]: '// build output\n',
  })
  assert.ok(entry.some(problem => problem.includes('cmd/shop/Private/Helpers.cs is compiled into the entry')))
  assert.ok(!entry.some(problem => problem.includes('obj/Generated.cs')))
  const friend = run({
    [`${library}/Properties/AssemblyInfo.cs`]: '[assembly: System.Runtime.CompilerServices.InternalsVisibleTo("Shop.Tests")]\n',
  })
  assert.ok(friend.some(problem => problem.includes('gives another assembly its internals')))
  const nested = run({
    [`${library}/Shop.cs`]: undefined,
    [`${library}/Api/Shop.cs`]:
      'namespace GitHubNext.Projections.Extractors.Shop;\n\npublic static class Shop\n{\n    public static int Defaults { get; } = 0;\n}\n',
  })
  assert.deepEqual(nested, [])
  const unread = run({
    [`${sdk}/cmd/shop/Shop.Program.csproj`]:
      '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <ProjectReference Include="../../GitHubNext.Projections.Extractors.Shop/GitHubNext.Projections.Extractors.Shop.csproj" />\n    <Compile Include="../shared/**/Extra*.cs" />\n  </ItemGroup>\n</Project>\n',
  })
  assert.ok(unread.some(problem => problem.includes("a pattern the check can't follow")))
})

test('a C# entry needs the .NET gate to check the references MSBuild evaluates', () => {
  const problems = run({'tools/cli/src/lib/dotnet.ts': 'export const nothing = 0\n'})
  assert.ok(problems.some(problem => problem.includes("doesn't run tools/scripts/check-built-ins/dotnet-references.mjs")))
})

test('a comment straight after an identifier is no evidence, and a qualified name needs no using', () => {
  const extend = body => run({[`${tests}/ExtendTests.cs`]: `namespace Shop.Tests;\n\n${body}`})
  assert.ok(
    extend(
      'public class T\n{\n    [Fact]\n    public void A() { var b = true/* GitHubNext.Projections.Extractors.Shop.Shop.Defaults */; Assert.True(b); }\n}\n',
    ).some(problem => problem.includes('has no test case that uses')),
  )
  assert.deepEqual(
    extend(
      'public class T\n{\n    [Fact]\n    public void A() => Assert.Equal(0, GitHubNext.Projections.Extractors.Shop.Shop.Defaults);\n}\n',
    ),
    [],
  )
})

test('project items are read in any attribute order and quotes, and an expression body ends past its block lambda', () => {
  const included = run({
    [`${sdk}/cmd/shop/Shop.Program.csproj`]:
      '<Project Sdk="Microsoft.NET.Sdk">\n  <ItemGroup>\n    <ProjectReference Include=\'../../GitHubNext.Projections.Extractors.Shop/GitHubNext.Projections.Extractors.Shop.csproj\' />\n    <Compile Link="Helpers.cs" Include=\'../shared/Helpers.cs\' />\n  </ItemGroup>\n</Project>\n',
    [`${sdk}/cmd/shared/Helpers.cs`]: 'internal static class Helpers { }\n',
  })
  assert.ok(included.some(problem => problem.includes('cmd/shared/Helpers.cs is compiled into the entry')))
  const lambda = run({
    [`${tests}/ExtendTests.cs`]:
      'using GitHubNext.Projections.Extractors.Shop;\n\nnamespace Shop.Tests;\n\npublic class T\n{\n    [Fact]\n    public void A() => Run(() => { var model = 1; Assert.Equal(0, Shop.Defaults); });\n\n    private static void Run(Action run) => run();\n}\n',
  })
  assert.deepEqual(lambda, [])
})

test('an alias of the library or of its composition type names the composition', () => {
  const aliased = using =>
    `${using}\n\nnamespace Shop.Tests;\n\npublic class T\n{\n    [Fact]\n    public void A() => Assert.Equal(0, USE);\n}\n`
  assert.deepEqual(
    run({
      [`${tests}/ExtendTests.cs`]: aliased('using Library = GitHubNext.Projections.Extractors.Shop;').replace(
        'USE',
        'Library.Shop.Defaults',
      ),
    }),
    [],
  )
  assert.deepEqual(
    run({
      [`${tests}/ExtendTests.cs`]: aliased('using Built = GitHubNext.Projections.Extractors.Shop.Shop;').replace('USE', 'Built.Defaults'),
    }),
    [],
  )
  assert.ok(
    run({[`${tests}/ExtendTests.cs`]: aliased('using Library = Other.Namespace;').replace('USE', 'Library.Shop.Defaults')}).some(problem =>
      problem.includes('has no test case that uses'),
    ),
  )
})

test("an interpolation hole's code is evidence, and a string inside one isn't", () => {
  const extend = use =>
    `using GitHubNext.Projections.Extractors.Shop;\n\nnamespace Shop.Tests;\n\npublic class T\n{\n    [Fact]\n    public void A() => Assert.Equal("0", ${use});\n}\n`
  assert.deepEqual(run({[`${tests}/ExtendTests.cs`]: extend('$"{Shop.Defaults}"')}), [])
  assert.deepEqual(run({[`${tests}/ExtendTests.cs`]: extend('$$"""{{Shop.Defaults}}"""')}), [])
  assert.deepEqual(run({[`${tests}/ExtendTests.cs`]: extend('$"{{{Shop.Defaults}}}"')}), [])
  assert.deepEqual(run({[`${tests}/ExtendTests.cs`]: extend('$"{global::GitHubNext.Projections.Extractors.Shop.Shop.Defaults:N0}"')}), [])
  for (const text of [
    '$"{ "Shop.Defaults" }"',
    '$"{{Shop.Defaults}}"',
    '@$"a""{ @"Shop.Defaults" }"',
    '$"{0:Shop.Defaults}"',
    '$"{0,4:Shop.Defaults}"',
  ]) {
    assert.ok(
      run({[`${tests}/ExtendTests.cs`]: extend(text)}).some(problem => problem.includes('has no test case that uses')),
      text,
    )
  }
})

test('a local, a parameter or a type of the test that shadows the composition is no evidence', () => {
  const extend = (body, more = '') =>
    `using GitHubNext.Projections.Extractors.Shop;\n\nnamespace Shop.Tests;\n\npublic class T\n{\n    [Fact]\n    public void A()\n    {\n${body}\n    }\n${more}}\n`
  const shadowed = [
    extend('        var Shop = new FakeShop();\n        Assert.Equal(0, Shop.Defaults);'),
    extend('        Assert.Equal(0, Read(new FakeShop()));', '\n    private static int Read(FakeShop Shop) => Shop.Defaults;\n'),
    extend('        Assert.Equal(0, Shop.Defaults);', '\n    private static class Shop { public static int Defaults => 0; }\n'),
  ]
  for (const source of shadowed) {
    assert.ok(
      run({[`${tests}/ExtendTests.cs`]: source}).some(problem => problem.includes('has no test case that uses')),
      source,
    )
  }
  // Qualified, the library's own type is evidence whatever the test declares.
  assert.deepEqual(
    run({
      [`${tests}/ExtendTests.cs`]: extend(
        '        var Shop = 1;\n        Assert.Equal(0, GitHubNext.Projections.Extractors.Shop.Shop.Defaults);',
      ),
    }),
    [],
  )
})

test("an entry's project references read MSBuild's backslashes, and an assembly reference is refused", () => {
  const program = reference =>
    `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n  </PropertyGroup>\n  <ItemGroup>\n    ${reference}\n  </ItemGroup>\n</Project>\n`
  const shop =
    '<ProjectReference Include="..\\..\\GitHubNext.Projections.Extractors.Shop\\GitHubNext.Projections.Extractors.Shop.csproj" />'
  assert.deepEqual(run({[`${sdk}/cmd/shop/Shop.Program.csproj`]: program(shop)}), [])
  const unclosed = `${shop}\n    <Reference Include="Private"><HintPath>../private/Private.dll</HintPath></Reference>\n    <!-- unclosed`
  assert.ok(
    run({[`${sdk}/cmd/shop/Shop.Program.csproj`]: program(unclosed)}).some(problem =>
      problem.includes('references the assembly Private directly'),
    ),
  )
})

test('the evaluated check refuses assembly references and sources other than the entry', () => {
  const root = '/repo'
  const evaluate = () => ({
    Reference: [{Identity: 'Private'}, {Identity: 'System', IsImplicitlyDefined: 'true'}],
    Compile: [{FullPath: `/repo/${sdk}/cmd/shop/Program.cs`}, {FullPath: '/repo/shared/Helpers.cs'}],
  })
  const problems = referenceProblems(root, `${sdk}/cmd/shop/Shop.Program.csproj`, new Set([library]), evaluate, [
    `${sdk}/cmd/shop/Program.cs`,
  ])
  assert.deepEqual(problems, [
    `${sdk}/cmd/shop/Shop.Program.csproj references the assembly Private directly once MSBuild evaluates it: an entry composes its library alone`,
    `${sdk}/cmd/shop/Shop.Program.csproj compiles shared/Helpers.cs once MSBuild evaluates it, which isn't its entry: private code of the entry`,
  ])
})

test("an entry's project may leave sources out, by Compile Remove or without its default items", () => {
  const program = items =>
    `<Project Sdk="Microsoft.NET.Sdk">\n  <PropertyGroup>\n    <OutputType>Exe</OutputType>\n${items.property ?? ''}  </PropertyGroup>\n  <ItemGroup>\n    <ProjectReference Include="../../GitHubNext.Projections.Extractors.Shop/GitHubNext.Projections.Extractors.Shop.csproj" />\n${items.compile ?? ''}  </ItemGroup>\n</Project>\n`
  const helper = {[`${sdk}/cmd/shop/Unused.cs`]: 'internal static class Unused { }\n'}
  assert.ok(
    run({...helper, [`${sdk}/cmd/shop/Shop.Program.csproj`]: program({})}).some(problem => problem.includes('Unused.cs is compiled')),
  )
  assert.deepEqual(
    run({...helper, [`${sdk}/cmd/shop/Shop.Program.csproj`]: program({compile: '    <Compile Remove="Unused.cs" />\n'})}),
    [],
  )
  assert.deepEqual(
    run({
      ...helper,
      [`${sdk}/cmd/shop/Shop.Program.csproj`]: program({
        property: '    <EnableDefaultCompileItems>false</EnableDefaultCompileItems>\n',
        compile: '    <Compile Include="Program.cs" />\n',
      }),
    }),
    [],
  )
})
