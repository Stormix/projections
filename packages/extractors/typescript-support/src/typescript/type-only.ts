import ts from 'typescript'

interface WalkResult {
  readonly typeOnly: boolean
  readonly matched: boolean
}

const RUNTIME: WalkResult = {typeOnly: false, matched: false}
const TYPE_ONLY_MATCH: WalkResult = {typeOnly: true, matched: true}
const VISITED: WalkResult = {typeOnly: true, matched: false}

/** `(module, name)` pairs already reached during the current walk. */
type Visited = Map<ts.Symbol, Set<string>>

/** Statements directly inside a module symbol's source files or ambient module blocks. */
function moduleStatements(module: ts.Symbol): readonly ts.Statement[] {
  const statements: ts.Statement[] = []
  for (const declaration of module.declarations ?? []) {
    if (ts.isSourceFile(declaration)) {
      statements.push(...declaration.statements)
    } else if (ts.isModuleDeclaration(declaration) && declaration.body && ts.isModuleBlock(declaration.body)) {
      statements.push(...declaration.body.statements)
    }
  }
  return statements
}

/** Combines every declaration's walk result: runtime if any is runtime, otherwise tracks whether a type boundary matched. */
function allTypeOnly(declarations: readonly ts.Declaration[], check: (declaration: ts.Declaration) => WalkResult): WalkResult {
  if (declarations.length === 0) return RUNTIME
  let matched = false
  for (const declaration of declarations) {
    const result = check(declaration)
    if (!result.typeOnly) return RUNTIME
    if (result.matched) matched = true
  }
  return {typeOnly: true, matched}
}

/** Whether a local import declaration reaches its target only through a type-only import or re-export. */
function isTypeOnlyImport(checker: ts.TypeChecker, declaration: ts.Declaration, visited: Visited): WalkResult {
  if (ts.isImportSpecifier(declaration) || ts.isImportClause(declaration)) {
    if (ts.isTypeOnlyImportDeclaration(declaration)) return TYPE_ONLY_MATCH
    const importDeclaration = ts.isImportSpecifier(declaration) ? declaration.parent.parent.parent : declaration.parent
    const targetModule = checker.getSymbolAtLocation(importDeclaration.moduleSpecifier)
    if (!targetModule) return RUNTIME
    const exportedName = ts.isImportSpecifier(declaration) ? (declaration.propertyName ?? declaration.name).text : 'default'
    return isTypeOnlyExportWalk(checker, targetModule, exportedName, visited)
  }
  if (ts.isNamespaceImport(declaration) && ts.isTypeOnlyImportDeclaration(declaration)) return TYPE_ONLY_MATCH
  return RUNTIME
}

/** Whether one direct export declaration of `name` exposes it only as a type. */
function isTypeOnlyDirectDeclaration(checker: ts.TypeChecker, declaration: ts.Declaration, visited: Visited): WalkResult {
  if (ts.isExportSpecifier(declaration)) {
    if (ts.isTypeOnlyExportDeclaration(declaration)) return TYPE_ONLY_MATCH
    const exportDeclaration = declaration.parent.parent
    if (exportDeclaration.moduleSpecifier) {
      const targetModule = checker.getSymbolAtLocation(exportDeclaration.moduleSpecifier)
      if (!targetModule) return RUNTIME
      const exportedName = (declaration.propertyName ?? declaration.name).text
      return isTypeOnlyExportWalk(checker, targetModule, exportedName, visited)
    }
    const local = checker.getExportSpecifierLocalTargetSymbol(declaration)
    return allTypeOnly(local?.declarations ?? [], item => isTypeOnlyImport(checker, item, visited))
  }
  if (ts.isNamespaceExport(declaration)) {
    return ts.isTypeOnlyExportDeclaration(declaration) ? TYPE_ONLY_MATCH : RUNTIME
  }
  if (ts.isExportAssignment(declaration) && ts.isIdentifier(declaration.expression)) {
    const local = checker.getSymbolAtLocation(declaration.expression)
    return allTypeOnly(local?.declarations ?? [], item => isTypeOnlyImport(checker, item, visited))
  }
  return RUNTIME
}

function isTypeOnlyExportWalk(checker: ts.TypeChecker, module: ts.Symbol, name: string, visited: Visited): WalkResult {
  const seen = visited.get(module)
  if (seen?.has(name)) return VISITED
  if (seen) {
    seen.add(name)
  } else {
    visited.set(module, new Set([name]))
  }
  const direct = module.exports?.get(ts.escapeLeadingUnderscores(name))
  if (direct) {
    return allTypeOnly(direct.declarations ?? [], item => isTypeOnlyDirectDeclaration(checker, item, visited))
  }
  let hasStarMatch = false
  let matched = false
  for (const statement of moduleStatements(module)) {
    if (!ts.isExportDeclaration(statement) || statement.exportClause || !statement.moduleSpecifier) continue
    const targetModule = checker.getSymbolAtLocation(statement.moduleSpecifier)
    if (!targetModule) continue
    if (!checker.getExportsOfModule(targetModule).some(exported => exported.name === name)) continue
    hasStarMatch = true
    if (statement.isTypeOnly) {
      matched = true
      continue
    }
    const result = isTypeOnlyExportWalk(checker, targetModule, name, visited)
    if (!result.typeOnly) return RUNTIME
    if (result.matched) matched = true
  }
  if (!hasStarMatch) return RUNTIME
  return {typeOnly: true, matched}
}

/**
 * Whether `symbol` has a runtime value surface that `export type` changes (a class, function, variable, enum, value
 * namespace, or an interface or type alias merged with one). Pure interfaces, pure type aliases, and namespaces of
 * types alone have the same surface either way.
 */
export function hasRuntimeSurface(symbol: ts.Symbol | undefined): boolean {
  return Boolean(symbol && symbol.flags & ts.SymbolFlags.Value)
}

/**
 * Whether `module` exports `name` only as a type (through `export type`, `export { type ... }`, `export type *`,
 * `import type`, or a chain of re-exports through one), omitting its runtime value binding.
 */
export function isTypeOnlyExport(checker: ts.TypeChecker, module: ts.Symbol, name: string): boolean {
  const result = isTypeOnlyExportWalk(checker, module, name, new Map())
  return result.typeOnly && result.matched
}
