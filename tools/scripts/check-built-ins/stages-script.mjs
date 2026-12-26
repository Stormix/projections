// The stage rules' TypeScript reader (see stages.mjs): an SDK extractor library's stage names and the factories that
// build them, those its public entry exports (stages-script-exports.mjs), and where it reads the definition's inputs.
import {inType, ts} from '../test-evidence.mjs'
import {npmSdk} from './names.mjs'
import {scriptExports, scriptLibraryFiles, sdkSources} from './stages-script-exports.mjs'
import {optionsModule} from './stages-text.mjs'

export {scriptEntry, scriptLibraryFiles} from './stages-script-exports.mjs'

/** The SDK's extractor libraries, `@githubnext/projections-sdk/extractors/<id>`: the ones the stage rules read. */
const extractorLibrary = `${npmSdk}/extractors/`

/** The entry declaration, which runs a composition as an extractor and may read the inputs: an exported `run`. */
const entry = 'run'

const nodes = (root, visit) => {
  const walk = node => {
    visit(node)
    ts.forEachChild(node, walk)
  }
  walk(root)
}

const hasExport = node => (ts.getModifiers?.(node) ?? []).some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)

/** The stage-name objects a statement declares, `stageNames(prefix, {KEY: 'name', …})`: `{name, keys}`. */
function stageNames(statement) {
  if (!ts.isVariableStatement(statement)) return []
  return statement.declarationList.declarations.flatMap(declaration => {
    const call = declaration.initializer
    const object =
      call && ts.isCallExpression(call) && ts.isIdentifier(call.expression) && call.expression.text === 'stageNames' && call.arguments[1]
    if (!object || !ts.isObjectLiteralExpression(object) || !ts.isIdentifier(declaration.name)) return []
    return [{name: declaration.name.text, keys: object.properties.filter(ts.isPropertyAssignment).map(property => property.name.getText())}]
  })
}

/** Whether a return type names a stage: its type's name is or ends with `Stage` (`Stage<Analysis>`, `EffectStage`). */
const stageType = type => Boolean(type) && ts.isTypeReferenceNode(type) && /Stage$/u.test(type.typeName.getText())

/** The functions a statement declares, `function f(…)` or `const f = (…) =>`: `{name, node, body, type}`. */
function functions(statement) {
  if (ts.isFunctionDeclaration(statement) && statement.name && statement.body) {
    return [{name: statement.name.text, node: statement, body: statement.body, type: statement.type}]
  }
  if (!ts.isVariableStatement(statement)) return []
  return statement.declarationList.declarations
    .filter(item => ts.isIdentifier(item.name) && item.initializer)
    .filter(item => ts.isArrowFunction(item.initializer) || ts.isFunctionExpression(item.initializer))
    .map(item => ({name: item.name.text, node: statement, body: item.initializer.body, type: item.initializer.type}))
}

/** Whether a node reads the inputs: `x.inputs`, `x['inputs']`, the SDK's `inputs(context)` or a `{inputs}` binding. */
function readsInputs(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text === 'inputs' && !inType(node)
  if (ts.isElementAccessExpression(node)) {
    return ts.isStringLiteralLike(node.argumentExpression) && node.argumentExpression.text === 'inputs'
  }
  if (ts.isCallExpression(node)) return ts.isIdentifier(node.expression) && node.expression.text === 'inputs'
  if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) return (node.propertyName ?? node.name).getText() === 'inputs'
  return false
}

/** The stage facts of a TypeScript library (see stages.mjs), or undefined for a library the rules don't read. */
export function scriptStages(repo, library) {
  if (!library.startsWith(extractorLibrary)) return undefined
  const parsed = new Map()
  const parse = file => {
    if (!parsed.has(file)) {
      const text = repo.read(file)
      parsed.set(file, text === undefined ? undefined : ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true))
    }
    return parsed.get(file)
  }
  const files = scriptLibraryFiles(repo, library)
  const exported = new Set(scriptExports(repo, parse)(files[0] ?? '').values())
  const reached = (file, name) => exported.has(`${file}#${name}`)
  const names = []
  const built = new Set()
  const reads = []
  for (const file of files) {
    const source = parse(file)
    const entries = []
    for (const statement of source.statements) {
      for (const {name, keys} of stageNames(statement)) if (reached(file, name)) names.push(...keys.map(key => `${name}.${key}`))
      for (const {name, node, body, type} of functions(statement)) {
        if (name === entry && (hasExport(node) || reached(file, name))) entries.push(node)
        if (!stageType(type) || !reached(file, name)) continue
        nodes(body, inner => {
          if (ts.isPropertyAccessExpression(inner)) built.add(inner.getText().replaceAll(/\s/gu, ''))
        })
      }
    }
    if (optionsModule(file.slice(sdkSources.length + 1), 'ts')) continue
    nodes(source, node => {
      if (!readsInputs(node) || entries.some(declaration => node.pos >= declaration.pos && node.end <= declaration.end)) return
      const {line} = source.getLineAndCharacterOfPosition(node.getStart(source))
      reads.push({file, line: line + 1, text: node.getText(source).split('\n')[0]})
    })
  }
  return {names, built, reads}
}
