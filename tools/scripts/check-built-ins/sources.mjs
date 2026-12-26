// Readers of Go, Rust, Python, TypeScript and JavaScript source for the built-ins check (../check-built-ins.mjs):
// imports, declarations and code, from text, without a toolchain.
import {pythonCode} from './python.mjs'
import {rustCode} from './rust.mjs'

export * from './go.mjs'
export * from './paths.mjs'
export * from './rust.mjs'

/** A TypeScript or JavaScript file's import and re-export specifiers. */
export function scriptImports(source) {
  const code = source.replaceAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\//gu, ' ')
  return [
    ...code.matchAll(/\b(?:import|export)\s[^'"\x60;]*?(?<=[\s}*])from\s*['"]([^'"]+)['"]|\bimport\s*(?:\(\s*)?['"]([^'"]+)['"]/gu),
  ].map(([, from, bare]) => from ?? bare)
}

/** Lines of code in an entry file: not blank, not only a comment, and (in Rust) not test-only. */
export function codeLines(path, source) {
  if (path.endsWith('.py')) {
    const code = pythonCode(source).split('\n')
    return code.filter(line => line.trim()).length
  }
  const text = path.endsWith('.rs') ? rustCode(source) : source.replaceAll(/\/\*[\s\S]*?\*\//gu, ' ')
  return text.split('\n').filter(line => line.trim() && !/^\s*\/\//u.test(line)).length
}
