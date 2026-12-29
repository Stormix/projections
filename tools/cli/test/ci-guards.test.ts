import assert from 'node:assert/strict'
import {fileURLToPath} from 'node:url'
import test from 'node:test'
import {editsGuarded, guardedLines, guardedModules} from '../src/lib/ci-guards.ts'
import {changedText, differingLines, hunkLines} from '../src/lib/ci-lines.ts'
import {repoFacts} from '../src/lib/ci-facts.ts'
import {ciPlan} from '../src/lib/ci-plan.ts'
import {loadCiRules} from '../src/lib/ci-rules.ts'
import {present} from '../src/lib/guards.ts'
import {readText} from '../src/lib/repo.ts'

const root = fileURLToPath(new URL('../../../', import.meta.url))
const facts = repoFacts(root)
const rules = loadCiRules(root)

/** A real file with one line edited, as a change: its versions and Git's `-U0` hunk for the line. */
function edit(path: string, line: number) {
  const before = present(readText(root, path), path)
  const lines = before.split('\n')
  lines[line - 1] = `${lines[line - 1]} // edited`
  const after = lines.join('\n')
  const diff = `diff --git a/${path} b/${path}\n@@ -${line} +${line} @@\n-${before.split('\n')[line - 1]}\n+${lines[line - 1]}\n`
  return {before: () => before, after: () => after, diff: () => diff}
}

const plan = (path: string, line: number) => ciPlan(facts, rules, {paths: [path], contents: edit(path, line)})

test("an edit deep inside code guarded for one OS runs the platforms, though Git's hunk shows no guard", () => {
  // Review of #1599: each edited line is far from its guard. windows.rs is `#![cfg(windows)]` (line 4); footprint.rs's
  // line 37 is inside its `#[cfg(windows)]` function; io.rs's line 179 inside its `#[cfg(windows)] mod`.
  for (const [path, line] of [
    ['packages/cli/tests/windows.rs', 32],
    ['packages/cli/src/footprint.rs', 37],
    ['packages/cli/src/artifact/io.rs', 179],
  ] as const) {
    const planned = plan(path, line)
    assert.ok(planned.platforms.length > 0, `${path}:${line}`)
    assert.equal(planned.jobs.windows, true, `${path}:${line}`)
  }
})

test('an edit outside every OS guard of a file that has some runs neither macOS nor Windows', () => {
  // python.rs guards a few lines near its end and tests cfg!(windows) on its `SEPARATOR` line; line 30 is none of them.
  // checks.spec.ts reads process.platform on line 82 alone.
  for (const [path, line] of [
    ['packages/cli/src/python.rs', 30],
    ['packages/cli/src/artifact/io.rs', 20],
    ['packages/renderers/harness/browser/checks.spec.ts', 200],
  ] as const) {
    assert.deepEqual(plan(path, line).platforms, [], `${path}:${line}`)
  }
  // Found by its text, so an edit above it doesn't move what this checks.
  const separator = (readText(root, 'packages/cli/src/python.rs') ?? '').split('\n').findIndex(text => text.includes('cfg!(windows)')) + 1
  assert.ok(separator > 0, 'python.rs tests cfg!(windows)')
  assert.ok(plan('packages/cli/src/python.rs', separator).platforms.length > 0)
})

test('a guard spans its whole item: a multi-line attribute, a same-line item, a block, and a whole file', () => {
  const rust = [
    '#[cfg(any(', //  1
    '    target_os = "linux",', //  2
    '    target_os = "macos"', //  3
    '))]', //  4
    'const A: i32 = 1;', //  5
    'fn shared() {}', //  6
    '#[cfg(windows)] fn b() {', //  7
    '    let s = "}";', //  8
    '}', //  9
    '#[cfg(test)]', // 10
    'mod tests {}', // 11
    '#[cfg(feature = "unix-sockets")]', // 12
    'fn c() {}', // 13
  ].join('\n')
  assert.deepEqual(guardedLines(rust), [
    {from: 1, to: 5},
    {from: 7, to: 9},
  ])
  assert.deepEqual(guardedLines('//! A file\n#![cfg(unix)]\nfn a() {}\n'), [{from: 1, to: 4}])
  assert.deepEqual(guardedLines('//go:build windows\n\npackage extractor\n'), [{from: 1, to: 4}])
  assert.deepEqual(guardedLines('//go:build integration\n\npackage extractor\n'), [])
  assert.ok(editsGuarded(edit('packages/cli/src/view/handover.rs', 153), 'packages/cli/src/view/handover.rs'))
})

test("changed lines come from Git's -U0 hunks, or one region without them", () => {
  assert.deepEqual(hunkLines('@@ -3,2 +3 @@\n@@ -10,0 +9,2 @@\n@@ -20 +20,0 @@\n'), {
    before: [
      {from: 3, to: 4},
      {from: 20, to: 20},
    ],
    after: [
      {from: 3, to: 3},
      {from: 9, to: 10},
      {from: 20, to: 20},
    ],
  })
  assert.deepEqual(differingLines('a\nb\nc\nd', 'a\nB\nC\nd'), {before: [{from: 2, to: 3}], after: [{from: 2, to: 3}]})
  assert.deepEqual(differingLines('a\nb', 'a\nb'), {before: [], after: []})
  // What `contains` reads: the changed lines with three around them, not the rest of the file.
  const lines = Array.from({length: 20}, (_, index) => `line ${index + 1}`)
  const changed = lines.map((line, index) => (index === 9 ? 'changed' : line))
  const text = present(changedText({before: () => lines.join('\n'), after: () => changed.join('\n')}, 'x'), 'text')
  assert.ok(text.includes('line 7') && text.includes('changed') && text.includes('line 13'))
  assert.ok(!text.includes('line 6\n') && !text.includes('line 14'))
})

test('a module an OS guard declares out of line is guarded whole, from the file that declares it', () => {
  // browser/mod.rs declares `#[cfg(unix)] mod unix;`; nothing in browser/unix.rs says it's Unix-only.
  assert.ok(plan('packages/cli/src/browser/unix.rs', 54).platforms.length > 0)
  assert.deepEqual(guardedModules('src/browser/mod.rs', '#[cfg(unix)]\nmod unix;\nmod shared;\n'), [
    'src/browser/unix.rs',
    'src/browser/unix/**',
  ])
  assert.deepEqual(guardedModules('src/view.rs', '#[cfg(windows)]\npub(crate) mod pipes;\n'), ['src/view/pipes.rs', 'src/view/pipes/**'])
  assert.deepEqual(guardedModules('tests/native.rs', '#[cfg(unix)]\nmod helpers;\n'), ['tests/helpers.rs', 'tests/helpers/**'])
  // A `#[path]` module and a whole-file guard's modules are shared with other crates: not followed.
  assert.deepEqual(guardedModules('tests/native.rs', '#[cfg(unix)]\n#[path = "../src/x.rs"]\nmod x;\n'), [])
  assert.deepEqual(guardedModules('tests/windows.rs', '#![cfg(windows)]\nmod support;\n'), [])
})

test("a semicolon inside an item's signature doesn't end its guard", () => {
  const rust = ['#[cfg(unix)]', 'fn slow(revisions: [bool; 7]) -> Vec<(u8, u8)> {', '    let x = 1;', '    x', '}', 'fn after() {}'].join(
    '\n',
  )
  assert.deepEqual(guardedLines(rust), [{from: 1, to: 5}])
  // authoring.rs's Unix-only timing_out_repository(slow: [bool; 7]), edited in its body.
  assert.ok(plan('packages/cli/tests/authoring.rs', 2966).platforms.length > 0)
})

test('a guard reads on past a block an expression carries on, and stops at the end of what it guards', () => {
  // Measured against tree-sitter: the scanner ended these two early, at their first block.
  assert.ok(plan('packages/cli/src/browser/session.rs', 144).platforms.length > 0, '`let … = if … { … } else { None };`')
  const registry = 'packages/cli/src/view/registry.rs'
  const guarded = (readText(root, registry) ?? '').split('\n').findIndex(text => text.includes('if unsafe {')) + 1
  assert.ok(guarded > 0 && plan(registry, guarded).platforms.length > 0, '`if unsafe { … } != 0 { … }`')
  const rust = [
    'fn main() {', //  1
    '    #[cfg(unix)]', //  2
    '    let pipes = if a {', //  3
    '        Some(1)', //  4
    '    } else {', //  5
    '        None', //  6
    '    };', //  7
    '    #[cfg(unix)]', //  8
    '    {', //  9
    '        b();', // 10
    '    }', // 11
    '    c();', // 12
    '}', // 13
  ].join('\n')
  assert.deepEqual(guardedLines(rust), [
    {from: 2, to: 7},
    {from: 8, to: 11},
  ])
})

test('a guarded field, variant, match arm or element ends at its comma or the bracket closing around it', () => {
  const rust = [
    'struct Signals {', //  1
    '    #[cfg(unix)]', //  2
    '    hangup: HashMap<u8,', //  3
    '        u8>,', //  4
    '    other: u8,', //  5
    '}', //  6
    'fn f(x: u8) -> u8 {', //  7
    '    match x {', //  8
    '        #[cfg(windows)]', //  9
    '        1 => {', // 10
    '            2', // 11
    '        }', // 12
    '        _ => vec![', // 13
    '            #[cfg(unix)]', // 14
    '            a(b,', // 15
    '              c)', // 16
    '        ],', // 17
    '    }', // 18
    '}', // 19
  ].join('\n')
  assert.deepEqual(guardedLines(rust), [
    {from: 2, to: 4},
    {from: 9, to: 12},
    {from: 14, to: 16},
  ])
})

test("strings, raw strings, comments and character literals don't hide or invent a guard's brackets", () => {
  const rust = [
    '#[cfg(unix)]', //  1
    'fn f() {', //  2
    '    let s = "a } \\', //  3: a string continued on the next line
    '        b {";', //  4
    '    let r = r#"a "} {"#; let p = r"\\?\\";', //  5: raw strings, with and without hashes, have no escapes
    "    let c = '\"'; let d = '}'; let e: &'static str = \"\";", //  6
    '    /* } /* nested } */ { */', //  7
    '}', //  8
    'fn after() {}', //  9
  ].join('\n')
  assert.deepEqual(guardedLines(rust), [{from: 1, to: 8}])
  // A raw string ending in a backslash (cleanup.rs's `r"\\?\\"`) closes at its quote: read as an escape, it ran on.
  assert.deepEqual(guardedLines(['#[cfg(windows)]', 'fn f() {', '    let p = r"\\";', '}', 'fn after() { let q = "x"; }'].join('\n')), [
    {from: 1, to: 4},
  ])
  // diagnostics.rs's helper script, a string over two lines, ran one line past its function.
  const path = 'packages/extractors/sdk/tests/diagnostics.rs'
  const text = present(readText(root, path), path)
  assert.equal(guardedLines(text)[0]?.to, text.split('\n').indexOf('}') + 1)
})

test('turbofish and nested generics, blocks that follow blocks, arrows, literals, raw and tuple fields and long visibilities stay guarded', () => {
  const cases: [string, string[], number][] = [
    ['a turbofish over lines', ['fn f() {', '    #[cfg(unix)]', '    choose::<A,', '        B>();', '}'], 4],
    ['a block then the body', ['fn f() {', '    #[cfg(unix)]', '    if unsafe { ready() } {', '        go();', '    }', '}'], 5],
    ['a block then an index', ['fn f() {', '    #[cfg(unix)]', '    let value = { make() }', '        [index];', '}'], 4],
    ['an arrow in a field', ['struct S {', '    #[cfg(unix)]', '    callback: fn() ->', '        Result<u8, u8>,', '}'], 4],
    ['a final multi-line string', ['fn f() {', '    vec![', '        #[cfg(unix)]', '        "a', '        b"', '    ];', '}'], 5],
    ['a field named constructor', ['struct S {', '    #[cfg(unix)]', '    constructor: fn(', '        u8,', '    ),', '}'], 5],
    ['nested turbofish arguments', ['fn f() {', '    #[cfg(unix)]', '    choose::<Vec<A>,', '        B>();', '}'], 4],
    ['a raw field name', ['struct S {', '    #[cfg(unix)]', '    r#type: Result<u8,', '        u8>,', '}'], 4],
    ['a tuple field', ['struct S(', '    #[cfg(unix)]', '    Result<u8,', '        u8>,', ');'], 4],
    [
      'a long visibility',
      ['mod m {', '    #[cfg(unix)]', '    pub(in crate::outer) fn f<A,', '        B>() {', '        go();', '    }', '}'],
      6,
    ],
  ]
  for (const [name, lines, to] of cases) assert.equal(guardedLines(lines.join('\n'))[0]?.to, to, name)
})
