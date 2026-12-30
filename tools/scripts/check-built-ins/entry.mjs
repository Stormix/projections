// The second check: a built-in's entry, its own code, uses only public API, as its language's adapter (languages/)
// decides, and stays a composition.
import {adapterOfFile, librariesOf} from './languages/index.mjs'
import {codeLines} from './sources.mjs'
import {entryLineCeiling} from './names.mjs'

/** (b): problems with the built-in's entry, its own code. */
export function entryProblems(repo, declaration, context, name) {
  const problems = []
  // The built-in's own entry point is always one: the catalog crate's lib.rs, or the renderer's main module.
  const own = name?.startsWith('extractors/')
    ? [`packages/${name}/src/lib.rs`]
    : [`packages/${name}/src/main.ts`, `packages/${name}/src/main.tsx`]
  if (name && !own.some(file => declaration.entry.includes(file))) {
    problems.push(`its entry must include ${own.join(' or ')}, the code the catalog or the Inspector runs`)
  }
  for (const file of declaration.entry) {
    const source = repo.read(file)
    if (source === undefined) {
      problems.push(`${file} doesn't exist`)
      continue
    }
    const lines = codeLines(file, source)
    if (lines > entryLineCeiling) {
      problems.push(
        `${file} has ${lines} lines of code, more than the ${entryLineCeiling} a composition needs: move the rest to its library`,
      )
    }
    const adapter = adapterOfFile(file)
    if (adapter) {
      problems.push(...adapter.entryProblems(repo, file, source, declaration, context, librariesOf(repo, declaration, adapter)))
    } else {
      problems.push(
        `${file}: the check reads Go, Rust, C#, Java, Python, Elixir, PHP, TypeScript and JavaScript entries; teach it this language first`,
      )
    }
  }
  return problems
}

/** (c): problems with the conformance test, which composes a convention on top of the default composition. */
