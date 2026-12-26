import path from 'node:path'
import type ts from 'typescript'
import {MAX_WARNINGS} from '../constants.js'
import {ExtractorError, type Diagnostic} from '../report.js'
import {unresolvedModule} from '../typescript/missing.js'
import {code, slash, type Project} from '../typescript/model.js'
import {attributed, located} from '../typescript/programs.js'

const effectModule = (module: string | undefined): boolean => module === 'effect' || Boolean(module?.startsWith('effect/'))

/** Fail when Effect's own declarations didn't resolve: nothing the extractor reads would be typed. */
export function requireEffect(project: Project): void {
  const missing = project.errors.find(error => effectModule(unresolvedModule(error)))
  if (!missing) return
  throw new ExtractorError(
    "effect-di could not resolve Effect's declarations",
    located(project.root, missing),
    "effect-di could not resolve Effect's declarations. Install the project's dependencies first.",
  )
}

/** Something whose services the compiler couldn't tell: a Layer with types that didn't resolve, or a provided value. */
export interface Unresolved {
  node: ts.Node
  /** What it is, as a sentence names it (``the Layer `DatabaseLive` ``). */
  subject: string
  /** The types that didn't resolve, as the compiler prints them. */
  types: string[]
}

/**
 * The first error TypeScript reported that explains `node`: one inside it (a missing import's name), else the first in
 * its file, which is where an import that didn't resolve or a name that isn't declared is reported.
 */
function relevantError(project: Project, node: ts.Node): ts.Diagnostic | undefined {
  const file = node.getSourceFile()
  const inFile = project.errors.filter(error => error.file?.fileName === file.fileName)
  const start = node.getStart(file)
  const inside = (error: ts.Diagnostic): boolean => error.start !== undefined && error.start >= start && error.start < node.end
  return inFile.find(inside) ?? inFile[0]
}

/**
 * A warning for each thing whose services are unknown, at the first error that explains it, else where it is written
 * (a type parameter only its callers resolve has no error). The extraction still holds everything that did resolve.
 */
export function unresolvedWarnings(project: Project, items: readonly Unresolved[]): Diagnostic[] {
  const seen = new Set<ts.Node>()
  const warnings: Diagnostic[] = []
  for (const item of items) {
    if (seen.has(item.node) || warnings.length === MAX_WARNINGS) continue
    seen.add(item.node)
    const what = item.types.length ? ` (${item.types.map(code).join(', ')})` : ''
    const summary = `The services of ${item.subject} didn't resolve${what}, so the graph leaves out what it provides or requires`
    const error = relevantError(project, item.node)
    if (error) {
      // TypeScript's message can quote the sources, and warnings may be shared: its code and place say which it is, and
      // the message goes to stderr, the run's log.
      const {code: errorCode, ...place} = attributed(project.root, error)
      warnings.push({...place, code: errorCode, message: `${summary}. TypeScript reported ${errorCode} here`})
      const {message} = located(project.root, error)
      process.stderr.write(`Warning: ${summary}. ${place.path ?? ''}:${place.line ?? ''}: ${errorCode}: ${message}\n`)
      continue
    }
    const file = item.node.getSourceFile()
    const position = file.getLineAndCharacterOfPosition(item.node.getStart(file))
    const source = slash(path.relative(project.root, file.fileName))
    warnings.push({
      message: `${summary}.`,
      path: source,
      line: position.line + 1,
      column: position.character + 1,
    })
  }
  return warnings
}
