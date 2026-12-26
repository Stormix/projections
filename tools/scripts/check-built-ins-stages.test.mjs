import assert from 'node:assert/strict'
import test from 'node:test'
import {check, stageFindings, stagesFile, stagesProblems} from './check-built-ins.mjs'
import {rustLibraryCode} from './check-built-ins/stages-rust.mjs'

/** An in-memory repository of `files` (path to text). */
function repository(files) {
  const under = directory => Object.keys(files).filter(path => path.startsWith(`${directory}/`))
  return {
    read: path => files[path],
    list: directory => {
      const names = under(directory)
        .map(path => path.slice(directory.length + 1))
        .filter(name => !name.includes('/'))
      return names.length ? names : undefined
    },
    directories: directory => [
      ...new Set(
        under(directory)
          .map(path => path.slice(directory.length + 1))
          .filter(name => name.includes('/'))
          .map(name => name.split('/')[0]),
      ),
    ],
  }
}

const crate = 'packages/extractors/tables'
const manifest = {[`${crate}/Cargo.toml`]: '[package]\nname = "projections-extractor-tables"\n'}

/** A Rust library: two stage names, each with a factory, and its inputs read in its options module only. */
const rustFiles = {
  ...manifest,
  [`${crate}/src/lib.rs`]: [
    '//! Tables.',
    'mod options;',
    'mod stages;',
    'pub use options::{Options, options};',
    'pub use stages::{STAGE_COLUMNS, STAGE_TABLES, Stage, columns, defaults, tables};',
    '',
    'pub fn collect(cx: &Context) -> Result<Value> {',
    '    let options = options(cx.definition())?;',
    '    run(defaults(&options))',
    '}',
  ].join('\n'),
  [`${crate}/src/options.rs`]: [
    'pub struct Options { pub prefix: String }',
    'pub fn options(definition: &Value) -> Result<Options> {',
    '    Ok(Options { prefix: input(definition, "prefix", Some("t_"))?.to_owned() })',
    '}',
  ].join('\n'),
  [`${crate}/src/stages.rs`]: [
    'pub const STAGE_TABLES: &str = "tables/tables";',
    'pub const STAGE_COLUMNS: &\'static str = "tables/columns";',
    '/// The tables stage, keeping the names `prefix` starts.',
    'pub fn tables(prefix: String) -> Stage {',
    '    Stage::new(STAGE_TABLES, move |state| { state.keep(&prefix); Ok(()) })',
    '}',
    'pub fn columns() -> pipeline::Stage<Tables> {',
    '    Stage::new(STAGE_COLUMNS, |state| Ok(()))',
    '}',
    'pub fn defaults(options: &Options) -> Pipeline {',
    '    Pipeline::from(vec![tables(options.prefix.clone()), columns()])',
    '}',
  ].join('\n'),
}

const declared = {'extractors/tables': {library: [crate]}}
const pendingNone = {factories: [], options: []}

test('a Rust library with a factory per stage, and its inputs read in options, follows both rules', () => {
  assert.deepEqual(stageFindings(repository(rustFiles), crate), {factories: [], options: []})
  assert.deepEqual(stagesProblems(repository(rustFiles), declared, pendingNone), [])
})

test('a stage name without a public factory that names it breaks rule (e)', () => {
  const stages = `${crate}/src/stages.rs`
  const variants = {
    // Built inline in the default pipeline, as a closure: no factory.
    inline: rustFiles[stages].replace(/pub fn columns[\s\S]*?\n\}\n/u, ''),
    // A crate-private function isn't public API.
    private: rustFiles[stages].replace('pub fn columns', 'pub(crate) fn columns'),
    // A function returning something else, such as the pipeline, isn't a factory.
    pipeline: rustFiles[stages].replace('pub fn columns() -> pipeline::Stage<Tables>', 'pub fn columns() -> Pipeline'),
    // A name in a string or a comment isn't code.
    string: rustFiles[stages].replace('Stage::new(STAGE_COLUMNS,', 'Stage::new("STAGE_COLUMNS", // STAGE_COLUMNS\n'),
    // Test-only code isn't the library.
    test: rustFiles[stages].replace('pub fn columns', '#[cfg(test)]\npub fn columns'),
  }
  for (const [name, text] of Object.entries(variants)) {
    const findings = stageFindings(repository({...rustFiles, [stages]: text}), crate)
    assert.equal(findings.factories.length, 1, name)
    assert.match(findings.factories[0], /^STAGE_COLUMNS has no exported factory/u, name)
  }
})

test('reading the inputs outside the options module breaks rule (f), at its line', () => {
  const lib = `${crate}/src/lib.rs`
  const reads = {
    'cx.definition()["inputs"]': 'let inputs = &cx.definition()["inputs"];',
    'definition["inputs"]': 'let prefix = definition["inputs"].get("prefix");',
    'request["definition"]["inputs"]': 'let inputs = &request["definition"]["inputs"];',
    'cx.definition().pointer("/inputs': 'let prefix = cx.definition().pointer("/inputs/prefix");',
    '.inputs()': 'let inputs = cx.inputs();',
    'input(': 'let prefix = input(cx.definition(), "prefix", None)?;',
    'projections_extractor_sdk::input(': 'let prefix = projections_extractor_sdk::input(definition, "prefix", None)?;',
  }
  for (const [text, line] of Object.entries(reads)) {
    const source = rustFiles[lib].replace('    run(defaults(&options))', `    ${line}\n    run(defaults(&options))`)
    const findings = stageFindings(repository({...rustFiles, [lib]: source}), crate)
    assert.equal(findings.options.length, 1, text)
    assert.ok(findings.options[0].startsWith(`${lib}:9 reads the definition's inputs (\`${text}`), findings.options[0])
  }
  // Not a read: a comment, a string, another document's `inputs` (rustdoc's), a test or a function named `input`.
  const quiet = [
    '// cx.definition()["inputs"]',
    'let note = r#"cx.definition()["inputs"]"#;',
    'let parameters = &declaration["sig"]["inputs"];',
    'fn input(x: u8) -> u8 { x }',
    '#[cfg(test)]\nfn read() { let _ = cx.definition()["inputs"]; }',
  ]
  for (const line of quiet) {
    const source = rustFiles[lib].replace('    run(defaults(&options))', `    ${line}\n    run(defaults(&options))`)
    assert.deepEqual(stageFindings(repository({...rustFiles, [lib]: source}), crate).options, [], line)
  }
  // A module under options/ may read them too.
  const nested = {
    ...rustFiles,
    [`${crate}/src/options.rs`]: 'mod paths;\npub struct Options;',
    [`${crate}/src/options/paths.rs`]: 'pub fn paths(definition: &Value) { let _ = &definition["inputs"]; }',
  }
  assert.deepEqual(stageFindings(repository(nested), crate).options, [])
})

test("a Rust read of the inputs counts however the definition is reached, but not another document's inputs", () => {
  const lib = `${crate}/src/lib.rs`
  const findings = body =>
    stageFindings(repository({...rustFiles, [lib]: `${rustFiles[lib]}\n${body}\n`}), crate).options.map(
      problem => /\(\x60([^\x60]*)\x60\)/u.exec(problem)[1],
    )
  // A variable bound from the definition, in a tuple too, and a parameter that holds it.
  assert.deepEqual(findings('fn read(cx: &Context) {\n    let d = cx.definition();\n    let _ = d["inputs"].get("x");\n}'), ['d["inputs"]'])
  assert.deepEqual(
    findings('fn read(cx: &Context) {\n    let (root, d) = (cx.root(), cx.definition());\n    let _ = d.get("inputs");\n}'),
    ['d.get("inputs")'],
  )
  assert.deepEqual(findings('fn scope(d: &Value) { let _ = d.pointer("/inputs/scope"); }'), ['d.pointer("/inputs'])
  assert.deepEqual(findings('fn scope(d: &Value) { let _ = &d["inputs"]["scope"]; }'), ['d["inputs"]'])
  // Another document's `inputs` field: an index into it by another key, or a read its line (or the line above) marks.
  for (const body of [
    'fn sig(value: &Value) { let _ = &value["sig"]["inputs"]; }',
    'fn args(value: &Value) {\n    if let Some(parenthesized) = value.get("parenthesized") {\n        // projections: not the definition\'s inputs (rustdoc JSON)\n        let _ = &parenthesized["inputs"];\n    }\n}',
    'fn args(inner: &Value) {\n    let _ = inner.get("inputs"); // projections: not the definition\'s inputs (rustdoc JSON)\n}',
  ]) {
    assert.deepEqual(findings(body), [], body)
  }
})

test('the Rust read scanner reads the forms rustfmt writes, and needs a marker, not a guess, for another document', () => {
  const lib = `${crate}/src/lib.rs`
  const findings = body =>
    stageFindings(repository({...rustFiles, [lib]: `${rustFiles[lib]}\n${body}\n`}), crate).options.map(
      problem => /\(\x60([^\x60]*)\x60\)/u.exec(problem)[1],
    )
  // A trailing comma, and an argument on its own line.
  assert.deepEqual(findings('fn read(d: &Value) { let _ = d.get("inputs" ,); }'), ['d.get("inputs",)'])
  assert.deepEqual(findings('fn read(d: &Value) {\n    let _ = d.get(\n        "inputs",\n    );\n}'), ['d.get("inputs",)'])
  // Only the first segment `/inputs` is the inputs.
  assert.deepEqual(findings('fn read(d: &Value) { let _ = d.pointer("/inputs"); }'), ['d.pointer("/inputs'])
  assert.deepEqual(findings('fn read(d: &Value) { let _ = d.pointer("/inputs-schema/x"); }'), [])
  // A receiver across lines: a chain into another document stays exempt; the definition's read is still found.
  assert.deepEqual(findings('fn sig(value: &Value) {\n    let _ = &value["sig"]\n        ["inputs"];\n}'), [])
  assert.deepEqual(findings('fn read(cx: &Context) {\n    let _ = cx\n        .definition()\n        .get("inputs");\n}'), [
    'cx.definition().get("inputs")',
  ])
  // An array literal has no receiver: it reads nothing.
  assert.deepEqual(findings('fn keys() { let keys = ["inputs"]; let more = vec!["inputs", "extractor"]; }'), [])
  // A variable named like one bound from another document elsewhere is no exemption.
  assert.deepEqual(
    findings('fn sig(value: &Value) {\n    let d = &value["sig"];\n    let _ = d;\n}\nfn read(d: &Value) {\n    let _ = &d["inputs"];\n}'),
    ['d["inputs"]'],
  )
  // The marker counts on the read's line or the line above, not further.
  const marker = "// projections: not the definition's inputs (rustdoc JSON)"
  assert.deepEqual(findings(`fn args(inner: &Value) {\n    ${marker}\n\n    let _ = &inner["inputs"];\n}`), ['inner["inputs"]'])
})

test('Rust library code keeps its lines and literals, without comments or tests', () => {
  const {masked, code} = rustLibraryCode('let a = "x{\n}"; // c\n#[cfg(test)]\nmod tests {\n  fn t() {}\n}\nlet b = v["inputs"];')
  assert.equal(code.split('\n').length, 7)
  assert.doesNotMatch(code, /x\{|mod tests|\/\/ c/u)
  assert.equal(code.split('\n')[6], 'let b = v["inputs"];')
  assert.doesNotMatch(masked, /x\{|"inputs"/u)
})

const sdkLibrary = '@githubnext/projections-sdk/extractors/demo'
const scriptFiles = {
  'packages/sdk/src/extractors/demo.ts': [
    "export * from './demo/pipeline.ts'",
    'export async function run(compose = defaults) {',
    '  const request = readRequest()',
    '  build(compose(options(request)))',
    '}',
  ].join('\n'),
  'packages/sdk/src/extractors/demo/pipeline.ts': [
    "export const DEMO = stageNames('demo', {",
    "  /** Reads the tables. */\n  TABLES: 'tables',",
    "  COLUMNS: 'columns',",
    '})',
    'export function tables(prefix: string): DemoStage {',
    '  return {name: DEMO.TABLES, run: context => context.keep(prefix)}',
    '}',
    'export const columns = (): Stage<Analysis> => ({name: DEMO.COLUMNS, run: () => undefined})',
    'export function defaults(options: Options): Pipeline<Analysis> {',
    '  return new Pipeline([tables(options.prefix), columns()])',
    '}',
  ].join('\n'),
  'packages/sdk/src/extractors/demo/options.ts': 'export const options = (request: Request) => ({prefix: request.inputs.prefix})',
  'packages/sdk/src/extractors/demo/main.ts': 'export function run(request: Request) {\n  return build(request.inputs.prefix)\n}',
}

test('a TypeScript library: a stageNames object, an exported factory per stage, and inputs read in options or run', () => {
  assert.deepEqual(stageFindings(repository(scriptFiles), sdkLibrary), {factories: [], options: []})
  const pipeline = 'packages/sdk/src/extractors/demo/pipeline.ts'
  const inline = scriptFiles[pipeline].replace('export const columns = (): Stage<Analysis> =>', 'const columns = (): Stage<Analysis> =>')
  const analysis = 'packages/sdk/src/extractors/demo/analysis.ts'
  const findings = stageFindings(
    repository({
      ...scriptFiles,
      [pipeline]: inline,
      [analysis]:
        "const {prefix} = inputs(context)\nconst {inputs} = context\nconst given = definition['inputs']\nconst x = request.inputs",
    }),
    sdkLibrary,
  )
  assert.deepEqual(findings.factories, [
    'DEMO.COLUMNS has no exported factory: add a public function that returns the stage (decision 0019)',
  ])
  assert.deepEqual(
    findings.options.map(problem => problem.split(' reads')[0]),
    [1, 2, 3, 4].map(line => `${analysis}:${line}`),
  )
  // The SDK's own extractor module isn't a built-in's library: the stage rules don't read it.
  assert.equal(stageFindings(repository(scriptFiles), '@githubnext/projections-sdk/extractor'), undefined)
})

test('Go and C# libraries: stage constants, the factories that build them and their reads of the inputs', () => {
  const goLibrary = 'packages/extractors/sdk-go/demo'
  const goFiles = {
    [`${goLibrary}/stages.go`]: [
      'package demo',
      'const (',
      '\tStageTables = "demo/tables"',
      '\tStageColumns = "demo/columns"',
      ')',
      'func Tables(prefix string) Stage {',
      '\treturn Stage{Name: StageTables, Run: func(cx *Context) error { return nil }}',
      '}',
      'func (s Stage) Columns() Stage { return Stage{Name: StageColumns} }',
      'func Read(request *extractor.Request) { _ = request.DecodeInputs(&in) }',
    ].join('\n'),
    [`${goLibrary}/options.go`]: 'package demo\n\nfunc Parse(request *extractor.Request) { _ = request.DecodeInputs(&in) }\n',
  }
  const go = stageFindings(repository(goFiles), goLibrary)
  assert.deepEqual(go.factories, ['StageColumns has no exported factory: add a public function that returns the stage (decision 0019)'])
  assert.deepEqual(
    go.options.map(problem => problem.split(' reads')[0]),
    [`${goLibrary}/stages.go:10`],
  )

  const csharpLibrary = 'packages/extractors/sdk-dotnet/Demo'
  const csharpFiles = {
    [`${csharpLibrary}/Demo.csproj`]: '<Project Sdk="Microsoft.NET.Sdk" />',
    [`${csharpLibrary}/Demo.cs`]: [
      'public static class Demo',
      '{',
      '    public const string StageTables = "tables";',
      '    public const string StageColumns = "columns";',
      '    public const string StageKeys = "keys";',
      '    public static Stage<DemoContext> Tables { get; } = new(StageTables, context => { });',
      '    public static Stage<DemoContext> Columns(string prefix) { return new(StageColumns, context => context.Keep(prefix)); }',
      '    public static Stage<DemoContext> Keys => new("StageKeys", context => { });',
      '    public static string Prefix(Request request) => request.Inputs["prefix"]?.ToString();',
      '}',
    ].join('\n'),
    [`${csharpLibrary}/DemoOptions.cs`]: 'public static class DemoOptions { public static string Of(Request r) => r.Inputs["x"]; }',
  }
  const csharp = stageFindings(repository(csharpFiles), csharpLibrary)
  assert.deepEqual(csharp.factories, ['StageKeys has no exported factory: add a public function that returns the stage (decision 0019)'])
  assert.deepEqual(
    csharp.options.map(problem => problem.split(' reads')[0]),
    [`${csharpLibrary}/Demo.cs:9`],
  )
})

test('the pending lists are a ratchet: a new violation fails, and a listed library that follows a rule must leave', () => {
  const lib = `${crate}/src/lib.rs`
  const violating = repository({
    ...rustFiles,
    [lib]: rustFiles[lib].replace('    run(defaults(&options))', '    let _ = &cx.definition()["inputs"];\n    run(defaults(&options))'),
  })
  // Unlisted, the violation fails; listed, it passes.
  assert.equal(stagesProblems(violating, declared, pendingNone).length, 1)
  assert.deepEqual(stagesProblems(violating, declared, {factories: [], options: [crate]}), [])
  // Listed but following the rule: remove it.
  assert.deepEqual(stagesProblems(repository(rustFiles), declared, {factories: [crate], options: []}), [
    `${stagesFile}: ${crate} now follows (e) a factory per stage; remove it from factories, which only shrinks`,
  ])
  // Added since the base revision, listed twice, or not a built-in's library.
  const added = stagesProblems(violating, declared, {factories: [], options: [crate]}, pendingNone)
  assert.deepEqual(added, [
    `${stagesFile}: ${crate} was added to options; the list only shrinks, so new code follows .decisions/0019-extractors-are-stage-pipelines.md`,
  ])
  const stale = stagesProblems(violating, declared, {factories: ['packages/extractors/gone'], options: [crate, crate]})
  assert.ok(
    stale.includes(`${stagesFile}: packages/extractors/gone is not an extractor built-in's library; remove it from factories`),
    stale.join('\n'),
  )
  assert.ok(stale.includes(`${stagesFile}: ${crate} is listed twice under options`), stale.join('\n'))
  assert.deepEqual(stagesProblems(violating, declared, {factories: []}), [
    `${stagesFile}: expected options, a list of libraries`,
    `${crate}: ${stageFindings(violating, crate).options[0]}`,
  ])
  // A renderer's library isn't read: only extractors compose stages.
  assert.deepEqual(stagesProblems(violating, {'renderers/tables': {library: [crate]}}, pendingNone), [])
})

test('check applies the stage rules when given the pending lists, and its base', () => {
  const lib = `${crate}/src/lib.rs`
  const files = {
    ...rustFiles,
    [lib]: rustFiles[lib].replace('    run(defaults(&options))', '    let _ = &cx.definition()["inputs"];\n    run(defaults(&options))'),
  }
  const run = options =>
    check({
      builtIns: ['extractors/tables'],
      registry: {parts: declared, pending: []},
      repo: repository(files),
      context: {},
      ...options,
    }).filter(problem => problem.includes('decision 0019') || problem.includes(stagesFile))
  assert.deepEqual(run({}), [])
  assert.equal(run({stages: pendingNone}).length, 1)
  assert.deepEqual(run({stages: {factories: [], options: [crate]}, baseStages: {factories: [], options: [crate]}}), [])
})

/** The Rust library, its stages in `modules` (path under `src/` to text) and `lib` its crate root's declarations. */
const rustLibrary = (lib, modules) => ({
  ...manifest,
  [`${crate}/src/lib.rs`]: `//! Tables.\n${lib}\n`,
  ...Object.fromEntries(Object.entries(modules).map(([path, text]) => [`${crate}/src/${path}`, text])),
})
const tablesStage = [
  'pub const STAGE_TABLES: &str = "tables/tables";',
  'pub fn tables() -> Stage {',
  '    Stage::new(STAGE_TABLES, |state| Ok(()))',
  '}',
].join('\n')

test('a Rust factory counts only if lib.rs reaches it: through pub mods, or a pub use naming it, its module or a glob', () => {
  const factories = files => stageFindings(repository(files), crate).factories
  const missing = ['STAGE_TABLES has no exported factory: add a public function that returns the stage (decision 0019)']
  const reached = {
    named: rustLibrary('mod pipeline;\npub use pipeline::{STAGE_TABLES, tables};', {'pipeline.rs': tablesStage}),
    renamed: rustLibrary('mod pipeline;\npub use self::pipeline::{STAGE_TABLES, tables as make_tables};', {'pipeline.rs': tablesStage}),
    glob: rustLibrary('mod pipeline;\npub use pipeline::*;', {'pipeline.rs': tablesStage}),
    'pub mod': rustLibrary('pub mod pipeline;', {'pipeline.rs': tablesStage}),
    'pub mod chain': rustLibrary('pub mod outer;', {'outer.rs': 'pub mod pipeline;', 'outer/pipeline.rs': tablesStage}),
    'its module': rustLibrary('mod outer;\npub use outer::pipeline;', {'outer.rs': 'pub mod pipeline;', 'outer/pipeline.rs': tablesStage}),
    'a public module re-exports it': rustLibrary('mod pipeline;\npub mod api;\npub use pipeline::STAGE_TABLES;', {
      'pipeline.rs': tablesStage,
      'api.rs': 'pub use crate::pipeline::tables;',
    }),
    'inline pub mod': rustLibrary(`pub mod pipeline {\n${tablesStage}\n}`, {}),
  }
  for (const [name, files] of Object.entries(reached)) assert.deepEqual(factories(files), [], name)
  const unreached = {
    'only its name': rustLibrary('mod pipeline;\npub use pipeline::STAGE_TABLES;', {'pipeline.rs': tablesStage}),
    'a private link in the chain': rustLibrary('pub mod outer;\npub use outer::pipeline::STAGE_TABLES;', {
      'outer.rs': 'mod pipeline;',
      'outer/pipeline.rs': tablesStage,
    }),
    'a crate-private use': rustLibrary('mod pipeline;\npub use pipeline::STAGE_TABLES;\npub(crate) use pipeline::tables;', {
      'pipeline.rs': tablesStage,
    }),
    'a private module re-exports it': rustLibrary('mod pipeline;\nmod api;\npub use pipeline::STAGE_TABLES;', {
      'pipeline.rs': tablesStage,
      'api.rs': 'pub use crate::pipeline::tables;',
    }),
    'inline private mod': rustLibrary(`mod pipeline {\n${tablesStage}\n}\npub use pipeline::STAGE_TABLES;`, {}),
  }
  for (const [name, files] of Object.entries(unreached)) assert.deepEqual(factories(files), missing, name)
})

const demo = 'packages/sdk/src/extractors/demo'

test('a TypeScript library is read through its subdirectories, but not its tests or node_modules', () => {
  const files = {
    ...scriptFiles,
    [`${demo}/stages/tables.ts`]:
      "export const NESTED = stageNames('demo', {ROWS: 'rows'})\nexport const rows = (request: Request) => request.inputs.rows",
    [`${demo}/stages/tables.test.ts`]: 'const x = request.inputs',
    [`${demo}/node_modules/dep/index.ts`]: 'const x = request.inputs',
    [`${demo}.ts`]: `${scriptFiles[`${demo}.ts`]}\nexport * from './demo/stages/tables.ts'`,
  }
  const findings = stageFindings(repository(files), sdkLibrary)
  assert.deepEqual(findings.factories, [
    'NESTED.ROWS has no exported factory: add a public function that returns the stage (decision 0019)',
  ])
  assert.deepEqual(
    findings.options.map(problem => problem.split(' reads')[0]),
    [`${demo}/stages/tables.ts:2`],
  )
})

test('a TypeScript factory counts only if the public entry exports it, through export-from and export * chains', () => {
  const columnsMissing = ['DEMO.COLUMNS has no exported factory: add a public function that returns the stage (decision 0019)']
  const entry = text => stageFindings(repository({...scriptFiles, [`${demo}.ts`]: text}), sdkLibrary).factories
  assert.deepEqual(entry("export {DEMO, tables, defaults} from './demo/pipeline.ts'"), columnsMissing)
  assert.deepEqual(entry("export {DEMO, tables, columns as makeColumns} from './demo/pipeline.ts'"), [])
  assert.deepEqual(entry("import {DEMO, tables, columns} from './demo/pipeline.ts'\nexport {DEMO, tables, columns}"), [])
  const chained = {
    ...scriptFiles,
    [`${demo}.ts`]: "export * from './demo/library.ts'",
    [`${demo}/library.ts`]: "export {DEMO, tables} from './pipeline.ts'\nexport * from './more.ts'",
    [`${demo}/more.ts`]: "export {columns} from './pipeline.ts'",
  }
  assert.deepEqual(stageFindings(repository(chained), sdkLibrary).factories, [])
  const unexported = {...chained, [`${demo}/more.ts`]: "import {columns} from './pipeline.ts'\nexport const other = columns"}
  assert.deepEqual(stageFindings(repository(unexported), sdkLibrary).factories, columnsMissing)
})

test('an entry declaration (run) may read the inputs; the rest of its file may not', () => {
  const entry = [
    "export * from './demo/pipeline.ts'",
    'export async function run(compose = defaults) {',
    '  const request = readRequest()',
    '  if (request.inputs.tsconfig) return',
    '}',
    'function prefix(request: Request) {',
    '  return request.inputs.prefix',
    '}',
  ].join('\n')
  const script = stageFindings(repository({...scriptFiles, [`${demo}.ts`]: entry}), sdkLibrary)
  assert.deepEqual(
    script.options.map(problem => problem.split(' reads')[0]),
    [`${demo}.ts:7`],
  )
  // A main.ts file is no exception beyond its run.
  const helper = stageFindings(
    repository({...scriptFiles, [`${demo}/main.ts`]: 'export const prefix = (r: Request) => r.inputs.prefix'}),
    sdkLibrary,
  )
  assert.deepEqual(
    helper.options.map(problem => problem.split(' reads')[0]),
    [`${demo}/main.ts:1`],
  )

  const rust = rustLibrary(
    [
      'pub mod pipeline;',
      'pub fn run(compose: impl FnOnce(&Options) -> Pipeline) -> ExitCode {',
      '    let given = &cx.definition()["inputs"];',
      '}',
      'pub fn helper(cx: &Context) { let _ = &cx.definition()["inputs"]; }',
      'impl Mapper {',
      '    pub fn run(&self, cx: &Context) { let _ = &cx.definition()["inputs"]; }',
      '}',
    ].join('\n'),
    {'pipeline.rs': tablesStage},
  )
  // Only the module's `run` is the entry: a method of that name is checked like any other code.
  assert.deepEqual(
    stageFindings(repository(rust), crate).options.map(problem => problem.split(' reads')[0]),
    [`${crate}/src/lib.rs:6`, `${crate}/src/lib.rs:8`],
  )

  const goLibrary = 'packages/extractors/sdk-go/demo'
  const go = {
    [`${goLibrary}/extract.go`]: [
      'package demo',
      'func Run(compose func(Options) Pipeline) {',
      '\t_ = request.DecodeInputs(&in)',
      '}',
      'func helper(request *extractor.Request) { _ = request.DecodeInputs(&in) }',
    ].join('\n'),
  }
  assert.deepEqual(
    stageFindings(repository(go), goLibrary).options.map(problem => problem.split(' reads')[0]),
    [`${goLibrary}/extract.go:5`],
  )

  const csharpLibrary = 'packages/extractors/sdk-dotnet/Demo'
  const csharp = {
    [`${csharpLibrary}/Demo.csproj`]: '<Project Sdk="Microsoft.NET.Sdk" />',
    [`${csharpLibrary}/Demo.cs`]: [
      'public static class Demo',
      '{',
      '    public static int Run(Pipeline<DemoContext>? stages = null) =>',
      '        Run(request.Inputs);',
      '    public static string Prefix(Request request) => request.Inputs["prefix"]?.ToString();',
      '}',
    ].join('\n'),
  }
  assert.deepEqual(
    stageFindings(repository(csharp), csharpLibrary).options.map(problem => problem.split(' reads')[0]),
    [`${csharpLibrary}/Demo.cs:5`],
  )
})
