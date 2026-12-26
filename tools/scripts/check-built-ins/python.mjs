// Python source read as text, for the built-ins check's Python adapter (languages/python.mjs), without an interpreter:
// code with its comments and string literals blanked, its imports, its functions and its packages.
import {escape} from './bodies.mjs'
import {normalize, parent} from './paths.mjs'
import {pythonCode} from './python-code.mjs'

export {pythonCode}

/** The Python SDK's module, `packages/cli/python/projections`: it and its public submodules are public API. */
export const pythonSdkModule = 'projections'

/** Whether a module's dotted name, or a path within a package, is private: one of its parts starts with `_`. */
export const pythonPrivate = name => name.split(/[./]/u).some(part => part.startsWith('_') && !/^__\w+__$/u.test(part))

/**
 * The imports of `source`, each statement's after a line's start, a `;` or a one-line suite's `:`: `{module, names, level}` for each, `module` the dotted module (`''` for `from . import x`),
 * `level` the leading dots of a relative import, `from` whether it is a `from … import`, and `names` what it binds:
 * `[{name, as}]`, `name` the module's own for `import a.b` (bound as `a`), else each imported name.
 */
export function pythonImports(source) {
  const code = pythonCode(source).replaceAll('\\\n', ' ')
  const imports = []
  for (const match of code.matchAll(/(?:^|[;:])[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(\([^)]*\)|[^\n;]+)/gmu)) {
    const [dots] = /^\.*/u.exec(match[1])
    const names = match[2]
      .replaceAll(/[()]/gu, ' ')
      .split(',')
      .map(part => part.trim())
      .filter(Boolean)
      .map(part => {
        const [name, alias] = part.split(/\s+as\s+/u)
        return {name: name.trim(), as: (alias ?? name).trim()}
      })
    imports.push({module: match[1].slice(dots.length), level: dots.length, names, from: true})
  }
  for (const match of code.matchAll(/(?:^|[;:])[ \t]*import[ \t]+([^\n;]+)/gmu)) {
    for (const part of match[1]
      .split(',')
      .map(item => item.trim())
      .filter(Boolean)) {
      const [module, alias] = part.split(/\s+as\s+/u).map(item => item.trim())
      imports.push({module, level: 0, names: [{name: module, as: alias ?? module.split('.')[0]}], from: false})
    }
  }
  return imports
}

/** The indentation of a line: its leading spaces and tabs. */
const indentOf = line => /^[ \t]*/u.exec(line)[0].length

/**
 * Each function `def` of `code` (blanked by `pythonCode`), at any depth: `{name, parameters, body, text, indent,
 * index}`, `body` the lines after its signature indented deeper than the `def`, `text` its signature and body.
 */
export function pythonFunctions(code) {
  const functions = []
  for (const match of code.matchAll(/^([ \t]*)(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(/gmu)) {
    const indent = match[1].length
    let depth = 0
    let at = match.index + match[0].length - 1
    for (; at < code.length; at++) {
      if ('([{'.includes(code[at])) depth++
      else if (')]}'.includes(code[at]) && --depth === 0) break
    }
    const parameters = code.slice(match.index + match[0].length, at)
    const colon = code.indexOf(':', at)
    let lineEnd = code.indexOf('\n', colon)
    if (lineEnd < 0) lineEnd = code.length
    // A one-line body (`def f(): return x`) is the rest of its line.
    let end = lineEnd
    if (!code.slice(colon + 1, lineEnd).trim()) {
      let next = lineEnd + 1
      while (next < code.length) {
        const stop = next + code.slice(next).split('\n', 1)[0].length
        const line = code.slice(next, stop)
        if (line.trim() && indentOf(line) <= indent) break
        end = stop
        next = stop + 1
      }
    }
    functions.push({
      name: match[2],
      parameters,
      body: code.slice(colon + 1, end),
      text: code.slice(match.index, end),
      indent,
      index: match.index,
    })
  }
  return functions
}

/** Whether a function declares `name` itself: a parameter, an assignment, a loop or `with` target, or an import (aliased or not). */
export function pythonShadows(text, name) {
  const at = escape(name)
  const signature = /\(([\s\S]*?)\)\s*(?:->[^:]*)?:/u.exec(text)?.[1] ?? ''
  if (new RegExp(`(?:^|[,(*\\s])${at}\\s*(?:[:=,]|$)`, 'u').test(signature.trim())) return true
  return [
    new RegExp(`^[ \\t]*${at}\\s*(?::[^=\\n]*)?=(?!=)`, 'mu'),
    new RegExp(`^[ \\t]*(?:\\w+\\s*,\\s*)*${at}(?:\\s*,\\s*\\w+)*\\s*=(?!=)`, 'mu'),
    new RegExp(`\\bfor\\s+(?:\\w+\\s*,\\s*)*${at}(?:\\s*,\\s*\\w+)*\\s+in\\b`, 'u'),
    new RegExp(`\\bas\\s+${at}\\b`, 'u'),
    new RegExp(`\\bimport\\s+\\(?\\s*(?:[\\w.]+(?:\\s+as\\s+\\w+)?\\s*,\\s*)*${at}(?![\\w])(?!\\s+as\\b)`, 'u'),
    new RegExp(`^[ \\t]*(?:async[ \\t]+)?def\\s+${at}\\s*\\(`, 'mu'),
  ].some(pattern => pattern.test(text.slice(text.indexOf(':') + 1)))
}

/** The distribution `pyproject.toml` nearest above `directory`, `{path, text, root}`, or undefined. */
export function pythonDistribution(repo, directory) {
  for (let at = directory; at && at !== '.'; at = parent(at)) {
    const text = repo.read(`${at}/pyproject.toml`)
    if (text !== undefined) return {path: `${at}/pyproject.toml`, text, root: at}
    if (!at.includes('/')) break
  }
  return undefined
}

/** The dotted module a package directory is, relative to its distribution's root, or undefined outside one. */
export function pythonModule(repo, directory) {
  const distribution = pythonDistribution(repo, directory)
  if (!distribution) return undefined
  const relative = normalize(directory).slice(distribution.root.length + 1)
  if (!relative) return undefined
  return relative.replaceAll('/', '.')
}

/** The packages a distribution's `pyproject.toml` lists under `[tool.setuptools]` (`packages = [...]`). */
export function pythonPackages(text) {
  const header = /^\[tool\.setuptools\][ \t]*$/mu.exec(text)
  if (!header) return []
  const rest = text.slice(header.index + header[0].length)
  const next = /^\[/mu.exec(rest)
  const table = next ? rest.slice(0, next.index) : rest
  const list = /^packages\s*=\s*\[([^\]]*)\]/mu.exec(table)?.[1] ?? ''
  return [...list.matchAll(/["']([\w.]+)["']/gu)].map(([, name]) => name)
}

/**
 * The `.py` files of a package directory, as paths within it: its own and its subpackages' (a directory with an
 * `__init__.py`), never a directory of data or scripts beside them (a helper another Python runs).
 */
export function pythonSources(repo, directory, within = '') {
  const here = within ? `${directory}/${within}` : directory
  const at = name => (within ? `${within}/${name}` : name)
  const files = (repo.list(here) ?? []).filter(name => name.endsWith('.py')).map(at)
  for (const name of repo.directories?.(here) ?? []) {
    if (repo.read(`${here}/${name}/__init__.py`) !== undefined) files.push(...pythonSources(repo, directory, at(name)))
  }
  return files
}
