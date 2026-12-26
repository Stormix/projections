// The built-ins check's stage rules, from decision 0019 (.decisions/0019-extractors-are-stage-pipelines.md): options
// reach a stage when it's created, never through the context while it runs. For each extractor built-in's library:
//
//   (e) every exported stage name has an exported factory that builds it: a public function returning a stage whose
//       body names that stage's name (Rust `pub fn tables(…) -> Stage` naming `STAGE_TABLES`; TypeScript
//       `export function tables(…): XStage` naming `PRISMA.TABLES`; Go `func Tables(…) Stage` naming `StageTables`;
//       C# a `public static Stage<…>` method or property naming `StageTables`). Exported means a custom extractor can
//       name it: in Rust through the crate root (`pub mod`s, or a `pub use` of it, its module or a glob), in TypeScript
//       through the library's public entry (`export … from` and `export *` chains);
//   (f) only its options module reads the definition's inputs: the module named `options` (`options.rs`, `options.ts`,
//       `options.go`, or `options/`; in C# `Options.cs` or `<Something>Options.cs`), and the library's entry
//       declaration, which runs a composition as an extractor (Rust `pub fn run`, TypeScript an exported `run`, Go
//       `func Run`, C# `public static … Run`, Java `run`, Python `def run`); the rest of the entry's file is checked.
//
// Each language's adapter reads its facts (`stages(repo, library)`: `{names, built, reads}`). Libraries that don't
// follow a rule yet are listed under it in .built-ins/stages-pending.json, a ratchet: a listed library that now follows
// the rule fails until it's removed, and a library can't be added (one not in the base revision's list is an addition).
import {adapterOfLibrary} from './languages/index.mjs'

export const stagesFile = '.built-ins/stages-pending.json'
export const stagesDecision = '.decisions/0019-extractors-are-stage-pipelines.md'

/** The two rules, by their key in the pending file, and what each problem says. */
export const stageRules = {
  factories: {
    label: '(e) a factory per stage',
    problem: name => `${name} has no exported factory: add a public function that returns the stage (decision 0019)`,
  },
  options: {
    label: '(f) inputs read only by the options module',
    problem: read =>
      `${read.file}:${read.line} reads the definition's inputs (\`${read.text}\`) outside the options module: parse them once in options, and pass each stage its typed part when it's created (decision 0019)`,
  },
}

/** The libraries of the extractor built-ins `declared` (name to declaration), each once, in order. */
export function extractorLibraries(declared) {
  const out = []
  for (const [name, declaration] of Object.entries(declared ?? {})) {
    if (!name.startsWith('extractors/') || !declaration?.library) continue
    for (const library of [declaration.library].flat()) if (!out.includes(library)) out.push(library)
  }
  return out
}

/** What breaks each rule in `library`, `{factories, options}` (each a list of problems), or undefined if no adapter reads it. */
export function stageFindings(repo, library) {
  const facts = adapterOfLibrary(repo, library)?.stages?.(repo, library)
  if (!facts) return undefined
  return {
    factories: [...new Set(facts.names)].filter(name => !facts.built.has(name)).map(stageRules.factories.problem),
    options: facts.reads.toSorted((a, b) => a.file.localeCompare(b.file) || a.line - b.line).map(stageRules.options.problem),
  }
}

/** Problems with the pending file itself: its shape, duplicates, stale entries and additions since `base`. */
function pendingProblems(pending, libraries, base) {
  const problems = []
  for (const rule of Object.keys(stageRules)) {
    const listed = pending[rule]
    if (!Array.isArray(listed)) {
      problems.push(`${stagesFile}: expected ${rule}, a list of libraries`)
      continue
    }
    const seen = new Set()
    for (const library of listed) {
      if (seen.has(library)) problems.push(`${stagesFile}: ${library} is listed twice under ${rule}`)
      seen.add(library)
      if (!libraries.includes(library)) {
        problems.push(`${stagesFile}: ${library} is not an extractor built-in's library; remove it from ${rule}`)
      }
      if (base && !(base[rule] ?? []).includes(library)) {
        problems.push(`${stagesFile}: ${library} was added to ${rule}; the list only shrinks, so new code follows ${stagesDecision}`)
      }
    }
  }
  return problems
}

/**
 * Every problem with the stage rules: each library's findings against `pending` (the pending file's lists), and the
 * ratchet against `base`, the base revision's lists (undefined when the base has none, so additions go unchecked).
 */
export function stagesProblems(repo, declared, pending, base) {
  const libraries = extractorLibraries(declared)
  const problems = pendingProblems(pending ?? {}, libraries, base)
  for (const library of libraries) {
    const findings = stageFindings(repo, library)
    if (!findings) continue
    for (const [rule, {label}] of Object.entries(stageRules)) {
      const listed = (pending?.[rule] ?? []).includes(library)
      if (findings[rule].length && !listed) problems.push(...findings[rule].map(problem => `${library}: ${problem}`))
      else if (!findings[rule].length && listed) {
        problems.push(`${stagesFile}: ${library} now follows ${label}; remove it from ${rule}, which only shrinks`)
      }
    }
  }
  return problems
}
