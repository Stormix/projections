// The export statements a program with `stripInternal` leaves out: an entry point's `/** @internal */ export { Foo }`,
// `export * as ns from …` or `export * from …` is no part of its declaration file, so what it alone exports isn't the
// package's API, however the declaration it reaches is marked (see `internal.ts`).
import type * as TypeScript from 'typescript'
import {entrySource} from '@githubnext/projections-typescript-support/api'
import type {Api, Export} from './api.ts'
import {strippedDeclaration, stripsInternal} from './internal.ts'

/**
 * Whether a program with `stripInternal` leaves `item` out of its entry point's declaration file by the statements
 * exporting it: a hop on the way to its declaration that only `@internal` named or namespace re-exports make, or, for a name the entry
 * point gets from `export * from …` alone, every such statement of the entry point that exports it.
 */
export function strippedExport(api: Api, item: Export): boolean {
  const {checker, entry, name} = item
  if (!stripsInternal(api, checker)) return false
  const {source} = entrySource(api.analysis.project, entry)
  const ts = api.analysis.compiler
  const module = checker.getSymbolAtLocation(source)
  const alias = module && checker.getExportsOfModule(module).find(exported => exported.name === name)
  if (!alias) return false
  if (!(alias.flags & ts.SymbolFlags.Alias)) {
    // A name the entry point declares itself is its own, whatever its stars export.
    const own = (alias.declarations ?? []).some(declaration => declaration.getSourceFile() === source)
    return !own && starsOnly(api, checker, source, name)
  }
  for (let step: TypeScript.Symbol | undefined = alias; step && step.flags & ts.SymbolFlags.Alias; step = immediate(checker, step)) {
    // A name another statement also exports, publicly, stays.
    const declarations = step.declarations ?? []
    if (declarations.length && declarations.every(declaration => internalStatement(api, checker, declaration))) return true
  }
  return false
}

/** The symbol an alias names, one step on, or none. */
function immediate(checker: TypeScript.TypeChecker, alias: TypeScript.Symbol): TypeScript.Symbol | undefined {
  return checker.getImmediateAliasedSymbol(alias)
}

/**
 * Whether an alias's declaration is a specifier of, or is, an export, export assignment or import-equals statement that the project
 * emitting its file strips (`strippedDeclaration`).
 */
function internalStatement(api: Api, checker: TypeScript.TypeChecker, declaration: TypeScript.Declaration): boolean {
  const ts = api.analysis.compiler
  if (ts.isExportSpecifier(declaration)) return strippedDeclaration(api, checker, declaration.parent.parent)
  if (ts.isNamespaceExport(declaration)) return strippedDeclaration(api, checker, declaration.parent)
  // `export import Alias = Namespace.Value` and `export default local` are statements of their own.
  if (ts.isImportEqualsDeclaration(declaration) || ts.isExportAssignment(declaration)) {
    return strippedDeclaration(api, checker, declaration)
  }
  return false
}

/** Whether every `export * from …` of `source` that exports `name` is marked `@internal`, and there is one. */
function starsOnly(api: Api, checker: TypeScript.TypeChecker, source: TypeScript.SourceFile, name: string): boolean {
  const ts = api.analysis.compiler
  const stars = source.statements.filter(
    (statement): statement is TypeScript.ExportDeclaration =>
      ts.isExportDeclaration(statement) && statement.exportClause === undefined && statement.moduleSpecifier !== undefined,
  )
  const exporting = stars.filter(statement => {
    const target = statement.moduleSpecifier && checker.getSymbolAtLocation(statement.moduleSpecifier)
    return target !== undefined && checker.getExportsOfModule(target).some(exported => exported.name === name)
  })
  return exporting.length > 0 && exporting.every(statement => strippedDeclaration(api, checker, statement))
}

/**
 * The exports `api` reports now that weren't drawn: those that report a declaration only since the stripped exports
 * left (`before`, the kept exports as they were), and those sharing an ID the stripped ones `removed` were drawn under.
 */
export function newReporters(api: Api, before: readonly Export[], removed: ReadonlySet<string>): Export[] {
  return api.exports.filter((item, index) => {
    const reportsNow = !before[index]?.reported || removed.has(item.id)
    return reportsNow && item.reported && !api.has(item.id)
  })
}
